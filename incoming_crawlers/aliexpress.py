import time
import random
import re
import pandas as pd
from typing import List, Dict
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from webdriver_manager.chrome import ChromeDriverManager
from fake_useragent import UserAgent
from common import AntiBlock

class AliExpressCrawler:
    """알리익스프레스 크롤러"""
    
    def __init__(self, headless: bool = True):
        self.driver = self._init_driver(headless)
    
    def _init_driver(self, headless: bool):
        options = Options()
        options.add_argument(f"user-agent={UserAgent().random}")
        options.add_argument("--disable-blink-features=AutomationControlled")
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")
        options.add_argument("--lang=en-US")
        options.add_argument("--window-size=1920,1080")
        
        if headless:
            options.add_argument("--headless=new")
        
        options.add_experimental_option("excludeSwitches", ["enable-automation"])
        options.add_experimental_option("useAutomationExtension", False)
        
        service = Service(ChromeDriverManager().install())
        driver = webdriver.Chrome(service=service, options=options)
        
        driver.execute_cdp_cmd(
            "Page.addScriptToEvaluateOnNewDocument",
            {"source": """
                Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
            """}
        )
        
        return driver
    
    def search(self, keyword: str, max_pages: int = 2) -> List[Dict]:
        """알리익스프레스 검색"""
        
        all_items = []
        try:
            for page in range(1, max_pages + 1):
                url = f"https://www.aliexpress.com/wholesale?SearchText={keyword}&page={page}"
                print(f"   [알리] 페이지 {page}...")
                
                self.driver.get(url)
                AntiBlock.human_delay(5, 8)

                page_marker = f"{self.driver.title}\n{self.driver.current_url}".lower()
                if "captcha" in page_marker or "punish" in page_marker:
                    raise RuntimeError("AliExpress가 슬라이더 인증을 요구했습니다")
                
                # 상품 카드
                items = self.driver.find_elements(
                    By.CSS_SELECTOR, 
                    "div.search-item-card-wrapper-gallery"
                )
                
                if not items:
                    # 대체 셀렉터
                    items = self.driver.find_elements(
                        By.CSS_SELECTOR, 
                        "div[class*='product-card']"
                    )

                if not items:
                    # 2026 모바일형/국가별 검색 결과는 상품 카드 자체가 a 태그다.
                    items = self.driver.find_elements(
                        By.CSS_SELECTOR,
                        "a[href*='/item/']"
                    )
                
                if not items:
                    print(f"  ⚠️ [알리] 페이지 {page}: 결과 없음")
                    break
                
                for item in items:
                    try:
                        # 상품명
                        try:
                            name = item.find_element(
                                By.CSS_SELECTOR, "h3.product-title"
                            ).text.strip()
                        except:
                            try:
                                name = item.find_element(
                                    By.CSS_SELECTOR, "a[class*='title']"
                                ).text.strip()
                            except:
                                try:
                                    name_el = item.find_element(
                                        By.CSS_SELECTOR, "div[title], img[alt]"
                                    )
                                    name = (
                                        name_el.get_attribute("title")
                                        or name_el.get_attribute("alt")
                                        or name_el.text
                                        or ""
                                    ).strip()
                                except:
                                    continue
                        
                        # 가격
                        price_text = ""
                        try:
                            price_el = item.find_element(
                                By.CSS_SELECTOR, "div.product-price span"
                            )
                            price_text = price_el.text
                            # "$12.50 - $18.20"에서 숫자를 이어 붙이지 않고 범위로 보존한다.
                            price_values = [
                                float(value.replace(",", ""))
                                for value in re.findall(r"[\d,]+(?:\.\d+)?", price_text)
                            ]
                            price = price_values[0] if price_values else 0
                            price_max = price_values[-1] if len(price_values) > 1 else None
                        except:
                            try:
                                price_el = item.find_element(
                                    By.CSS_SELECTOR, "div[class*='price-sale'], div[class*='price']"
                                )
                                price_text = price_el.text
                                price_values = [
                                    float(value.replace(",", ""))
                                    for value in re.findall(r"[\d,]+(?:\.\d+)?", price_text)
                                ]
                                price = price_values[0] if price_values else 0
                                price_max = price_values[-1] if len(price_values) > 1 else None
                            except:
                                price = 0
                                price_max = None

                        if "₩" in price_text or "KRW" in price_text.upper():
                            currency = "KRW"
                        elif "¥" in price_text or "CNY" in price_text.upper():
                            currency = "CNY"
                        else:
                            currency = "USD"
                        
                        if price == 0 or not name:
                            continue
                        
                        # 주문 수
                        try:
                            orders = item.find_element(
                                By.CSS_SELECTOR, "span.product-review-count"
                            ).text
                        except:
                            try:
                                orders = item.find_element(
                                    By.CSS_SELECTOR, "span[class*='trade']"
                                ).text
                            except:
                                orders = ""
                        
                        # 평점
                        try:
                            rating_el = item.find_element(
                                By.CSS_SELECTOR, "div.product-rating"
                            )
                            rating = rating_el.get_attribute("aria-label") or ""
                        except:
                            try:
                                rating = item.find_element(
                                    By.CSS_SELECTOR, "span[class*='starRating']"
                                ).text
                            except:
                                rating = ""
                        
                        # 링크
                        try:
                            link = item.get_attribute("href") or item.find_element(
                                By.CSS_SELECTOR, "a.product-card, a"
                            ).get_attribute("href") or ""
                        except:
                            link = ""

                        try:
                            image_el = item.find_element(By.CSS_SELECTOR, "img")
                            image = (
                                image_el.get_attribute("src")
                                or image_el.get_attribute("data-src")
                                or ""
                            )
                        except:
                            image = ""
                        
                        all_items.append({
                            "플랫폼": "AliExpress",
                            "상품명": name,
                            "가격": price,
                            "가격_최대": price_max,
                            "통화": currency,
                            "가격_USD": price if currency == "USD" else None,
                            "가격_USD_최대": price_max if currency == "USD" else None,
                            "주문수": orders,
                            "평점": rating,
                            "링크": link,
                            "이미지": image,
                        })
                    except Exception:
                        continue
                
                print(f"  ✅ [알리] 페이지 {page}: {len(items)}개")
                AntiBlock.human_delay(4, 6)
        
        finally:
            self.driver.quit()
        
        return all_items


# 테스트
if __name__ == "__main__":
    print(" 알리익스프레스 테스트")
    try:
        crawler = AliExpressCrawler(headless=True)
        items = crawler.search("wireless earphones", max_pages=1)
        print(f"\n 총 {len(items)}개 수집")
        if items:
            df = pd.DataFrame(items)
            print(df.head(10))
    except Exception as e:
        print(f"❌ 에러: {e}")
