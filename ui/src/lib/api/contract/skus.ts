/**
 * S4 후보 SKU · S5 SKU 상세 — Node 어댑터(`app/api/v2/sourcing/skus/**`).
 *   #17 GET  /api/v2/sourcing/skus?lane=pass|below|unpriced&sort=unit|rate    같은 상품으로 확인된 SKU 표(저장분만 — 외부 호출 0)
 *   #18 GET  /api/v2/sourcing/skus/{origin}/{no}?keyword=                     국내 도매 SKU 한 건(도매꾹 상세 조회 + 저장된 대조)
 *   #19 POST /api/v2/sourcing/skus/{origin}/{no}/match                        시장가 대조(같은 상품 찾기) — 결과 저장
 *
 * 🔴 마진은 SKU 행에만, 행마다 판매 방식별 최소마진(위탁 10% · 사입 15%)을 함께 싣는다(S4 완료 조건 ②).
 * 🔴 광고비 항목 0(C-8). 마진 옆에는 판매가 근거 수준이 항상(S5 완료 조건 ②).
 * 해외 SKU(1688·temu·aliexpress) 상세는 아직 옛 화면이다(#20 해외 교차 확인과 함께 다음 단계).
 */
import type { Res } from "./common";
import type { DraftStatus, LegalJudgement, SaleBasis, SkuVerdict } from "./keywordDetail";

export type SkuLane = "pass" | "below" | "unpriced";
export type SkuSort = "unit" | "rate";

export interface SkuListRow {
  /** {origin}:{no} */
  id: string;
  origin: "supply" | "dome";
  no: string;
  title: string;
  /** 발견 키워드(대조를 돌린 키워드) */
  keyword: string;
  /** product_match verdict=matched 만 싣는다 — 같은 상품이 시장에서 확인된 EXACT 경로 */
  route: "EXACT";
  buyVia: "위탁" | "사입";
  /** 매입가 + 셀러 부담 배송비 */
  cost: number;
  shipBorne: number;
  /** 판매가 근거 = 같은 상품의 시장가. 없거나 비교 불가면 null(lane unpriced) */
  sellPrice: number | null;
  saleLabel: string;
  similarity: number | null;
  breakEven: number;
  marginUnit: number | null;
  marginRate: number | null;
  minMarginRate: number;
  vsMin: number | null;
  lane: SkuLane;
  /** 판정 — 최소마진 이상+EXACT = S급 · 미달 = 탈락 · 판매가 미확인 = 관찰(C-2 가정) */
  verdict: SkuVerdict;
  competition: string | null;
  /** 발견 키워드를 ★ 확정했나 */
  starred: boolean;
  draft: { id: string; status: DraftStatus } | null;
  matchedDate: string;
}

export type SkuListRes = Res<{
  lane: SkuLane;
  sort: SkuSort;
  rows: SkuListRow[];
  /** 레인별 수(필터 전) */
  counts: Record<SkuLane, number>;
  /** 대조된 SKU 수 · 가장 최근 대조 날짜 */
  matchedTotal: number;
  latestDate: string | null;
  /** 제외 요약 — 등록 카테고리(켜진 시장) 밖 · 키워드가 인증·판매금지 품목 */
  excluded: { outOfFocus: number; legal: number };
  reason: string | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #18
// ─────────────────────────────────────────────────────────────────────────

export interface SkuTier {
  qty: number;
  price: number;
}

export interface SkuMatch {
  source: string | null;
  title: string | null;
  price: number | null;
  similarity: number | null;
  verdict: string;
  note: string | null;
  date: string;
  keyword: string;
}

export interface SkuDetail {
  origin: "supply" | "dome";
  no: string;
  title: string;
  image: string | null;
  keyword: string | null;
  buyVia: "위탁" | "사입";
  sourceUrl: string;
  /** 매입(도매꾹 상세) */
  cost: number;
  tiers: SkuTier[];
  moq: number | null;
  initialCapital: number | null;
  shippingFee: number;
  shippingBearer: string;
  inventory: number;
  optionCount: number;
  model: string | null;
  modelUsable: boolean;
  imageReusable: boolean;
  country: string | null;
  categoryPath: string[];
  /** 결론 줄 */
  breakEven: number | null;
  sale: { basis: SaleBasis; price: number | null; label: string };
  marginUnit: number | null;
  marginRate: number | null;
  minMarginRate: number;
  vsMin: number | null;
  route: "EXACT" | "신규등록" | null;
  verdict: SkuVerdict;
  verdictReason: string;
  /** 저장된 대조(새것 먼저) */
  matches: SkuMatch[];
  legal: LegalJudgement;
  difficulty: { level: string; reasons: string[] } | null;
  certReason: string;
  /** 등록 준비(옛 등록 화면) — 법무 차단이면 null + blockReason */
  registerHref: string | null;
  blockReason: string | null;
}

export type SkuDetailRes = Res<{ sku: SkuDetail }>;

export type SkuMatchRes = Res<{
  verdict: "matched" | "ambiguous" | "no_match";
  marketTitle: string | null;
  marketPrice: number | null;
  similarity: number | null;
  note: string | null;
  persisted: boolean;
  persistWarning: string | null;
}>;
