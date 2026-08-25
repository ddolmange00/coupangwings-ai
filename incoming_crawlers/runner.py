"""카이브라 다중 소스 수집기 진입점.

사용자가 제공한 각 크롤러의 ``search`` 결과를 앱의 공통 가격 계약으로만
정규화한다. 진행 로그는 stderr, 최종 JSON 한 건만 stdout으로 보낸다.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import math
import sys
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterable, List

import pandas as pd

from ali_1688 import Alibaba1688Crawler
from aliexpress import AliExpressCrawler
from coupang import CoupangCrawler
from extended_crawler import ExtendedDataCrawler
from naver_shop import NaverShopCrawler
from temu import TemuCrawler

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="strict")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


SOURCE_NAMES = {
    "naver": "네이버쇼핑",
    "coupang": "쿠팡",
    "1688": "1688",
    "temu": "Temu",
    "aliexpress": "AliExpress",
}


def number(value: Any) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        parsed = float(value)
    else:
        import re

        match = re.search(r"-?[\d,.]+", str(value))
        if not match:
            return None
        try:
            parsed = float(match.group(0).replace(",", ""))
        except ValueError:
            return None
    return parsed if math.isfinite(parsed) else None


def integer(value: Any) -> int | None:
    parsed = number(value)
    return round(parsed) if parsed is not None else None


def text(value: Any) -> str:
    return " ".join(str(value or "").split())


def item_id(platform: str, title: str, url: str, price: float) -> str:
    raw = f"{platform}\n{title}\n{url}\n{price}".encode("utf-8", errors="ignore")
    return hashlib.sha256(raw).hexdigest()[:20]


def base_item(
    *,
    platform: str,
    title: Any,
    price: Any,
    currency: str,
    url: Any = "",
    image: Any = "",
    seller: Any = "",
    shipping: Any = None,
    moq: Any = 1,
    rating: Any = None,
    review_count: Any = None,
    sales_text: Any = "",
    category: Any = "",
    brand: Any = "",
    maker: Any = "",
    discount_text: Any = "",
) -> Dict[str, Any] | None:
    clean_title = text(title)
    clean_url = text(url)
    parsed_price = number(price)
    if not clean_title or parsed_price is None or parsed_price <= 0:
        return None
    return {
        "id": item_id(platform, clean_title, clean_url, parsed_price),
        "platform": platform,
        "title": clean_title,
        "priceMin": parsed_price,
        "priceMax": None,
        "currency": currency,
        "shippingPrice": number(shipping),
        "minOrderQty": integer(moq) or 1,
        "seller": text(seller),
        "rating": number(rating),
        "reviewCount": integer(review_count),
        "salesText": text(sales_text),
        "url": clean_url,
        "image": text(image),
        "category": text(category),
        "brand": text(brand),
        "maker": text(maker),
        "discountText": text(discount_text),
        "collectedAt": datetime.now(timezone.utc).isoformat(),
    }


def normalize(platform: str, rows: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    seen = set()
    for row in rows:
        if platform == "naver":
            item = base_item(
                platform=platform,
                title=row.get("상품명"),
                price=row.get("가격"),
                currency="KRW",
                url=row.get("링크"),
                image=row.get("이미지"),
                seller=row.get("쇼핑몰"),
                shipping=row.get("배송비"),
                rating=row.get("평점"),
                review_count=row.get("리뷰수"),
                category=row.get("카테고리"),
                brand=row.get("브랜드"),
                maker=row.get("제조사"),
            )
        elif platform == "coupang":
            item = base_item(
                platform=platform,
                title=row.get("상품명"),
                price=row.get("가격"),
                currency="KRW",
                url=row.get("링크"),
                image=row.get("이미지"),
                seller="쿠팡",
                rating=row.get("평점"),
                review_count=row.get("리뷰수"),
                discount_text=row.get("할인율"),
            )
        elif platform == "1688":
            item = base_item(
                platform=platform,
                title=row.get("상품명"),
                price=row.get("가격_CNY"),
                currency="CNY",
                url=row.get("링크"),
                image=row.get("이미지"),
                seller=row.get("판매자"),
                moq=row.get("MOQ"),
                sales_text=row.get("판매량"),
            )
        elif platform == "temu":
            item = base_item(
                platform=platform,
                title=row.get("상품명"),
                price=row.get("가격", row.get("가격_USD")),
                currency=text(row.get("통화")) or "USD",
                url=row.get("링크"),
                image=row.get("이미지"),
                seller="Temu",
            )
        else:
            item = base_item(
                platform=platform,
                title=row.get("상품명"),
                price=row.get("가격", row.get("가격_USD")),
                currency=text(row.get("통화")) or "USD",
                url=row.get("링크"),
                image=row.get("이미지"),
                seller="AliExpress",
                rating=row.get("평점"),
                sales_text=row.get("주문수"),
            )
        if item is None:
            continue
        if platform == "aliexpress":
            item["priceMax"] = number(row.get("가격_최대", row.get("가격_USD_최대")))
        key = item["url"] or f"{item['title']}\0{item['priceMin']}"
        if key in seen:
            continue
        seen.add(key)
        items.append(item)
    return items


def dataframe_for_extended(rows: List[Dict[str, Any]]) -> pd.DataFrame:
    frame = pd.DataFrame(rows)
    for column in ("가격", "평점", "리뷰수", "배송비"):
        if column in frame.columns:
            frame[column] = pd.to_numeric(frame[column], errors="coerce").fillna(0)
    return frame


def analytics_rows(keyword: str, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    import re

    compact_query = re.sub(r"[^0-9a-z가-힣]+", "", keyword.lower())
    accessory_words = ("케이스", "커버", "거치대", "리필", "필터", "부품", "이어팁", "충전기", "케이블")
    accepted = []
    for row in rows:
        title = text(row.get("상품명")).lower()
        compact_title = re.sub(r"[^0-9a-z가-힣]+", "", title)
        if any(word in title and word not in keyword for word in accessory_words):
            continue
        if compact_query and compact_query not in compact_title:
            query_tokens = [token for token in re.split(r"\s+", keyword.lower()) if len(token) >= 2]
            token_match = query_tokens and any(token in title for token in query_tokens)
            bigrams = [compact_query[index:index + 2] for index in range(len(compact_query) - 1)]
            bigram_score = (
                sum(1 for gram in bigrams if gram in compact_title) / len(bigrams)
                if bigrams else 0
            )
            if not token_match and bigram_score < 0.5:
                continue
        accepted.append(row)
    return accepted


def extended_data(keyword: str, naver_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    crawler = ExtendedDataCrawler()
    frame = dataframe_for_extended(analytics_rows(keyword, naver_rows))
    values: Dict[str, Any] = {}
    calls: List[tuple[str, Callable[[], Any]]] = [
        ("searchVolume", lambda: crawler.get_naver_search_volume(keyword)),
        ("categoryCount", lambda: crawler.get_category_count(keyword)),
        ("priceDistribution", lambda: crawler.get_price_distribution(frame)),
        ("ratingStats", lambda: crawler.get_rating_stats(frame)),
        ("shippingInfo", lambda: crawler.get_shipping_info(frame)),
        ("sellerStats", lambda: crawler.get_seller_stats(frame)),
        ("relatedKeywords", lambda: crawler.get_related_keywords(keyword)),
        ("categoryOverview", lambda: crawler.get_category_overview(frame)),
    ]
    for key, call in calls:
        try:
            values[key] = call()
        except Exception as error:
            values[key] = {"error": str(error)}
    # 신상품 등록 속도는 앱의 영속 DB 스키마에서 계산하므로 여기서는 명시적으로
    # 실행 주체만 기록한다. 메서드 자체는 ExtendedDataCrawler에 그대로 유지된다.
    values["newProductVelocity"] = {"source": "app_database", "available": True}
    return values


def crawl(platform: str, keyword: str, max_pages: int) -> List[Dict[str, Any]]:
    if platform == "naver":
        return NaverShopCrawler().search(keyword, max_pages=max_pages)
    if platform == "coupang":
        return CoupangCrawler(headless=True).search(keyword, max_pages=max_pages)
    if platform == "1688":
        return Alibaba1688Crawler().search(keyword, max_pages=max_pages)
    if platform == "temu":
        return TemuCrawler(headless=True).search(keyword, max_pages=max_pages)
    if platform == "aliexpress":
        return AliExpressCrawler(headless=True).search(keyword, max_pages=max_pages)
    raise ValueError(f"지원하지 않는 소스: {platform}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--keyword", required=True)
    parser.add_argument("--overseas-keyword", default="")
    parser.add_argument("--sources", default=",".join(SOURCE_NAMES))
    parser.add_argument("--max-pages", type=int, default=1)
    parser.add_argument("--max-items", type=int, default=40)
    parser.add_argument("--extended", action="store_true")
    args = parser.parse_args()

    keyword = text(args.keyword)[:100]
    overseas_keyword = text(args.overseas_keyword)[:100] or keyword
    max_pages = max(1, min(args.max_pages, 2))
    max_items = max(1, min(args.max_items, 80))
    requested = [value.strip().lower() for value in args.sources.split(",") if value.strip()]

    all_items: List[Dict[str, Any]] = []
    attempts: List[Dict[str, Any]] = []
    naver_rows: List[Dict[str, Any]] = []

    for platform in requested:
        started = time.monotonic()
        if platform not in SOURCE_NAMES:
            attempts.append({
                "platform": platform,
                "ok": False,
                "itemCount": 0,
                "reason": "지원하지 않는 소스",
                "elapsedMs": 0,
            })
            continue
        source_keyword = overseas_keyword if platform in {"1688", "temu", "aliexpress"} else keyword
        try:
            # 제공받은 크롤러의 print 로그가 stdout JSON 계약을 깨지 않도록 stderr로 보낸다.
            with contextlib.redirect_stdout(sys.stderr):
                raw_rows = crawl(platform, source_keyword, max_pages)
            if platform == "naver":
                naver_rows = raw_rows
            items = normalize(platform, raw_rows)[:max_items]
            all_items.extend(items)
            attempts.append({
                "platform": platform,
                "ok": bool(items),
                "itemCount": len(items),
                "reason": "" if items else "상품 결과가 없거나 접근이 차단되었습니다",
                "elapsedMs": round((time.monotonic() - started) * 1000),
            })
        except Exception as error:
            attempts.append({
                "platform": platform,
                "ok": False,
                "itemCount": 0,
                "reason": str(error)[:500],
                "elapsedMs": round((time.monotonic() - started) * 1000),
            })

    analytics: Dict[str, Any] = {}
    if args.extended:
        started = time.monotonic()
        try:
            with contextlib.redirect_stdout(sys.stderr):
                analytics = extended_data(keyword, naver_rows)
            attempts.append({
                "platform": "naver_extended",
                "ok": True,
                "itemCount": 1,
                "reason": "",
                "elapsedMs": round((time.monotonic() - started) * 1000),
            })
        except Exception as error:
            attempts.append({
                "platform": "naver_extended",
                "ok": False,
                "itemCount": 0,
                "reason": str(error)[:500],
                "elapsedMs": round((time.monotonic() - started) * 1000),
            })

    payload = {
        "ok": any(attempt["ok"] for attempt in attempts),
        "keyword": keyword,
        "overseasKeyword": overseas_keyword,
        "items": all_items,
        "attempts": attempts,
        "analytics": analytics,
        "collectedAt": datetime.now(timezone.utc).isoformat(),
    }
    json.dump(payload, sys.stdout, ensure_ascii=False, allow_nan=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
