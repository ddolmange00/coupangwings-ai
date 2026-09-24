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
  /** 등록 준비 — S8 초안 만들기(/review/new?origin=&no=&keyword=, 앱 안 경로). 법무 차단이면 null + blockReason */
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

// ─────────────────────────────────────────────────────────────────────────
// #18c GET /api/v2/sourcing/skus/{origin}/{no}/compare — 매입 방식 비교표(위탁·사입 — 같은 상품번호를 두 시장에서)
// #20  POST /api/v2/sourcing/skus/{origin}/{no}/overseas — 해외 교차 확인(상품명 기준, 참고 채널 · 1일 캐시)
// ─────────────────────────────────────────────────────────────────────────

/** 같은 판매가에 비춘 한 매입 경로 */
export interface CompareRow {
  via: "위탁" | "사입";
  origin: "supply" | "dome";
  /** 이 시장에 없거나 조회 실패면 false + reason */
  available: boolean;
  reason: string | null;
  cost: number | null;
  moq: number | null;
  initialCapital: number | null;
  tiers: SkuTier[];
  shippingFee: number | null;
  shippingBearer: string | null;
  inventory: number | null;
  breakEven: number | null;
  marginUnit: number | null;
  marginRate: number | null;
  minMarginRate: number;
  /** 최소마진 이상인가. 판매가를 모르면 null */
  pass: boolean | null;
  /** 지금 보고 있는 SKU 인가 */
  current: boolean;
}

export type SkuCompareRes = Res<{
  /** 비교에 쓴 판매가 — 저장된 같은 상품 대조가. 없으면 null(손익분기만 비교) */
  salePrice: number | null;
  saleLabel: string;
  rows: CompareRow[];
}>;

export interface OverseasAlt {
  name: string;
  site: string;
  url: string | null;
  currency: string | null;
  priceValue: number | null;
  /** 환산 원화(상품가) */
  krw: number | null;
  /** 매입원가 = CIF + 관세(부가세 제외) — 국제배송 미표기면 하한 */
  landedKrw: number | null;
  shippingMissing: boolean;
  dutyLabel: string | null;
  vatPrepay: number | null;
  moq: string | null;
  landedReason: string | null;
  /** 같은 판매가에 비춘 개당 마진·마진율(해외 최소마진 기준). 판매가·원가를 모르면 null */
  marginUnit: number | null;
  marginRate: number | null;
  pass: boolean | null;
}

export type OverseasAltRes = Res<{
  query: string;
  translated: boolean;
  translateNote: string | null;
  items: OverseasAlt[];
  minMarginRate: number;
  salePrice: number | null;
  fxReason: string | null;
  importRatesReady: boolean;
  cached: boolean;
}>;

export interface OverseasAltReq {
  /** 검색할 상품명(화면의 SKU 이름) */
  name: string;
  /** 비교할 판매가(화면의 판매 근거가). 없으면 null */
  salePrice: number | null;
}

// ─────────────────────────────────────────────────────────────────────────
// #18b GET  /api/v2/sourcing/overseas/{platform}/{id}?keyword=        해외 SKU 상세(읽기 — 저장된 스냅샷 + 저장된 국내 시세)
//      POST /api/v2/sourcing/overseas/{platform}/{id}/market?keyword= 국내 시세 조회(네이버·쿠팡 — 6시간 캐시) 뒤 같은 모양
// 🔴 동일 SKU 매칭이 아니다 — 이 해외 상품 자체를 국내에 신규등록했을 때의 사업성. 가격 격차가 크면 오역·다른 상품군 경고.
// ─────────────────────────────────────────────────────────────────────────

export type OverseasPlatform = "1688" | "temu" | "aliexpress";

export interface OverseasOpportunity {
  priceKrw: number | null;
  shippingKrw: number | null;
  landedCostKrw: number | null;
  shippingMissing: boolean;
  dutyKrw: number | null;
  vatPrepayKrw: number | null;
  marketSampleN: number;
  soldSampleN: number;
  marketLow: number | null;
  marketP25: number | null;
  marketMedian: number | null;
  marketP75: number | null;
  marketHigh: number | null;
  floorPrice: number | null;
  suggestedPrice: number | null;
  marginRate: number | null;
  marginKrw: number | null;
  minMarginRate: number;
  /** strong · viable · watch · uncompetitive · floor_only */
  viability: string;
  priceGapRatio: number | null;
  priceGapWarning: boolean;
  autoReady: boolean;
  note: string;
}

export interface OverseasSku {
  platform: OverseasPlatform;
  platformLabel: string;
  id: string;
  keyword: string;
  title: string;
  image: string | null;
  url: string | null;
  currency: string;
  priceOriginal: number;
  priceKrw: number | null;
  fxRate: number | null;
  shippingOriginal: number | null;
  moq: number | null;
  seller: string;
  rating: number | null;
  reviewCount: number | null;
  salesText: string;
  firstSeen: string;
  lastSeen: string;
  /** 보조 경로로 읽었거나 원문 시점을 보증 못 하면 그 사실 */
  sourceNote: string | null;
  /** 저장된 국내 시세 — 조회 전이면 null */
  market: { collectedAt: string; sampleN: number; attempts: { platform: string; ok: boolean; itemCount: number; reason: string }[] } | null;
  /** 국내 시세가 있을 때만 */
  opportunity: OverseasOpportunity | null;
  legal: LegalJudgement;
}

export type OverseasSkuRes = Res<{ sku: OverseasSku }>;
