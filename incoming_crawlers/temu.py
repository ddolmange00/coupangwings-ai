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
import re
from common import AntiBlock

class TemuCrawler:
    """테무 크롤러 (⚠️ 봇 탐지 강함)"""
    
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
        
        # stealth 우회
        driver.execute_cdp_cmd(
            "Page.addScriptToEvaluateOnNewDocument",
            {"source": """
                Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
                Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
                Object.defineProperty(navigator, 'platform', {get: () => 'Win32'});
                window.chrome = {runtime: {}};
            """}
        )
        
        return driver
    
    def search(self, keyword: str, max_pages: int = 1) -> List[Dict]:
        """테무 검색 (⚠️ 자주 막힘)"""
        
        all_items = []
        try:
            url = f"https://www.temu.com/search_result.html?search_key={keyword}"
            print(f"   [테무] 접속...")
            
            self.driver.get(url)
            AntiBlock.human_delay(6, 10)  # 충분한 대기

            page_marker = f"{self.driver.title}\n{self.driver.current_url}\n{self.driver.page_source[:5000]}".lower()
            if "/login.html" in self.driver.current_url:
                raise RuntimeError("Temu가 검색 전에 로그인을 요구했습니다")
            if any(word in page_marker for word in ("captcha", "verify you are human", "access denied", "punish")):
                raise RuntimeError("Temu가 CAPTCHA 또는 접근 확인을 요구했습니다")
            
            for scroll in range(max_pages):
                # 페이지 스크롤
                self.driver.execute_script(
                    "window.scrollBy(0, document.body.scrollHeight);"
                )
                AntiBlock.human_delay(4, 6)
                
                # 상품 카드 (구조 변경 가능)
                items = self.driver.find_elements(
                    By.CSS_SELECTOR, 
                    "div[class*='goods-item'], div[class*='product-item']"
                )
                
                if not items:
                    # 다른 셀렉터 시도
                    items = self.driver.find_elements(
                        By.CSS_SELECTOR, "a[href*='/goods.html']"
                    )
                
                for item in items:
                    try:
                        # 상품명
                        try:
                            name_el = item.find_element(
                                By.CSS_SELECTOR, 
                                "div[class*='title'], h2, h3, span"
                            )
                            name = name_el.text.strip()
                        except:
                            # 부모에서 추출
                            name = item.text.split('\n')[0] if item.text else ""
                        
                        if not name or len(name) < 5:
                            continue
                        
                        # 가격
                        try:
                            price_el = item.find_element(
                                By.CSS_SELECTOR, 
                                "div[class*='price'], span[class*='price']"
                            )
                            price_text = price_el.text
                            m = re.search(r"[\d.]+", price_text)
                            price = float(m.group()) if m else 0
                        except:
                            price = 0
                        
                        if price == 0:
                            continue

                        if "₩" in price_text or "원" in price_text or "KRW" in price_text.upper():
                            currency = "KRW"
                        elif "¥" in price_text or "CNY" in price_text.upper():
                            currency = "CNY"
                        else:
                            currency = "USD"

                        try:
                            link = item.get_attribute("href") or item.find_element(
                                By.CSS_SELECTOR, "a"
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
                            "플랫폼": "Temu",
                            "상품명": name,
                            "가격": price,
                            "통화": currency,
                            "가격_USD": price if currency == "USD" else None,
                            "링크": link,
                            "이미지": image,
                        })
                    except Exception:
                        continue
                
                print(f"  ✅ [테무] 스크롤 {scroll+1}: 누적 {len(all_items)}개")
                AntiBlock.human_delay(5, 8)
        
        except Exception as e:
            print(f"  ❌ [테무] 오류: {e}")
            raise
        finally:
            self.driver.quit()
        
        return all_items


# 테스트
if __name__ == "__main__":
    print(" 테무 테스트 (⚠️ 자주 막힘)")
    try:
        crawler = TemuCrawler(headless=False)  # 디버깅용 False
        items = crawler.search("wireless earphones", max_pages=1)
        print(f"\n 총 {len(items)}개 수집")
        if items:
            df = pd.DataFrame(items)
            print(df.head(10))
    except Exception as e:
        print(f"❌ 에러: {e}")
