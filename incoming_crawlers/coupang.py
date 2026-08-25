import time
import random
import pandas as pd
from typing import List, Dict
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from webdriver_manager.chrome import ChromeDriverManager
from fake_useragent import UserAgent
from common import AntiBlock

class CoupangCrawler:
    """쿠팡 검색 크롤러 (Selenium)"""
    
    def __init__(self, headless: bool = True):
        self.driver = self._init_driver(headless)
    
    def _init_driver(self, headless: bool):
        """Chrome 드라이버 초기화"""
        options = Options()
        options.add_argument(f"user-agent={UserAgent().random}")
        options.add_argument("--disable-blink-features=AutomationControlled")
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")
        options.add_argument("--lang=ko_KR")
        options.add_argument("--window-size=1920,1080")
        
        if headless:
            options.add_argument("--headless=new")
        
        options.add_experimental_option("excludeSwitches", ["enable-automation"])
        options.add_experimental_option("useAutomationExtension", False)
        
        service = Service(ChromeDriverManager().install())
        driver = webdriver.Chrome(service=service, options=options)
        
        # 봇 탐지 우회
        driver.execute_cdp_cmd(
            "Page.addScriptToEvaluateOnNewDocument",
            {"source": """
                Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
                Object.defineProperty(navigator, 'plugins', {get: () => [1, 2, 3, 4, 5]});
                Object.defineProperty(navigator, 'languages', {get: () => ['ko-KR', 'ko']});
            """}
        )
        
        return driver
    
    def search(self, keyword: str, max_pages: int = 2) -> List[Dict]:
        """쿠팡 검색"""
        
        all_items = []
        try:
            for page in range(1, max_pages + 1):
                url = f"https://www.coupang.com/np/search?component=&q={keyword}&page={page}"
                print(f"   [쿠팡] 페이지 {page} 접속...")
                
                self.driver.get(url)
                AntiBlock.human_delay(4, 6)

                if "access denied" in self.driver.title.lower() or "Access Denied" in self.driver.page_source:
                    raise RuntimeError("쿠팡이 현재 네트워크의 자동 검색 접근을 차단했습니다 (Access Denied)")
                
                # 페이지 로딩 대기
                self.driver.implicitly_wait(10)
                
                items = self.driver.find_elements(
                    By.CSS_SELECTOR, "li.search-product"
                )
                
                if not items:
                    print(f"  ⚠️ [쿠팡] 페이지 {page}: 결과 없음")
                    break
                
                for item in items:
                    try:
                        name = item.find_element(
                            By.CSS_SELECTOR, "div.name"
                        ).text.strip()
                        
                        price_text = item.find_element(
                            By.CSS_SELECTOR, "strong.price-value"
                        ).text
                        price = int(price_text.replace(",", ""))
                        
                        # 평점
                        try:
                            rating = item.find_element(
                                By.CSS_SELECTOR, "em.rating"
                            ).text
                        except:
                            rating = ""
                        
                        # 리뷰 수
                        try:
                            review = item.find_element(
                                By.CSS_SELECTOR, "span.rating-total-count"
                            ).text.strip("()")
                        except:
                            review = ""
                        
                        # 할인율
                        try:
                            discount = item.find_element(
                                By.CSS_SELECTOR, "span.discount-percentage"
                            ).text
                        except:
                            discount = ""

                        # 링크/이미지는 가격 대조 결과를 직접 검증할 때 필요하다.
                        try:
                            link = item.find_element(
                                By.CSS_SELECTOR, "a.search-product-link"
                            ).get_attribute("href") or ""
                        except:
                            link = ""

                        try:
                            image_el = item.find_element(
                                By.CSS_SELECTOR, "img.search-product-wrap-img"
                            )
                            image = (
                                image_el.get_attribute("data-img-src")
                                or image_el.get_attribute("src")
                                or ""
                            )
                        except:
                            image = ""
                        
                        all_items.append({
                            "플랫폼": "쿠팡",
                            "상품명": name,
                            "가격": price,
                            "평점": rating,
                            "리뷰수": review,
                            "할인율": discount,
                            "링크": link,
                            "이미지": image,
                        })
                    except Exception:
                        continue
                
                print(f"  ✅ [쿠팡] 페이지 {page}: {len(items)}개")
                AntiBlock.human_delay(4, 7)
        
        finally:
            self.driver.quit()
        
        return all_items


# 테스트
if __name__ == "__main__":
    print(" 쿠팡 테스트")
    crawler = CoupangCrawler(headless=True)
    items = crawler.search("무선이어폰", max_pages=1)
    print(f"\n 총 {len(items)}개 수집")
    if items:
        df = pd.DataFrame(items)
        print(df.head(10))
