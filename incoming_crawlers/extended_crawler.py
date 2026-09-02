import time
import re
import requests
import sqlite3
import pandas as pd
from typing import List, Dict, Optional
from bs4 import BeautifulSoup
from datetime import datetime, timedelta
from common import create_session, AntiBlock


class ExtendedDataCrawler:
    """추가 데이터 크롤러"""
    
    def __init__(self):
        self.session = create_session()
    
    # ========== 1. 네이버 검색량 ==========
    def get_naver_search_volume(self, keyword: str) -> Dict:
        """
        네이버 검색 결과 수 + 쇼핑 결과 수

        🔴 이 값은 **믿을 수 없다**(실측 2026-09-02, 키워드 4종 전건):
           통합검색 HTML 에서 `쇼핑.*?(\\d+)\\s*개` 로 뽑는 방식인데 실제 상품수가 아니라
           상품 옵션 문자열("4개(1,600매)") 같은 잡음을 물어 **항상 1** 이 나오고,
           `전체_검색결과` 는 패턴 자체가 안 맞아 **항상 0** 이다.
           네이버 쇼핑 API 는 418(teapot)로 막혀 이 크롤러도 뚫지 못한다.
           소비 측(app/sourcing/[keyword]/MultiSourceSourcing.tsx searchCount)이 1 이하를
           미확인으로 되돌린다 — 파싱을 고치기 전까지 이 필드로 경쟁 지표를 만들지 말 것.
        """
        result = {
            "키워드": keyword,
            "전체_검색결과": 0,
            "쇼핑_검색결과": 0,
            "블로그_검색결과": 0,
            "카페_검색결과": 0,
            "관련검색어": [],
        }
        
        try:
            # 네이버 통합 검색
            url = f"https://search.naver.com/search.naver?query={keyword}&where=nexearch"
            self.session.headers.update(AntiBlock.get_headers("https://www.naver.com/"))
            resp = self.session.get(url, timeout=10)
            resp.raise_for_status()
            
            # 검색 결과 수 파싱
            # 패턴 1: "총 1,234,567건"
            patterns = [
                (r'총\s*([\d,]+)\s*건', "전체"),
                (r'쇼핑.*?([\d,]+)\s*개', "쇼핑"),
                (r'블로그.*?([\d,]+)\s*개', "블로그"),
                (r'카페.*?([\d,]+)\s*개', "카페"),
            ]
            
            for pattern, key in patterns:
                match = re.search(pattern, resp.text.replace(",", ""))
                if match:
                    if "전체" in key:
                        result["전체_검색결과"] = int(match.group(1))
                    elif "쇼핑" in key:
                        result["쇼핑_검색결과"] = int(match.group(1))
                    elif "블로그" in key:
                        result["블로그_검색결과"] = int(match.group(1))
                    elif "카페" in key:
                        result["카페_검색결과"] = int(match.group(1))
            
            # 관련 검색어
            related = re.findall(
                r'data-area="related".*?>([\w\s가-힣]+)</a>',
                resp.text
            )
            result["관련검색어"] = related[:10]
            
        except Exception as e:
            print(f"  ⚠️ 검색량 오류: {e}")
            result["오류"] = str(e)
        
        return result
    
    # ========== 2. 카테고리별 등록 상품 수 ==========
    def get_category_count(self, keyword: str) -> Dict:
        """
        네이버 쇼핑 카테고리별 상품 수
        """
        result = {
            "키워드": keyword,
            "전체_상품수": 0,
            "카테고리별": [],
        }
        
        try:
            # 네이버 쇼핑 검색
            url = f"https://search.shopping.naver.com/search/all?query={keyword}"
            self.session.headers.update(AntiBlock.get_headers(
                "https://search.shopping.naver.com/"
            ))
            resp = self.session.get(url, timeout=10)
            resp.raise_for_status()
            
            # 총 상품 수
            match = re.search(r'([\d,]+)개의 상품', resp.text.replace(",", ""))
            if match:
                result["전체_상품수"] = int(match.group(1))
            
            # 카테고리 필터 (있는 경우)
            # 예: "디지털/가전/이어폰 (1,234)"
            cat_matches = re.findall(
                r'>([^<]+)\s*\(([\d,]+)\)<',
                resp.text
            )
            result["카테고리별"] = [
                {"카테고리": name.strip(), "상품수": int(count.replace(",", ""))}
                for name, count in cat_matches[:20]
            ]
            
        except Exception as e:
            print(f"  ⚠️ 카테고리 수 오류: {e}")
            result["오류"] = str(e)
        
        return result
    
    # ========== 3. 가격대별 분포 (DB 기반) ==========
    def get_price_distribution(self, df: pd.DataFrame) -> Dict:
        """
        DB 데이터로 가격대 분포 계산
        """
        if df.empty or "가격" not in df.columns:
            return {}
        
        prices = df["가격"]
        
        return {
            "최저가": int(prices.min()),
            "최고가": int(prices.max()),
            "평균가": int(prices.mean()),
            "중위값": int(prices.median()),
            "표준편차": int(prices.std()),
            "가격대_분포": {
                "1만원 이하": int((prices <= 10000).sum()),
                "1~3만원": int(((prices > 10000) & (prices <= 30000)).sum()),
                "3~5만원": int(((prices > 30000) & (prices <= 50000)).sum()),
                "5~10만원": int(((prices > 50000) & (prices <= 100000)).sum()),
                "10만원 이상": int((prices > 100000).sum()),
            },
            "가격_집중도": {
                "25%": int(prices.quantile(0.25)),
                "50%": int(prices.quantile(0.50)),
                "75%": int(prices.quantile(0.75)),
            }
        }
    
    # ========== 4. 평점/리뷰 통계 ==========
    def get_rating_stats(self, df: pd.DataFrame) -> Dict:
        """
        평점/리뷰 통계
        """
        if df.empty:
            return {}
        
        result = {}
        
        if "평점" in df.columns:
            ratings = df[df["평점"] > 0]["평점"]
            if not ratings.empty:
                result["평점_평균"] = round(ratings.mean(), 2)
                result["평점_중위값"] = round(ratings.median(), 2)
                result["평점_분포"] = {
                    "5점": int((ratings >= 4.8).sum()),
                    "4점대": int(((ratings >= 4.0) & (ratings < 4.8)).sum()),
                    "3점 이하": int((ratings < 4.0).sum()),
                }
        
        if "리뷰수" in df.columns:
            reviews = df[df["리뷰수"] > 0]["리뷰수"]
            if not reviews.empty:
                result["리뷰_평균"] = int(reviews.mean())
                result["리뷰_중위값"] = int(reviews.median())
                result["리뷰_합계"] = int(reviews.sum())
                result["리뷰_최대"] = int(reviews.max())
                result["리뷰_분포"] = {
                    "리뷰 없음": int((df["리뷰수"] == 0).sum()),
                    "1~100개": int(((df["리뷰수"] > 0) & (df["리뷰수"] <= 100)).sum()),
                    "100~1000개": int(((df["리뷰수"] > 100) & (df["리뷰수"] <= 1000)).sum()),
                    "1000개 이상": int((df["리뷰수"] > 1000).sum()),
                }
        
        return result
    
    # ========== 5. 배송 정보 ==========
    def get_shipping_info(self, df: pd.DataFrame) -> Dict:
        """
        배송비/배송기간 분석
        """
        if df.empty:
            return {}
        
        result = {
            "무료배송_비율": 0,
            "평균배송비": 0,
        }
        
        if "배송비" in df.columns:
            shipping = df["배송비"].fillna(0)
            free_shipping = (shipping == 0).sum()
            result["무료배송_비율"] = round(
                free_shipping / len(df) * 100, 1
            )
            result["평균배송비"] = int(shipping[shipping > 0].mean()) if (shipping > 0).any() else 0
            result["최대배송비"] = int(shipping.max())
        
        return result
    
    # ========== 6. 셀러 분석 ==========
    def get_seller_stats(self, df: pd.DataFrame) -> Dict:
        """
        판매자 통계
        """
        if df.empty:
            return {}
        
        result = {}
        
        if "쇼핑몰" in df.columns:
            names = df["쇼핑몰"].fillna("").astype(str).str.strip()
            sellers = names[names != ""].value_counts()
            if sellers.empty:
                return {
                    "총_셀러수": 0,
                    "상위_셀러": {},
                    "셀러당_평균상품수": 0,
                    "독점도(Top10)": 0,
                }
            result["총_셀러수"] = len(sellers)
            result["상위_셀러"] = sellers.head(10).to_dict()
            result["셀러당_평균상품수"] = round(sellers.mean(), 1)
            result["독점도(Top10)"] = round(
                sellers.head(10).sum() / sellers.sum() * 100, 1
            )  # 상위 10개 셀러 점유율
        
        return result
    
    # ========== 7. 신상품 등록 속도 (DB 기반) ==========
    def get_new_product_velocity(self, db, keyword: str, days: int = 7) -> Dict:
        """
        최근 N일간 새 상품 등록 속도
        """
        with sqlite3.connect(db.db_path) as conn:
            query = """
                SELECT DATE(first_seen) as date, COUNT(*) as new_products
                FROM products
                WHERE keyword = ? 
                  AND first_seen >= datetime('now', ?)
                GROUP BY DATE(first_seen)
                ORDER BY date
            """
            df = pd.read_sql_query(
                query, conn, 
                params=(keyword, f"-{days} days")
            )
        
        if df.empty:
            return {"일평균_신상품": 0, "트렌드": "N/A"}
        
        avg_new = df["new_products"].mean()
        
        # 증가/감소 추세
        if len(df) >= 2:
            recent = df["new_products"].tail(3).mean()
            earlier = df["new_products"].head(3).mean()
            if recent > earlier * 1.5:
                trend = "급증 "
            elif recent > earlier:
                trend = "증가 ↗️"
            elif recent < earlier * 0.5:
                trend = "급감 "
            else:
                trend = "안정 ➡️"
        else:
            trend = "데이터 부족"
        
        return {
            "일평균_신상품": round(avg_new, 1),
            "최대_신상품": int(df["new_products"].max()),
            "트렌드": trend,
            "상세": df.to_dict("records"),
        }
    
    # ========== 8. 관련 검색어 ==========
    def get_related_keywords(self, keyword: str) -> List[str]:
        """
        네이버/구글 관련 검색어
        """
        related = set()
        
        # 네이버
        try:
            url = f"https://search.naver.com/search.naver?query={keyword}"
            self.session.headers.update(AntiBlock.get_headers("https://www.naver.com/"))
            resp = self.session.get(url, timeout=10)
            
            # 연관 검색어 패턴
            patterns = [
                r'data-area="related"[^>]*>([^<]+)</a>',
                r'class="related_srch"[^>]*>([^<]+)<',
            ]
            for pattern in patterns:
                matches = re.findall(pattern, resp.text)
                related.update([m.strip() for m in matches if m.strip()])
        except Exception as e:
            print(f"  ⚠️ 네이버 관련검색어 오류: {e}")
        
        return list(related)[:20]
    
    # ========== 9. 카테고리 평균 통계 ==========
    def get_category_overview(self, df: pd.DataFrame) -> Dict:
        """
        카테고리 전체 한눈에 보기
        """
        if df.empty:
            return {}
        
        return {
            "총_상품수": len(df),
            "평균_가격": int(df["가격"].mean()) if "가격" in df.columns else 0,
            "가격_범위": f"{int(df['가격'].min()):,}원 ~ {int(df['가격'].max()):,}원"
                if "가격" in df.columns else "N/A",
            "평균_평점": round(df["평점"].mean(), 2) if "평점" in df.columns else 0,
            "총_리뷰수": int(df["리뷰수"].sum()) if "리뷰수" in df.columns else 0,
            "셀러_수": df["쇼핑몰"].nunique() if "쇼핑몰" in df.columns else 0,
        }
