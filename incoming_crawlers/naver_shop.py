import time
import random
import requests
import pandas as pd
import re
from typing import List, Dict
from bs4 import BeautifulSoup
from common import AntiBlock, create_session

class NaverShopCrawler:
    """네이버 쇼핑 검색 크롤러"""
    
    SEARCH_API = "https://search.shopping.naver.com/api/search/all"
    
    def __init__(self):
        self.session = create_session()
    
    def _refresh_headers(self):
        self.session.headers.update(AntiBlock.get_headers(
            referer="https://search.shopping.naver.com/"
        ))
    
    def search(self, keyword: str, max_pages: int = 3) -> List[Dict]:
        """네이버 쇼핑 검색"""
        
        all_items = []
        for page in range(1, max_pages + 1):
            try:
                self._refresh_headers()
                params = {
                    "sort": "rel",
                    "pagingIndex": page,
                    "pagingSize": 40,
                    "viewType": "list",
                    "productSet": "total",
                    "query": keyword,
                    "frm": "NVSHATC",
                    "ajax": "true"
                }
                
                response = self.session.get(
                    self.SEARCH_API,
                    params=params,
                    timeout=15
                )
                response.raise_for_status()
                
                products = (
                    response.json()
                    .get("shoppingResult", {})
                    .get("products", [])
                )
                
                if not products:
                    print(f"  [네이버] 페이지 {page}: 결과 없음")
                    break
                
                for p in products:
                    all_items.append({
                        "플랫폼": "네이버",
                        "상품명": (p.get("productTitle", "")
                                  .replace("<b>", "")
                                  .replace("</b>", "")
                                  .strip()),
                        "가격": int(p.get("price", 0)),
                        "쇼핑몰": p.get("mallName", ""),
                        "카테고리": " / ".join(filter(None, [
                            p.get("category1Name", ""),
                            p.get("category2Name", ""),
                            p.get("category3Name", ""),
                        ])),
                        "브랜드": p.get("brand", ""),
                        "제조사": p.get("maker", ""),
                        "평점": p.get("score", 0),
                        "리뷰수": p.get("reviewCount", 0),
                        "배송비": p.get("deliveryFee", 0),
                        "링크": p.get("pcUrl", ""),
                        "이미지": p.get("imageUrl", ""),
                    })
                
                print(f"  ✅ [네이버] 페이지 {page}: {len(products)}개")
                AntiBlock.human_delay(2, 4)
                
            except Exception as e:
                print(f"  ❌ [네이버] 페이지 {page}: {e}")
                status = getattr(getattr(e, "response", None), "status_code", None)
                if status in {401, 403, 418, 429}:
                    break
                AntiBlock.human_delay(3, 5)
                continue

        # 쇼핑 내부 JSON 주소는 같은 IP에서도 418을 돌려줄 수 있다. 그때는 접근 가능한
        # 네이버 통합검색의 가격비교 카드만 읽어 최소 표본을 복구한다.
        if not all_items:
            fallback = self._search_integrated(keyword)
            if fallback:
                print(f"  ✅ [네이버 통합검색 폴백]: {len(fallback)}개")
                return fallback
        return all_items

    def _search_integrated(self, keyword: str) -> List[Dict]:
        try:
            self._refresh_headers()
            response = self.session.get(
                "https://search.naver.com/search.naver",
                params={"query": keyword, "where": "nexearch"},
                timeout=15,
            )
            response.raise_for_status()
            soup = BeautifulSoup(response.text, "lxml")
            items = []
            seen = set()
            for card in soup.select("li"):
                image_el = card.select_one("img[alt]")
                if not image_el:
                    continue
                title = BeautifulSoup(str(image_el.get("alt", "")), "lxml").get_text(" ", strip=True)
                if not title:
                    continue

                prices = []
                for span in card.find_all("span"):
                    value = span.get_text("", strip=True)
                    if not re.fullmatch(r"[\d,]+", value):
                        continue
                    sibling = span.find_next_sibling()
                    if not sibling or sibling.get_text("", strip=True) != "원":
                        continue
                    context = span.parent.get_text(" ", strip=True)
                    if any(word in context for word in ("배송비", "포인트", "적립")):
                        continue
                    parsed = int(value.replace(",", ""))
                    if parsed > 0:
                        prices.append(parsed)
                if not prices:
                    continue

                link_el = image_el.find_parent("a", href=True)
                if not link_el:
                    candidates = [
                        anchor for anchor in card.find_all("a", href=True)
                        if title in anchor.get_text(" ", strip=True)
                    ]
                    link_el = candidates[0] if candidates else None
                link = link_el.get("href", "") if link_el else ""
                image = image_el.get("src") or image_el.get("data-src") or ""
                card_text = card.get_text(" ", strip=True)
                shipping_match = re.search(r"배송비\s*([\d,]+)\s*원", card_text)
                shipping = 0 if "배송비 무료" in card_text else (
                    int(shipping_match.group(1).replace(",", "")) if shipping_match else None
                )
                rating_match = re.search(r"\b([1-5]\.\d{1,2})\s+([\d,]+)\b", card_text)
                key = (title, min(prices))
                if key in seen:
                    continue
                seen.add(key)
                items.append({
                    "플랫폼": "네이버",
                    "상품명": title,
                    "가격": min(prices),
                    "쇼핑몰": "",
                    "카테고리": "",
                    "브랜드": "",
                    "제조사": "",
                    "평점": float(rating_match.group(1)) if rating_match else 0,
                    "리뷰수": int(rating_match.group(2).replace(",", "")) if rating_match else 0,
                    "배송비": shipping,
                    "링크": link,
                    "이미지": image,
                })
            return items[:40]
        except Exception as e:
            print(f"  ❌ [네이버 통합검색 폴백]: {e}")
            return []
    
    def to_dataframe(self, items: List[Dict]) -> pd.DataFrame:
        return pd.DataFrame(items)


# 테스트
if __name__ == "__main__":
    print(" 네이버 쇼핑 테스트")
    crawler = NaverShopCrawler()
    items = crawler.search("무선이어폰", max_pages=2)
    print(f"\n 총 {len(items)}개 수집")
    if items:
        df = crawler.to_dataframe(items)
        print(df[["상품명", "가격", "쇼핑몰"]].head(10))
