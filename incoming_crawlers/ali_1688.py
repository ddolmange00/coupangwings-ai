import time
import random
import requests
import pandas as pd
import re
from typing import List, Dict, Optional
from bs4 import BeautifulSoup
from common import AntiBlock, create_session

class Alibaba1688Crawler:
    """1688.com 상품 크롤러"""
    
    # 회사 검색이 아니라 상품 검색 주소여야 상품 카드·가격·MOQ가 응답된다.
    SEARCH_URL = "https://s.1688.com/selloffer/offer_search.htm"
    
    def __init__(self):
        self.session = create_session()
        self._init_cookies()
    
    def _init_cookies(self):
        """초기 쿠키"""
        try:
            self.session.get(
                "https://www.1688.com/",
                headers=AntiBlock.get_headers("https://www.1688.com/"),
                timeout=10
            )
        except:
            pass
    
    def _headers(self):
        return AntiBlock.get_headers("https://s.1688.com/")
    
    def search(self, keyword: str, max_pages: int = 2) -> List[Dict]:
        """1688 검색"""
        
        all_items = []
        last_error = None
        for page in range(1, max_pages + 1):
            try:
                params = {
                    "keywords": keyword,
                    "beginPage": page,
                    "sortType": "pop",
                    "descendOrder": "true",
                    "pageSize": 20,
                }
                
                response = self.session.get(
                    self.SEARCH_URL,
                    params=params,
                    headers=self._headers(),
                    timeout=20
                )
                response.raise_for_status()

                if "_____tmd_____" in response.text or "x5secdata" in response.text:
                    raise RuntimeError("1688이 로그인 또는 슬라이더 인증을 요구했습니다")
                
                items = self._parse(response.text)
                
                if not items:
                    print(f"  ⚠️ [1688] 페이지 {page}: 결과 없음")
                    break
                
                all_items.extend(items)
                print(f"  ✅ [1688] 페이지 {page}: {len(items)}개")
                AntiBlock.human_delay(3, 5)
                
            except Exception as e:
                last_error = e
                print(f"  ❌ [1688] 페이지 {page}: {e}")
                AntiBlock.human_delay(5, 8)
                continue
        
        if not all_items and last_error:
            raise RuntimeError(str(last_error))
        return all_items
    
    def _parse(self, html: str) -> List[Dict]:
        """HTML 파싱"""
        soup = BeautifulSoup(html, "lxml")
        items = []
        
        for item in soup.select("div.sm-offer-item, div[data-aplus-report]"):
            try:
                title_el = item.select_one("a.sm-offer-detail, a.title")
                title = title_el.get_text(strip=True) if title_el else ""
                
                if not title:
                    continue
                
                # 가격
                price_el = item.select_one("div.sm-offer-price span, .price")
                price_text = price_el.get_text(strip=True) if price_el else "0"
                m = re.search(r"[\d.]+", price_text.replace(",", ""))
                price_cny = float(m.group()) if m else 0.0
                
                # MOQ
                moq_el = item.select_one("div.sm-offer-quantity, .quantity")
                moq_text = moq_el.get_text(strip=True) if moq_el else "1"
                m = re.search(r"\d+", moq_text)
                moq = int(m.group()) if m else 1
                
                # 판매자
                seller_el = item.select_one("a.sm-offer-companyName, .company-name")
                seller = seller_el.get_text(strip=True) if seller_el else ""
                
                # 판매량
                sales_el = item.select_one("div.sm-offer-trade, .sale-quantity")
                sales = sales_el.get_text(strip=True) if sales_el else ""
                
                # 링크
                link_el = item.select_one("a.sm-offer-detail, a.title")
                link = ""
                if link_el and link_el.get("href"):
                    href = link_el["href"]
                    link = "https:" + href if href.startswith("//") else href
                
                # 이미지
                img_el = item.select_one("img")
                img = ""
                if img_el:
                    img = img_el.get("data-lazyload-src") or img_el.get("src", "")
                    if img.startswith("//"):
                        img = "https:" + img
                
                items.append({
                    "플랫폼": "1688",
                    "상품명": title,
                    "가격_CNY": price_cny,
                    "MOQ": moq,
                    "판매자": seller,
                    "판매량": sales,
                    "링크": link,
                    "이미지": img,
                })
            except Exception:
                continue
        
        return items
    
    def to_dataframe(self, items: List[Dict], krw_per_cny: Optional[float] = None) -> pd.DataFrame:
        df = pd.DataFrame(items)
        if not df.empty:
            # 고정 환율은 시간이 지나면 가격 오류가 된다. 호출자가 주지 않으면
            # 무료 일일 환율표를 조회하고, 실패하면 환산값을 비워 원문 CNY만 보존한다.
            rate = krw_per_cny
            if rate is None:
                try:
                    response = self.session.get(
                        "https://open.er-api.com/v6/latest/USD",
                        timeout=10,
                    )
                    response.raise_for_status()
                    rates = response.json().get("rates", {})
                    rate = float(rates["KRW"]) / float(rates["CNY"])
                except Exception:
                    rate = None
            df["환율_CNY_KRW"] = rate
            df["가격_KRW"] = (
                (df["가격_CNY"] * rate).round().astype("Int64")
                if rate and rate > 0 else pd.Series([pd.NA] * len(df), dtype="Int64")
            )
        return df


# 테스트
if __name__ == "__main__":
    print(" 1688 테스트")
    crawler = Alibaba1688Crawler()
    items = crawler.search("wireless earphone", max_pages=1)
    print(f"\n 총 {len(items)}개 수집")
    if items:
        df = crawler.to_dataframe(items)
        print(df[["상품명", "가격_CNY", "가격_KRW", "MOQ"]].head(10))
