export const LIVE_MARKET_SOURCES = [
  "brightdata_naver",
  "serpapi_naver",
  "danawa_live",
] as const;

/** 리뷰 척도·상품 ID(nvMid)를 공유하는 네이버 공급자. 채점과 추천 신호가 같은 모집단을 읽는다. */
export const NAVER_REVIEW_SOURCES = ["brightdata_naver", "serpapi_naver"] as const;

export type MarketSource = (typeof LIVE_MARKET_SOURCES)[number];

export const MARKET_SOURCE_LABEL: Record<string, string> = {
  brightdata_naver: "Bright Data · 네이버",
  serpapi_naver: "SerpApi · 네이버",
  danawa_live: "다나와 직접 조회",
  naver_shopping: "네이버 쇼핑 API 저장분",
  danawa: "다나와 배치 저장분",
  enuri: "에누리 저장분",
  smartstore: "스마트스토어 구간",
  exa_coupang: "쿠팡 검색 인덱스",
};

export function marketSourceLabel(source: string): string {
  return MARKET_SOURCE_LABEL[source] ?? source;
}
