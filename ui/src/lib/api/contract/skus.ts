/**
 * S4 후보 SKU · S5 SKU 상세 — Node 어댑터(`app/api/v2/sourcing/skus/**`).
 *   #17 GET  /api/v2/sourcing/skus?lane=pass|below|unpriced&sort=unit|rate    대조된 SKU 표 — 동일상품·판매가 예측 행(저장분만 — 외부 호출 0)
 *   #18 GET  /api/v2/sourcing/skus/{origin}/{no}?keyword=                     국내 도매 SKU 한 건(도매꾹 상세 조회 + 저장된 대조)
 *   #19 POST /api/v2/sourcing/skus/{origin}/{no}/match                        시장가 대조(같은 상품 찾기) — 결과 저장
 *
 * 🔴 마진은 SKU 행에만, 행마다 판매 방식별 최소마진(위탁 10% · 사입 15%)을 함께 싣는다(S4 완료 조건 ②).
 * 🔴 광고비 항목 0(C-8). 마진 옆에는 판매가 근거 수준이 항상(S5 완료 조건 ②).
 * 해외 SKU(1688·temu·aliexpress) 상세는 아직 옛 화면이다(#20 해외 교차 확인과 함께 다음 단계).
 */
import type { Res } from "./common";
import type { DraftStatus, LegalJudgement, SaleBasis, SkuVerdict } from "./keywordDetail";
import type { MarketEvidence, MarketSupply } from "./market";

/** 레인 = 판정. pass 추천 · below 비추천 · unpriced 판단 보류(원가 미확인 또는 판매가 미상) */
export type SkuLane = "pass" | "below" | "unpriced";

/**
 * 판매가 근거 — 동일상품(국내에 정확히 같은 상품) · 판매가 예측(같은 종류·용도 상품군 중앙값) · 판매가 미상.
 * 원본: lib/margin.ts SaleBasisKind · judgeSale(국내·해외 공통 단일 규칙, 대표님 2026-09-24).
 */
export type SaleBasisKind = "same" | "predicted" | "unknown";
/** 판정 — 판매가 ≥ 최소마진가 추천 · 미만 비추천 · 판매가 미상·원가 미확인 판단 보류. 근거와 따로 보인다 */
export type SaleJudgement = "추천" | "비추천" | "판단 보류";

export interface SaleJudgementView {
  basis: SaleBasisKind;
  /** "동일상품 · 네이버 ○○ 9,900원" · "판매가 예측 · 같은 종류 상품 7건 중앙값 12,000원" · "판매가 미상 — …" */
  basisLabel: string;
  /** 판매가(동일상품가·예측가). 미상이면 null. 🔴 최소마진가로 채우지 않는다 */
  price: number | null;
  /** 예측일 때 표본 수와 대표 상품(최대 3) */
  sampleN: number | null;
  samples: { title: string; price: number }[];
  /** 최소마진가(판정 문턱). 원가 미확인이면 null */
  minMarginPrice: number | null;
  judgement: SaleJudgement;
  reason: string;
  calculation?: { lines: { label: string; amount: number }[]; effectiveFeeRate: number; margin: number; marginRate: number } | null;
  assumptions?: string[];
}
export type SkuSort = "unit" | "rate";

