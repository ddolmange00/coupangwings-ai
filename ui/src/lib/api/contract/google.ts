import type { Res } from "./common";

/**
 * POST /api/v2/market/google — 구글 쇼핑 판매 목록(lib/googleShopping.ts). 🔴 외부 호출 · Bright Data 월 무료 크레딧 1 사용
 *    (네이버 시세 수집과 같은 5,000 한도를 나눠 쓴다 — 다 쓰면 멈추고 청구는 없다). 화면 버튼으로만 부른다.
 * query = 검색어(보통 상품명) · title = 우리 상품명(유사도로 같은 상품 후보·비슷한 상품을 가르고 관련 없는 것은 버린다).
 */
export interface GoogleShoppingReq {
  query: string;
  title: string;
}

export interface GoogleShoppingItem {
  title: string;
  price: number;
  mall: string | null;
  /** 리뷰 수 — 구글이 안 주면 null(모름) */
  reviewCount: number | null;
  /** 구글 쇼핑 상품 창 주소(판매몰 직접 주소가 아니다) */
  url: string | null;
  similarity: number;
  /** same = 같은 상품 후보 · related = 비슷한 상품 */
  kind: "same" | "related";
}

export type GoogleShoppingRes = Res<{
  items: GoogleShoppingItem[];
  /** 우리 상품과 관련 없어 버린 결과 수 */
  unrelated: number;
  /** 가격·제목이 없어 버린 결과 수 */
  dropped: number;
  /**
   * 이달 남은 Bright Data 무료 크레딧(앱 장부 기준).
   * 구글 결과에는 배송비가 없고 화면도 싣지 않는다 — 실제로 팔리는 가격이 판매가를 정하는 근거라 배송비는 보지 않는다(대표님 2026-09-26)
   */
  remaining: number;
}>;