export interface SkuListRow {
  /** {origin}:{no} */
  id: string;
  origin: "supply" | "dome";
  no: string;
  title: string;
  /** 발견 키워드(대조를 돌린 키워드) */
  keyword: string;
  /**
   * 경로 — 판정 근거로 정한다(app/api/v2/_lib/skuList.ts). EXACT = 동일상품 판정(같은 상품의 시장가) ·
   * 신규등록 = 판매가 예측(애매 대조 + 같은 종류 상품군 중앙값 — 동일상품가 없음) · null = 근거 없음(판매가 미상 → 판단 보류).
   */
  route: "EXACT" | "신규등록" | null;
  buyVia: "위탁" | "사입";
  /** 원가 — lib/margin.ts purchaseCost(해당 시장·최소 주문 수량의 도매꾹 상세 공급가). 배송비는 shipBorne 따로 */
  cost: number;
  /** 원가가 상세로 확정됐나. false = 목록가뿐(원가 미확인 → 판단 보류) */
  costConfirmed: boolean;
  costNote: string | null;
  shipBorne: number;
  /** 판매가(judge.price) — 동일상품가 또는 예측가. 둘 다 없거나 비교 불가면 null(lane unpriced). 0 으로 채우지 않는다 */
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
  /** 판정 사유 — SKU 상세 verdictReason 과 같은 함수(app/api/v2/_lib/skuDetail.ts skuVerdictOf) */
  verdictReason: string;
  competition: string | null;
  /** 발견 키워드를 ★ 확정했나 */
  starred: boolean;
  draft: { id: string; status: DraftStatus } | null;
  matchedDate: string;
  /** 판매가 근거·판정(lib/margin.ts judgeSale) */
  judge: SaleJudgementView;
  /**
   * [등록 준비] — 판정과 무관하게 있다(비추천·보류여도 사람이 등록할 수 있다, 대표님 2026-09-24).
   * 상품명 법무 차단·법무 규칙표 못 읽음이면 null — 사유는 registerDisabledReason(SKU 상세와 같은 규칙).
   */
  registerHref: string | null;
  registerDisabledReason: string | null;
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
  /** 원가(lib/margin.ts purchaseCost). 원가 미확인이면 0 + costNote */
  cost: number;
  costConfirmed: boolean;
  /** 원가 근거("위탁(도매매) 상세 공급가 · 최소 주문 1개 기준 …") 또는 미확인 사유 */
  costNote: string | null;
  /** 원가를 잡은 주문 수량(사입 = MOQ) */
  costQty: number | null;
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
  /** 판매가 근거·판정(lib/margin.ts judgeSale) — 목록(#17)·초안·등록 준비와 같은 함수 */
  judge: SaleJudgementView;
  /** 저장된 대조(새것 먼저) */
  matches: SkuMatch[];
  /**
   * 시장 근거 패널(app/api/v2/_lib/marketEvidence.ts skuMarketEvidence) — 저장된 대조로 만든 국내 판매처 표·판매가 근거 한 줄.
   * supply(위탁·사입·묶음)는 #18c 가, overseas 는 #20 [해외 교차 확인]이 화면에서 채운다(여기서는 null).
   */
  marketEvidence: MarketEvidence;
  legal: LegalJudgement;
  difficulty: { level: string; reasons: string[] } | null;
  certReason: string;
  /**
   * 등록 준비 — S8 초안 만들기(/review/new?origin=&no=&keyword=&judgement=&reason=, 앱 안 경로).
   * 비추천·판단 보류·재고·이미지 문제(blockReason)로는 막지 않는다(대표님 2026-09-24) — 누르기 전·초안 화면에 경고로 보인다.
   * **법무 차단(legal.blocked)만 null** — 사유는 registerDisabledReason. 초안 만들기(from-sku)도 같은 판정으로 한 번 더 막는다.
   */
  registerHref: string | null;
  registerDisabledReason: string | null;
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

/**
 * #18c — 같은 상품번호를 위탁(도매매)·사입(도매꾹) 두 시장에서 도매꾹 상세(lib/domeggook.ts supplyDetail)로 직접 읽는다(조회 2건).
 * 판매가 = 저장된 대조의 판매가 근거(lib/margin.ts judgeSale — SKU 상세와 같은 입력). 없으면 null(손익분기만).
 * supply = 시장 근거 패널의 위탁·사입 두 칸 + 묶음 원가표(app/api/v2/_lib/marketEvidence.ts supplySection).
 */
export type SkuCompareRes = Res<{
  /** 비교에 쓴 판매가 — 판매가 근거가(동일상품가·예측가). 없으면 null */
  salePrice: number | null;
  saleLabel: string;
  supply: MarketSupply;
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
  /** 최소마진가(판정 문턱 = judge.minMarginPrice) */
  floorPrice: number | null;
  minMarginRate: number;
  priceGapRatio: number | null;
  priceGapWarning: boolean;
  note: string;
  /**
   * 판매가 근거·판정(lib/margin.ts judgeSale — 국내와 같은 규칙, 원가 = 수입원가).
   * 🔴 국내 시세는 키워드로 모은 표본이라 판매가 근거(동일상품·같은 종류 예측)가 아니다 — 지금은 늘 판매가 미상·판단 보류.
   * 그래서 판매가·마진·시장 판단·자동 등록 준비 칸은 싣지 않는다(lib/overseasOpportunity.ts).
   */
  judge: SaleJudgementView;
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
  /** 해외 SKU 등록은 2단계 — 버튼 자리만 두고 비활성 사유를 싣는다 */
  registerHref: string | null;
  registerDisabledReason: string | null;
}

export type OverseasSkuRes = Res<{ sku: OverseasSku }>;
