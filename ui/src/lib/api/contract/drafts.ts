import type { SaleComposition } from "./saleComposition.ts";

/**
 * S7 검수 큐 · S8 검수 — Node 어댑터(`app/api/v2/drafts/**` · `app/api/v2/register/preview`)가 답한다.
 *   #28 GET   /api/v2/drafts?status=&q=               초안 목록 + 상태별 건수 + 마지막 자동 실행
 *   #29 GET   /api/v2/drafts/{id}                     초안 한 건 + 미리보기(전송 HTML 과 같은 함수) + 앞뒤 초안
 *   #30 POST  /api/v2/drafts/{id}/decision            승인 · 반려 · 다시 열기
 *   #30b POST /api/v2/drafts/{id}/agent-review        외부 에이전트 검수(조언만 — 승인·판매가·등록을 바꾸지 않음)
 *   #30b GET  /api/v2/drafts/{id}/agent-review        그 초안의 외부 검수(새것 먼저)
 *   #31 POST  /api/v2/drafts/{id}/rebuild             사진·사양 다시 읽기(수 분 — 끝난 뒤 응답)
 *   #32 PATCH /api/v2/drafts/{id}                     편집 저장(요약 · 강조 문구 · 사양 · 사진 고르기) — C-5 신설
 *   #34 POST  /api/v2/register/preview                편집 중 미리보기(저장 없이 계산만) — C-6 서버 1곳
 *   #28b POST /api/v2/drafts/from-sku                 SKU 하나로 초안 만들기(S5 [등록 준비] → /review/new) — 옛 /products/new 직행 대신
 *
 * 🔴 미리보기 = 전송 HTML: #29·#34 모두 lib/draftRender.ts renderDraft 한 함수로 만든다(쿠팡 등록 #35 도 같은 함수).
 * 🔴 GET(#28·#29)은 읽기 전용 DB — 부작용 0. 쓰기(#30~#32)는 쿠키 이름을 처리자로 access_log 1줄(logReason).
 * 🔴 AI 재검증 줄은 이모지 대신 상태어(level)로 싣는다(S8 "상태어로").
 * 원본 타입: lib/productDraft.ts(ProductDraft·DraftEvidence) · lib/detailPage.ts(ProductSpec) — 바뀌면 여기와 app/api/v2/_lib/drafts.ts 를 같이 고친다.
 */
import type { Res } from "./common";
import type { MarketEvidence, MarketLinkKind } from "./market";
import type { SaleBasisKind, SaleJudgement } from "./skus";
import type { CertificationOption, NoticeCategory, NoticeInput } from "./productNotices";
import type { DraftRegistration } from "./registration";
import type { DetailBlock, DetailPolicy } from "./detailContent";
import type { TrademarkAck, TrademarkBadge, TrademarkHit, TrademarkVerdict } from "./trademark";
import type { CoupangModeFields, OverseasCostLineView, OverseasDraftSource, OverseasLegalView, OverseasSameInput, SourcingMode } from "./overseas";
export type { DraftRegistration } from "./registration";

/** 원가 배송비 계산 입력. 원본 공급규칙과 고객 출고 설정을 구분한다(계산은 서버). */
export interface RegisterShippingBasis {
  market: "supply" | "dome";
  supplierFee: number;
  supplierBearer: string;
  /** lib/supplyCompare.ts ShippingRule의 직렬화 계약. 화면은 계산하지 않고 서버에 돌려준다. */
  rule?: { type: string; bearer: "S" | "P" | "C"; fee: number | null; perUnits: number | null; raw: string; unknown: string | null; tiers?: { qty: number; fee: number }[] };
  domeMoq: number;
  outboundShippingFee: number;
}

/** lib/productDraft.ts DraftStatus — 화면 말: 검수 전 · 사람이 볼 차례 · 승인됨 · 등록됨 · 접음 */
export type DraftStatus = "draft" | "ai_reviewed" | "ready" | "held" | "approved" | "listed" | "dropped" | "trashed";

/** 가격 근거 — 강한 순. confirmed 같은 상품 · band 동종 시세 밴드 · pool 키워드 표본(약함) · floor 하한만(가장 약함) */
export type PriceBasis = "confirmed" | "band" | "pool" | "floor";

/** 마지막 처리 — access_log 의 그 초안 마지막 줄. action 은 화면 말(승인·반려·다시 열기·편집·다시 읽기 …) */
export interface Handled {
  name: string;
  at: string;
  action: string;
}

/** review_notes 한 줄. block=차단 · warn=경고 · note=참고 · price=판매가 제안 · unknown=확인 못 함 · decision=사람 판정 기록 · text=그 밖 */
export interface ReviewLine {
  level: "block" | "warn" | "note" | "price" | "unknown" | "decision" | "text";
  text: string;
}

// ─────────────────────────────────────────────────────────────────────────
// #28
// ─────────────────────────────────────────────────────────────────────────

export interface DraftListRow {
  id: string;
  keyword: string;
  title: string;
  /** 도매매 · 도매꾹 · 해외 소스 이름 */
  supplySource: string;
  supplyNo: string;
  /** 매입가(배송비 부담분 포함) */
  supplyCost: number;
  price: { low: number; mid: number; high: number; floor: number };
  /** 0~1. 모르면 null */
  marginRate: number | null;
  /** 판정이 보류여도 초안 판매가(price.mid)에 팔면 남는 마진율(근거 아님, "이 가격이면"). floor·pool 은 null. 옛 서버 응답엔 없다 */
  marginRateAtPrice?: number | null;
  priceBasis: PriceBasis;
  status: DraftStatus;
  /** 대표 사진 원본 URL(화면은 #36 /api/img 로 줄여 받는다). 없으면 null */
  heroImage: string | null;
  /** AI 재검증 차단·경고 줄 수 */
  blockers: number;
  warnings: number;
  handled: Handled | null;
  /** review_notes 마지막 줄. 없으면 null. 옛 응답엔 없다 */
  reviewExcerpt?: string | null;
  createdAt: string;
  updatedAt: string;
  /** 상표 의심(lib/trademarkStore.ts trademarkBadges — 상품명·저장된 사진 글자·로고). 없으면 null · 옛 서버 응답엔 없다 */
  trademark?: TrademarkBadge | null;
}

export interface LastRun {
  snapshotDate: string;
  startedAt: string;
  finishedAt: string | null;
  /** 실패·중단 사유(없으면 null) */
  note: string | null;
}

/** status 가 없으면 ai_reviewed(사람이 볼 차례). 한 번에 최대 500행(total·truncated 로 잘림을 알린다) */
export type DraftsRes = Res<{
  status: DraftStatus;
  q: string | null;
  counts: Record<DraftStatus, number>;
  rows: DraftListRow[];
  total: number;
  truncated: boolean;
  lastRun: LastRun | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #29
// ─────────────────────────────────────────────────────────────────────────

/** 쿠팡 사양 칸(lib/detailPage.ts ProductSpec 의 글자 칸) */
export type SpecKey = "brand" | "modelNo" | "kcCert" | "material" | "color" | "power" | "size" | "weight" | "madeIn" | "maker";

/**
 * 추천 판매가(lib/pricing.ts PriceRecommendation 복사 — 바뀌면 같이 고친다). 2026-10-10 이후 초안부터 있다(옛 초안은 없음).
 * 🔴 광고비는 기대 이익에서 빼지 않는다(대표님 2026-09-21 — 입찰가는 수익성 증거). ad 는 [가정] 시나리오로만 보인다.
 */
export interface PriceRecommendationView {
  /** 추천 판매가(무료배송 등록가). 근거가 없거나 최소 수익가를 못 맞추면 null — 사람이 정한다 */
  salePrice: number | null;
  /** 정가(할인 전) — 근거 있는 기준가가 없으면 판매가와 같다 */
  originalPrice: number | null;
  originalPriceNote: string;
  range: { low: number; high: number } | null;
  /** 최소 수익가 — 이 아래면 최소마진 미달 또는 공급사 규정 위반 */
  minViablePrice: number | null;
  floorBinding: "margin" | "resale" | null;
  /** 추천가로 팔 때 공헌이익(광고 전) · 줄 = 판매가·매입가·배송비·수수료·부가세… */
  expected: { margin: number; marginRate: number; breakEvenPrice: number; effectiveFeeRate: number; lines: { label: string; amount: number }[] } | null;
  fee: { rate: number; source: string; label: string };
  position: { anchor: number | null; diff: number | null; label: string };
  ad: { status: "assumed" | "none"; includedInMargin: false; bid: number | null; cvr: number | null; perOrder: number | null; marginAfterAd: number | null; marginRateAfterAd: number | null; note: string };
  returns: { applied: boolean; note: string };
  reasons: string[];
}

/** lib/productDraft.ts DraftEvidence 복사 */
export interface DraftEvidence {
  matched: {
    title: string;
    price: number;
    url: string | null;
    basis: "image" | "title";
    priceEvidence: "sold" | "listed" | "unknown";
    reviewCount: number | null;
    /** 2026-09-26 이후 초안부터(옛 초안은 없음 = 기록 없음) */
    mall?: string | null;
    shippingFee?: number | null;
    linkKind?: MarketLinkKind | null;
  } | null;
  band: {
    low: number;
    median: number;
    high: number;
    sampleN: number;
    soldSamples: number;
    /** 선택 칸은 2026-09-26 이후 초안부터(옛 초안은 없음 = 기록 없음) */
    samples: { title: string; price: number; mall?: string | null; shippingFee?: number | null; url?: string | null; linkKind?: MarketLinkKind | null; reviewCount?: number | null }[];
  } | null;
  competition: { sellerCount: number; coupangLowest: number | null } | null;
  alternatives: { source: string; landedCost: number; url: string; moq?: number | null }[];
  quality: { rating: number | null; reviewCount: number | null } | null;
  marketQuality: { rating: number | null; reviewCount: number | null } | null;
  collectedAt: string;
  /** 원가 분해(2026-09-24 이후 초안) — unit = 도매꾹 상세 공급가(최소 주문 수량) · shipBorne = 셀러 부담 배송비 */
  cost?: { unit: number; shipBorne: number; shipFee: number; shipBearer: string };
  /** 초안을 만들 때의 판정(2026-09-24 이후 초안) */
  judgement?: { basis: SaleBasisKind; judgement: SaleJudgement; reason: string; minMarginPrice: number | null };
  /** 추천 판매가와 근거(2026-10-10 이후 초안) */
  pricing?: PriceRecommendationView;
}

/**
 * 초안의 원가·판매가·판정 — 서버가 초안 값(supplyCost·price.mid·priceBasis)으로 lib/margin.ts judgeSale 을 다시 돌린 결과.
 * SKU 목록·SKU 상세·등록 준비와 같은 함수라 숫자와 판정이 같다. 옛 초안(원가 분해 없음)은 costUnit null.
 */
export interface DraftSaleView {
  /** 원가(도매 제시가) — 옛 초안이면 null(실질원가 supplyCost 만 안다) */
  costUnit: number | null;
  /** 셀러 부담 배송비 — 옛 초안이면 null */
  shipBorne: number | null;
  /** 실질원가 = 원가 + 셀러 부담 배송비(= supplyCost) */
  realCost: number;
  basis: SaleBasisKind;
  basisLabel: string;
  price: number;
  minMarginPrice: number | null;
  judgement: SaleJudgement;
  reason: string;
}

export interface DraftSectionView {
  kind: "hero" | "spec" | "option" | "shipping" | "caution" | "seo" | "image" | "highlight" | "detail";
  heading: string;
  body: string;
  /** supply·market = 원문 사실 · generated = AI 문장 · human = 사람 수정 · agent = 외부 에이전트 수정 */
  from: "supply" | "market" | "generated" | "human" | "agent";
}

/** renderDraft 결과(전송 HTML 과 같은 함수) */
export interface DraftPreview {
  html: string;
  /** 서버가 렌더한 HTML의 SHA-256. 옛 응답은 없으며 등록 전 새 미리보기를 받아야 한다. */
  htmlDigest?: string;
  heroImage: string | null;
  detailImages: string[];
  spec: Partial<Record<SpecKey, string>> & { extra?: Record<string, string> };
  summary: string | null;
  highlights: string[];
  /** 렌더에 필요한데 없는 것 — 등록 불가 사유 */
  missing: string[];
  overriddenSpec: string[];
}

export interface DraftDetail {
  id: string;
  keyword: string;
  title: string;
  supplySource: string;
  supplyNo: string;
  supplyUrl: string;
  supplyCost: number;
  priceBasis: PriceBasis;
  price: { low: number; mid: number; high: number; floor: number };
  marginRate: number | null;
  status: DraftStatus;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  evidence: DraftEvidence;
  review: ReviewLine[];
  sections: DraftSectionView[];
  /** 검색태그(seo 조각) — 상세페이지 본문에는 싣지 않는다 */
  searchTags: string[];
  sale: DraftSaleView;
  /**
   * 시장 근거 패널(읽기 전용 — app/api/v2/_lib/marketEvidence.ts draftMarketEvidence). 초안에 저장된 근거만 쓴다(외부 조회 0) —
   * 위탁·사입 두 칸·묶음 원가표는 도매꾹 조회가 필요해 null(supplyNote 가 이유 · 등록 단계에서 채운다).
   */
  marketEvidence: MarketEvidence;
  /** 매입 방식(CP-28) — 없으면(옛 응답) domestic */
  sourcingMode?: SourcingMode;
  /** 해외 매입 원문(환율·운영자 입력·원가 분해·법무 경로) — 해외 초안만 · 국내 null */
  overseas?: OverseasDraftSource | null;
}

/** 편집 칸의 지금 값 — 사진은 고를 수 있는 전체(pool)와 지금 고른 것 */
export interface DraftEditState {
  summary: string | null;
  highlights: string[];
  spec: Partial<Record<SpecKey, string>>;
  hero: string | null;
  images: string[];
  pool: string[];
  /** 쿠팡 검색어(seo 조각) — 등록 때 items[].searchTags 로 나간다 */
  searchTags: string[];
  /** 저장된 쿠팡 등록 입력 — 아직 안 정했으면 null(등록 정보를 불러오면 미리 채워 저장한다) */
  registration: DraftRegistration | null;
  /**
   * 상세페이지 내용 블록 — points(핵심 셀링포인트) · composition · size · options · usage · care · caution 순서.
   * from: generated = 원문 근거로 AI 가 옮김(quotes = 줄마다 원문 근거) · human = 사람이 고침 · agent = 외부 에이전트가 고침 · null = 비었음(채울 것)
   */
  content: { block: "points" | DetailBlock; label: string; lines: string[]; from: DraftSectionView["from"] | null; source: string | null; quotes: string[] }[];
}

export interface HistoryRow {
  at: string;
  name: string;
  action: string;
  detail: string | null;
}

export type DraftRes = Res<{
  draft: DraftDetail;
  preview: DraftPreview;
  edit: DraftEditState;
  handled: Handled | null;
  /** 이 초안의 access_log(최근 20, 새것 먼저) */
  history: HistoryRow[];
  /** 같은 상태 목록(최근 처리순)에서 앞·뒤 — index -1 이면 목록 밖 */
  neighbors: { prev: string | null; next: string | null; index: number; total: number };
  /** 등록 화면(아직 옛 화면 /products/new) — 승인됨일 때만 쓴다 */
  registerHref: string;
  /** 외부 에이전트 검수(새것 먼저, 최대 10). 조언이며 승인·판매가·등록을 바꾸지 않는다. 옛 서버 응답엔 없다 */
  agentReviews?: AgentReview[];
  /** 2단계 가격 근거. 아직 다시 매기지 않았으면 null */
  saleBasis?: {
    basis: "exact" | "median" | "minmargin" | null;
    label: string | null;
    note: string | null;
    salePrice: number | null;
    minMarginPrice: number | null;
    autoDrop: boolean;
  } | null;
  exactOffers?: {
    url: string;
    seller: string;
    price: number;
    shipping: number;
    source: string;
    confidence: "confirmed" | "photo_spec" | "similar" | "excluded";
    matched: { model?: string | null; capacity?: string | null; quantity?: string | null; components?: string | null; options?: string | null };
    excludeReason?: string | null;
    checkedAt: string;
    inStock?: boolean;
    overseas?: boolean;
  }[];
}>;

// ─────────────────────────────────────────────────────────────────────────
// #30 · #31 · #32 · #34
// ─────────────────────────────────────────────────────────────────────────

export const AGENT_VERDICTS = ["recommend_approve", "recommend_reject", "needs_fix"] as const;
/** 외부 에이전트 판정 권고. 승인(approved)·반려(dropped)가 아니다 */
export type AgentVerdict = (typeof AGENT_VERDICTS)[number];

export interface AgentEvidence {
  url: string;
  /** 그 주소에서 본 가격(원). 가격을 못 봤으면 null */
  price: number | null;
  note: string | null;
}

export interface AgentMarginSummary {
  /** 사람이 읽는 재계산 요약 */
  summary: string;
  supplyCost: number | null;
  salePrice: number | null;
  /** 0 이상 1 미만. 15% = 0.15. 초안에 반영하지 않는다 */
  marginRate: number | null;
}

/** 저장된 외부 검수 한 건 */
export interface AgentReview {
  id: number;
  draftId: string;
  reviewer: string;
  verdict: AgentVerdict;
  notes: string;
  suggestedPrice: number | null;
  priceRationale: string | null;
  evidence: AgentEvidence[];
  blockers: string[];
  margin: AgentMarginSummary | null;
  createdAt: string;
}

/**
 * POST /api/v2/drafts/{id}/agent-review
 * 🔴 조언만 저장한다. status·판매가·등록 입력·legalAck·claimAck·trademarkAck·imageRightsAck 를 바꾸지 않는다.
 *    이미 승인된 초안도 승인 그대로다. suggestedPrice 는 제안일 뿐 price 에 쓰지 않는다.
 */
export interface AgentReviewReq {
  /** access_log 에 남을 이름(1~20자). 쿠키가 아니다 */
  reviewer: string;
  verdict: AgentVerdict;
  /** 한국어 자유 서술. 4000자까지 */
  notes: string;
  /** 제안 판매가(원). 내면 priceRationale 이 필요하다. 초안 가격은 바꾸지 않는다 */
  suggestedPrice?: number | null;
  priceRationale?: string | null;
  evidence?: { url: string; price?: number | null; note?: string | null }[];
  blockers?: string[];
  margin?: { summary: string; supplyCost?: number | null; salePrice?: number | null; marginRate?: number | null } | null;
}

export type AgentReviewRes = Res<{ id: string; status: DraftStatus; review: AgentReview; logReason: string | null }>;
/** 없는 초안 404. limit 기본 20, 최대 50. 새것 먼저 */
export type AgentReviewsRes = Res<{ id: string; reviews: AgentReview[] }>;

export type Decision = "approve" | "reject" | "reopen";

export interface DecisionReq {
  decision: Decision;
  /** 500자까지. 반려 사유는 비워도 된다("사유 없음"으로 남는다) */
  note?: string;
}

/** 등록됨(listed)은 바꾸지 않는다 409 · 없는 초안 404 */
export type DecisionRes = Res<{
  id: string;
  status: DraftStatus;
  /** 승인대기 폴더 md 반영 실패 사유(파일이 없으면 null — 만들지 않는다) */
  fileReason: string | null;
  logReason: string | null;
}>;

/** 사람이 손댄 초안(approved·listed·dropped)은 다시 만들지 않는다 409 */
export type RebuildRes = Res<{
  id: string;
  status: DraftStatus | null;
  note: string;
  missing: string[];
  failures: string[];
  logReason: string | null;
}>;

/** 안 보낸 칸은 그대로, 빈 값은 지운다. 사진은 edit.pool 안에서만 */
export interface DraftEditReq {
  summary?: string;
  highlights?: string[];
  spec?: Partial<Record<SpecKey, string>>;
  images?: string[];
  hero?: string;
  /** 쿠팡 검색어 전체(빈 배열 = 지운다) — 쿠팡 규칙(20자·20개·허용 특수문자)에 안 맞으면 400 */
  searchTags?: string[];
  /** 내용 블록 줄 — 보낸 블록만 바꾼다(빈 배열 = 그 블록을 지운다). 사람·에이전트가 고친 블록은 다시 만들기가 덮지 않는다 */
  detail?: Partial<Record<DetailBlock, string[]>>;
  /**
   * 누가 고쳤나. 없으면 human(검수 화면). agent 면 조각 from 이 agent 로 남고 access_log 이름은 editorName.
   * 헤더 X-Draft-Editor · X-Draft-Editor-Name 과 같으면 된다. 둘이 다르면 400.
   * 🔴 승인된 초안의 상세 조각을 고치면 지금까지와 같이 승인이 풀린다(agent 도 예외 없음).
   */
  editor?: "human" | "agent";
  /** editor 가 agent 일 때 필수(1~20자). 사람 편집에서는 무시하고 쿠키 이름을 쓴다 */
  editorName?: string;
  /**
   * 쿠팡 등록 입력 전체(registration.ts DraftRegistration) — 보내면 통째로 바꾼다.
   * 🔴 등록 입력만 바꾼 것은 승인을 풀지 않는다(상세페이지 조각이 아니다 — 등록 직전 미리보기 해시가 최종 확인이다).
   */
  registration?: DraftRegistration;
  /**
   * 낙관적 동시성 — 이 화면이 마지막으로 읽은·저장한 등록 입력의 updatedAt(저장값이 없었으면 null). 보내면 서버가 지금 저장값과 다를 때
   * 409 로 거절한다(자동 채우기·다른 창이 그 사이 저장했다). 안 보내면(옛 화면) 확인하지 않는다.
   */
  registrationBase?: string | null;
}

/**
 * 등록됨·접음은 고치지 않는다 409. 승인됨을 고치면 **승인이 풀려** 사람이 볼 차례(ai_reviewed)로 돌아간다(reopened=true) —
 * 승인한 내용과 나갈 내용이 달라지지 않게.
 */
export type DraftEditRes = Res<{
  id: string;
  status: DraftStatus;
  changed: string[];
  reopened: boolean;
  logReason: string | null;
  /** 지금 저장된 등록 입력의 updatedAt — 다음 저장의 registrationBase 로 보낸다(옛 응답은 없음) */
  registrationUpdatedAt?: string | null;
}>;

export interface PreviewReq extends Omit<DraftEditReq, "registration"> {
  draftId: string;
  /**
   * 등록 입력은 빈 사양을 덮지 않는 renderDraft override 규칙을 그대로 쓴다.
   * policy = 배송·반품·AS 숫자(등록 준비 값 — 등록이 지금 값으로 다시 그려 해시를 대조한다)
   */
  registration?: { title: string; spec: Partial<Record<SpecKey, string>>; supplier?: string | null; images?: string[]; saleComposition: SaleComposition; policy?: DetailPolicy };
}

export type PreviewRes = Res<{ preview: DraftPreview }>;

/**
 * POST /api/v2/drafts/{id}/content — 사진 글자(이미지 문구 검사가 옮겨 적은 것)·사양에서 내용 블록을 만든다(LLM 1회, 수십 초).
 * 근거가 원문에 없는 줄·광고 규칙에 걸리는 줄은 버리고(rejected), 근거가 없는 블록은 missing(채울 것)으로 돌려준다.
 * 사람이 고친 블록은 덮지 않는다. 승인됨이면 승인이 풀린다(상세페이지가 바뀌었다).
 */
export type DraftContentRes = Res<{
  id: string;
  status: DraftStatus;
  filled: string[];
  missing: string[];
  rejected: string[];
  reopened: boolean;
  logReason: string | null;
}>;

/** DELETE /drafts/{id}: 휴지통 이동 · POST /drafts/{id}/restore: 재승인이 필요한 상태로 복원 */
export type DraftTrashRes = Res<{ id: string; status: DraftStatus; logReason: string | null }>;

// ─────────────────────────────────────────────────────────────────────────
// #33 · #35 등록(승인된 초안만)
// ─────────────────────────────────────────────────────────────────────────

/**
 * #33 GET /api/v2/register/prepare?draftId=&category= — app/api/products/prepare/route.ts 를 **그대로** 부른 결과를 이 모양으로.
 * 외부 호출: 도매꾹 상세·이미지 · 쿠팡 카테고리 추천(category 가 없을 때) · 쿠팡 카테고리 메타. 쓰기 0.
 * 🔴 초안이 재료다 — 사양·사진·문장은 초안(#32 편집 반영)에서, 비전은 돌리지 않는다.
 */
export interface RegisterPrepare {
  /** prepare 시 create와 같은 URL 확인을 통과한 상세사진. 편집·등록 미리보기에 사용한다. */
  registrationImages?: string[];
  imageWarnings?: string[];
  draftId: string;
  no: string;
  market: "supply" | "dome";
  title: string;
  /** 이 응답의 메타가 어느 카테고리 기준인가 — 등록에 그대로 쓴다. 바꾸면 다시 불러야 한다 */
  categoryCode: string | null;
  predictedCategory: { id: string; name: string } | null;
  categoryPredictionError: string | null;
  source: {
    /** 원가(lib/margin.ts purchaseCost). 원가 미확인이면 0 + costNote */
    costPrice: number;
    costNote: string | null;
    shippingFee: number;
    shippingBearer: string;
    shippingError?: string | null;
    shippingNote?: string | null;
    shippingBasis?: RegisterShippingBasis;
    shippingByUnits?: { units: number; fee: number | null; reason: string | null }[];
    inventory: number;
    /** 원가 내역 — 위탁(도매매) 공급가 · 사입(도매꾹) 공급가·최소 주문 수량(모르면 null). costPrice 는 market 쪽 값이다 */
    priceSupply: number;
    priceDome: number;
    domeMoq: number | null;
    apiModel: string;
    imageReusable: boolean;
    heroImage: string;
    categoryPath: string[];
    /**
     * 도매꾹 공급사 원문(상세 API) — 원산지 원문·나라 이름·제조사·모델명 그대로(자리표시자 포함). 빈 칸 자동 채우기(lib/registrationAutofill.ts)가
     * 출처로 쓰고 판정(나라인가·회사인가)은 거기서 한다. 해외 초안·옛 응답은 없음.
     */
    supplierFacts?: { countryRaw: string; countryName: string; manufacturer: string; model: string } | null;
    /** 무료배송 반품 비용 — initialFee = 반품 때 고객이 내는 첫 배송비(create deliveryChargeOnReturn) · returnFee = 반품 배송비(create returnCharge). 배송비 계산 실패면 null */
    returnPolicy?: { initialFee: number; returnFee: number } | null;
  };
  /** 초안에서 온 사양(등록 화면에서 덮을 수 있다 — 덮은 칸은 등록 결과 notes 에 남는다) */
  spec: Partial<Record<SpecKey, string>>;
  meta: {
    /**
     * 필수 구매옵션 — 값 규격(lib/coupangAttributes.ts normalizeAttributeValue): NUMBER 는 숫자+단위(usableUnits 중), 고르는 칸(inputValues)은 목록 값만,
     * 글자 칸은 값 하나. basicUnit 은 쿠팡 "없음"이면 null.
     */
    mandatoryAttributes: { name: string; hint: string | null; dataType: string | null; basicUnit: string | null; usableUnits: string[]; inputValues: string[]; searchFilter?: boolean }[];
    noticeGroups: string[];
    /**
     * 단일 상품(구매옵션 하나짜리 한 아이템) 등록을 쿠팡이 허용하나(메타 isAllowSingleItem). null = 메타가 안 줌.
     * 실측(2026-10-10): 거절된 카테고리 3곳 모두 false · 등록된 1곳은 true — 거절 원인인지는 미검증이라 막지 않고 경고로 보인다.
     */
    allowSingleItem?: boolean | null;
    /** 구비서류(메타 requiredDocumentNames) — required: OPTIONAL · MANDATORY_PARALLEL_IMPORTED(병행수입 때) · MANDATORY_BATTERY_* … 서류 첨부는 아직 보내지 않는다 */
    requiredDocuments?: { templateName: string; required: string }[];
    noticeCategories?: NoticeCategory[];
    /** 인증 유형 — NOT_REQUIRED 는 빼고 싣는다(비워 두면 "인증대상 아님") */
    certifications: CertificationOption[];
  } | null;
  /** 초안 권장가 기준 마진(lib/margin.ts calcMargin) */
  margin: { margin: number; marginRate: number; grade: string; breakEvenPrice: number } | null;
  /** 초안 권장가 — 판매가 근거가 없는 초안(floor·pool)이면 0(사람이 직접 적는다 · priceRequired) */
  sellPrice: number;
  /**
   * 판매가를 사람이 직접 정해야 하는 초안 — placeholder = 초안의 임시값(최소마진가 등, 참고만) · why = 이유.
   * 🔴 등록(create)은 판매가가 이 임시값 그대로면 거절한다. 근거 있는 초안이면 null(옛 응답은 없음).
   */
  priceRequired?: { placeholder: number; why: string } | null;
  /** 추천 판매가와 근거(lib/pricing.ts) — 판매가 칸의 시작값이 추천 판매가다. 옛 초안은 없음(null) */
  pricing?: PriceRecommendationView | null;
  /**
   * 초안 판매가의 근거·판정(lib/margin.ts judgeSale — 등록 준비 시점의 도매꾹 원가로 다시 판정). 비추천·보류는 막지 않고 경고로 보인다.
   * 🔴 판정은 초안 권장가(sellPrice) 기준 — 화면이 판매가를 고치면 minMarginPrice·resaleMinimum 으로 입력가를 다시 본다(format.ts saleJudgeView).
   * resaleMinimum = 공급사 최소 재판매가(미설정이면 null). 이보다 낮은 판매가는 등록(create)이 400 으로 거절한다.
   */
  sale: { basis: SaleBasisKind; basisLabel: string; minMarginPrice: number | null; minMarginRate: number; resaleMinimum: number | null; judgement: SaleJudgement; reason: string };
  /** 서버가 본 등록 불가 사유(재고·이미지 사용권·모델명·카테고리·초안 부족 …) */
  blockers: string[];
  /**
   * 매입처 옵션(도매꾹 selectOpt — lib/domeggook.ts parseSupplyOptions). 옵션이 없는(조합 1개 이하) 상품은 null.
   * 🔴 옵션 상품은 쿠팡 한 상품에 아이템 여러 개로 올린다(쿠팡 최대 200개) — 구매자가 상품 페이지에서 고른다.
   */
  options: SupplyOptions | null;
  /** 옵션 원본을 읽지 못한 사유 — 이때 옵션 등록은 막고(서버도 막는다) 사유를 보인다. 읽었거나 옵션이 없으면 null */
  optionsError: string | null;
  /**
   * 시장 근거 패널 — 초안 근거(국내 판매처·해외 후보) + 지금 도매꾹 두 시장 상세(위탁·사입 칸 · 묶음 원가표).
   * 판매가 판정은 sale 과 같은 결정(judgeDraftSale)이다. 묶음 원가표의 [이 묶음으로 수량 설정]은 초안의 매입 시장(market) 줄에만.
   */
  marketEvidence: MarketEvidence;
  /**
   * 쿠팡 상품명 — supplier = 도매 원문 · suggested = 쿠팡 규칙으로 다듬은 제안(listingRules suggestTitle) · removed = 뺀 것 ·
   * problems = 제안에 남은 문제(listingRules titleProblems). 🔴 등록은 사람이 확인·수정한 제목(RegisterReq.title)으로 하고 서버가 다시 본다.
   */
  titleCheck: { supplier: string; suggested: string; removed: string[]; problems: string[] };
  /**
   * 법무 확인 대상(인허가 GATE · 인증 CERT · 연령 AGE) — 항목마다 사람이 확인했다고 표시해야(RegisterReq.legalAck) 등록된다.
   * certNeeded = 인증(CERT) 대상인데 인증번호 없이 올리려면 인증대상이 아닌 이유(RegisterReq.certExemptReason)를 적어야 한다.
   */
  legal: { hits: LegalHit[]; certNeeded: boolean };
  /** 대표이미지 검사(lib/heroImage.ts) — problems 는 쿠팡이 받지 않는 것(등록 거절), warnings 는 가이드 위반 소지 */
  hero: { url: string; width: number | null; height: number | null; problems: string[]; warnings: string[] };
  /** 이미지 문구 검사 결과(없으면 null — 등록 전에 돌려야 한다) */
  imageScan: ImageScan | null;
  /**
   * 상표 판독(lib/trademark.ts — 상품명·공급사 글·사진 글자·사진 로고·KIPRIS 저장분). BLOCK = 등록 거절 · GATE = 이유를 적은 확인(RegisterReq.trademarkAck) 필요 · IP = 호환 표기 경고.
   * create 가 같은 함수로 다시 판정한다. 옛 서버 응답엔 없다(undefined).
   */
  trademark?: TrademarkVerdict | null;
  /** 카테고리를 어디서 정했나 — saved = 초안에 저장된 등록 입력 · param = 화면이 고른 코드 · predicted = 이번에 쿠팡 추천을 받음 */
  categorySource?: "saved" | "param" | "predicted" | null;
  /**
   * 배송·교환·반품·AS 안내 숫자 — 미리보기 상세페이지가 이 값으로 그리고(PreviewReq.registration.policy) 등록이 지금 값으로 다시 그려 대조한다.
   * 배송비 계산 실패면 null(숫자 없는 안내).
   */
  policy?: DetailPolicy | null;
  /**
   * 쿠팡 '추가 이미지' 후보 — 초안 사진(대표 제외)마다 쿠팡 이미지 규격(정사각형 · 500~5000px · 3MB · JPG/PNG) 검사 결과.
   * ok 인 것만 추가 이미지로 보낼 수 있다(등록이 다시 본다). 공급사 상세 사진은 대개 세로로 길어 안 맞는다.
   */
  extraImageCheck?: { url: string; ok: boolean; why: string | null }[];
  /**
   * 출고·공급사 — outboundDays = 쿠팡 출고 소요일(공급사 준비기간·평균 발송일 + 위탁 발주 하루, lib/shippingLead.ts — 등록이 같은 값을 보낸다) ·
   * vacation = 공급사 휴가(block 이면 등록 거절) · supplier = 위탁 고지 수탁자(공급사 사업자명, 모르면 null) · extraFee = 제주·도서산간 추가 배송비
   */
  shipping: {
    outboundDays: number;
    basis: string;
    warning: string | null;
    vacation: { block: boolean; reason: string } | null;
    supplier: string | null;
    extraFee: { jeju: number | null; islands: number | null };
  };
  /** 매입 방식(CP-28) — 없으면(옛 응답) domestic. 해외면 market 칸은 쓰지 않는다 */
  sourcingMode?: SourcingMode;
  /** 해외 초안의 방식별 등록 값 — 국내 null(옛 응답 없음) */
  overseas?: RegisterOverseas | null;
}

/**
 * 해외 초안 등록 값(CP-28) — 등록(create)이 같은 함수(ui/src/lib/api/contract/overseas.ts)로 보낸다.
 * 🔴 쿠팡이 AGENT_BUY 본문을 받는지·출고 소요일 상한·상품코드 길이는 실호출 전(미확인) — 화면이 그 사실을 보인다.
 */
export interface RegisterOverseas {
  mode: Exclude<SourcingMode, "domestic">;
  platformLabel: string;
  itemId: string;
  url: string | null;
  /** 판매자 상품코드(묶음 없을 때) — 못 만들면 null + vendorSkuError */
  vendorSku: string | null;
  vendorSkuError: string | null;
  fields: CoupangModeFields;
  /** 구매대행 1인 1일 구매 한도(0 = 제한 없음). 못 정하면 null + buyLimitError */
  maximumBuyForPerson: number | null;
  buyLimitError: string | null;
  /** 상세페이지에 실리는 방식별 안내(구매대행 안내·관부가세·§36 고지 / 사입 수입 안내) */
  notices: string[];
  /** 개인정보 처리 위탁 고지(구매대행 — 배송대행업체). 사입 null */
  consignment: string | null;
  same: OverseasSameInput;
  costLines: OverseasCostLineView[];
  legal: OverseasLegalView;
  /** 사진 사용권은 사람이 확인해야 등록된다(RegisterReq.imageRightsAck) */
  imageRightsAckRequired: true;
  unverified: string[];
}

export interface LegalHit {
  id: string;
  level: "BLOCK" | "GATE" | "CERT" | "AGE" | "IP";
  label: string;
  action: string;
  matchedOn: string;
}

/** 이미지 문구 검사 한 건 — lib/imageClaims.ts StoredScan 과 같은 모양 */
export interface ImageScan {
  scannedAt: string;
  model: string | null;
  urls: string[];
  hero: { text: boolean; logo: boolean; watermark: boolean; words: string } | null;
  findings: { kind: "claim" | "rank" | "contact" | "shipping" | "hero"; label: string; text: string; url: string }[];
  /** 검사를 끝까지 못 한 사유 — 있으면 사람이 직접 보고 확인해야 등록된다 */
  error: string | null;
}

/** POST /api/v2/drafts/[id]/image-scan — 초안의 대표이미지·상세 사진을 읽어 문구를 검사한다(수십 초~수 분) */
export type ImageScanRes = Res<{ id: string; scan: ImageScan; logReason: string | null; /** 검사와 함께 물은 로고·KIPRIS 를 반영한 상표 판정(옛 서버 응답엔 없다) */ trademark?: TrademarkVerdict }>;

/** 매입처 옵션 조합 한 줄 — 도매꾹 selectOpt.data 한 칸 */
export interface SupplyOptionItem {
  /** 도매꾹 조합 키 — 단계별 두 자리 번호를 "_" 로 잇는다("00" · "00_01"). 발주·재고 감시가 이 키로 옵션을 찾는다 */
  key: string;
  /** 단계(sets) 순서대로 값 — ["네이비", "95(115)"] */
  values: string[];
  /** 도매꾹 조합 이름 — "네이비/95(115)". 쿠팡 아이템 이름(itemName)으로 쓴다(서로 겹치지 않는다) */
  label: string;
  /** 이 시장의 옵션 추가금(위탁 supPrice · 사입 domPrice). 옵션 원가 = 기본 공급가 + 추가금 */
  addPrice: number;
  /** 옵션 재고 */
  stock: number;
  /** 이 시장(위탁 sup · 사입 dom)에서 파는 옵션인가 */
  sellable: boolean;
  /** 못 사는 옵션 — 공급사 옵션 상태 hid 가 판매중이 아님(1 판매종료 · 2 숨김). 도매꾹이 주문을 막는다 */
  hidden: boolean;
  /** hidden 의 까닭이 판매종료(hid 1)인가 — 고를 수 없는 이유 문구를 숨김과 가른다. 옛 서버 응답엔 없다(없으면 숨김) */
  ended?: boolean;
}

export interface SupplyOptions {
  /** 옵션 단계 — [{ name: "컬러", values: [...] }, { name: "사이즈", values: [...] }] */
  sets: { name: string; values: string[] }[];
  items: SupplyOptionItem[];
}

export type RegisterPrepareRes = Res<{ prepare: RegisterPrepare }>;

// ─────────────────────────────────────────────────────────────────────────
// 빈 칸 자동 채우기(대표님 2026-10-11) — lib/registrationAutofill.ts
// ─────────────────────────────────────────────────────────────────────────

/** 등록 게이트 요약 — 화면 게이트(registerGate)를 저장값으로 돌린 결과. human = 사람만 할 수 있는 확인(법무·인증 사유·이미지 문구·판매가) */
export interface AutofillGate {
  registerable: boolean;
  humanOnly: boolean;
  blockers: { id: string; label: string; why: string; human: boolean }[];
}

/** 초안 한 건의 자동 채우기 결과 */
export interface AutofillDraftResult {
  id: string;
  title: string;
  /** false 면 reason 에 사유(등록 재료를 못 모음 · 등록 중 · 휴지통 …) — 그 초안은 손대지 않았다 */
  ok: boolean;
  reason: string | null;
  /** 저장값이 바뀌었나 */
  changed: boolean;
  filled: { field: string; label: string; value: string; source: string }[];
  left: { field: string; label: string; reason: string; retry?: boolean }[];
  /** 채우지 않은 기존 값 중 사람이 봐야 할 것(대륙 원산지 · 회사 이름이 아닌 제조자) */
  warnings: string[];
  gate: AutofillGate | null;
  /** 이미지 문구 검사 — 일괄에서 scan=1 일 때만. ran false 면 reason 에 건너뛴 이유 */
  scan: { ran: boolean; reason: string | null; findings: number | null } | null;
  /** 공급사 상세 글·사진 읽기(lib/supplierRead.ts) — '공급사 미제공'의 근거. total 장 중 covered 장을 끝까지 읽었다. 기록이 없으면 null */
  supplierRead: { ran: boolean; total: number; covered: number; reason: string | null } | null;
  logReason: string | null;
}

/** POST /api/v2/drafts/{id}/autofill */
export type DraftAutofillRes = Res<{ result: AutofillDraftResult }>;

/** POST /api/v2/drafts/autofill?status=approved&scan=1 — 승인된 초안을 차례로(한 번에 하나씩) */
export type DraftsAutofillRes = Res<{
  status: DraftStatus;
  results: AutofillDraftResult[];
  /** 한 번에 다루는 상한(50건)을 넘어 이번에 못 한 초안 수 */
  truncated?: number;
  /** 요청이 끊겨 중간에 멈췄나 */
  stopped?: boolean;
  summary: {
    total: number;
    /** 등록 게이트를 다 통과 */
    registerable: number;
    /** 사람 확인(법무·인증 사유·이미지 문구·판매가)만 남음 */
    humanOnly: number;
    /** 이번에 저장값이 바뀐 초안 */
    changed: number;
    /** 다시 시도 필요(자료 못 읽음) — 공급사 상세·이미지 문구 검사를 못 읽어 비운 칸이 있는 초안 */
    retry: number;
    /** '공급사 미제공'으로 채운 칸이 있는 초안(공급사 상세·사진을 다 읽었는데 없었다) */
    notProvided: number;
    /** 남은 막힘 — 게이트 항목별 초안 수(많은 순) */
    blockers: { label: string; human: boolean; count: number }[];
    /** 못 채운 칸 — 칸 이름별 초안 수(많은 순) */
    left: { label: string; count: number }[];
  };
}>;

/**
 * POST /api/v2/register/margin — 등록 화면이 판매가·수량을 바꿀 때 원가·최소마진가·마진을 다시 낸다(계산만, 외부 호출·쓰기 0).
 * 판매 한 건 원가 = 단가(unitCost) × 수량(qty) + 셀러 부담 배송비(선불이면 한 건에 한 번). 식은 lib/margin.ts 하나(minMarginPrice·calcMargin).
 */
export interface RegisterMarginReq {
  qty: number;
  shippingFee: number;
  shippingBearer: string;
  shippingBasis?: RegisterShippingBasis;
  minMarginRate: number;
  /** 계산할 줄 — 옵션 없는 상품은 1줄, 옵션 상품은 옵션마다(단가 = 기본 공급가 + 옵션 추가금). 최대 200줄 */
  lines: { unitCost: number; sellPrice: number }[];
  /** 등록할 쿠팡 카테고리 경로(최상위부터) — 오면 그 카테고리 수수료(상품 단위)로 계산 */
  categoryPath?: string[];
  /** 카테고리 경로가 없을 때 쓸 판매수수료율(0~1, 초안 evidence.pricing.fee.rate). 둘 다 없으면 상한 10.9% */
  categoryFeeRate?: number;
}
export interface RegisterMarginLine {
  /** 단가 × 수량(배송비 제외) */
  goodsCost: number;
  /** 고객 무료배송: 판매자가 부담하는 입고 배분비·고객 출고비 */
  shippingBorne: number;
  /** 최소마진율을 맞추는 판매가. 수수료+최소마진이 100% 이상이면 null */
  minMarginPrice: number | null;
  margin: number;
  marginRate: number;
  breakEvenPrice: number;
}
/** lines 는 요청 lines 와 같은 순서 */
/** fee = 이 계산에 쓴 판매수수료(옛 서버 응답엔 없다) */
export type RegisterMarginRes = Res<{ lines: RegisterMarginLine[]; fee?: { rate: number; label: string } }>;

/** #35 POST /api/v2/register — 초안 경로만(수동 등록은 옛 화면) */
export interface RegisterReq {
  draftId: string;
  /** 확인한 미리보기와 최종 전송 HTML이 다르면 등록하지 않는다. */
  previewDigest: string;
  notices: NoticeInput[];
  categoryCode: number;
  sellPrice: number;
  spec: Partial<Record<SpecKey, string>>;
  attributes: { attributeTypeName: string; attributeValueName: string }[];
  /**
   * 옵션 등록 — 없으면 아이템 1개(옛 방식). 있으면 고른 옵션마다 쿠팡 아이템 1개.
   * items: 고른 조합 키·고를 때 본 조합 이름(label — 서버가 지금 옵션과 대조, 공급사가 옵션을 바꿔 키가 다른 옵션을 가리키면 거절)·판매가 · setAttributes: 옵션 단계(sets) 순서대로 쿠팡 구매옵션 이름(예: ["색상", "사이즈"]).
   * 🔴 서버(create)가 도매꾹 상세를 다시 읽어 키·재고·판매 가능 여부를 확인한다 — 화면 값은 고른 것과 가격만 믿는다.
   *    setAttributes 가 가리키는 구매옵션은 공통 attributes 에서 빼고 아이템마다 옵션 값으로 싣는다.
   */
  options?: { items: { key: string; label: string; sellPrice: number; units?: number }[]; setAttributes: string[] };
  /**
   * 묶음 판매(옵션 없는 상품) — 개수별 판매가(listingRules bundlePrice). 옵션 상품의 묶음은 options.items[].units(같은 key 를 개수별로 여러 번).
   * 하나라도 있으면 구매옵션 수량은 아이템마다 실린다(공통 attributes 의 수량은 보내지 않는다).
   */
  bundles?: { units: number; sellPrice: number }[];
  /** 인증 유형. "NOT_REQUIRED" = 인증대상 아님 */
  certificationType: string;
  noticeGroup: string;
  /** 🔴 true = 승인요청까지(실제 판매 노출) · false = 임시저장 */
  requestApproval: boolean;
  /** 쿠팡 상품명 — 사람이 확인·수정한 것. 서버가 쿠팡 규칙(listingRules titleProblems)으로 다시 보고 남은 문제가 있으면 거절한다 */
  title: string;
  /** 사람이 확인했다고 표시한 법무 확인 항목 id(RegisterPrepare.legal.hits 중 GATE·CERT·AGE) */
  legalAck: string[];
  /** 인증(CERT) 대상으로 걸렸는데 인증번호 없이 올릴 때 — 인증대상이 아닌 이유(10자 이상). 아니면 빈 문자열 */
  certExemptReason: string;
  /** 이미지 문구 검사에서 찾은 것·검사 못 한 부분을 사람이 확인했다 */
  claimAck: boolean;
  /** 해외 초안 — 사진 사용권을 사람이 확인했다(직접 촬영 · 판매처 허락). 해외면 없으면 등록 거절 */
  imageRightsAck?: boolean;
  /** 상표 확인(RegisterPrepare.trademark 의 GATE 항목) — 항목 id 와 사람이 적은 이유(TRADEMARK_ACK_MIN 자 이상). 빠지면 등록 거절 */
  trademarkAck?: TrademarkAck[];
  /** 쿠팡 상품군 이름(generalProductName) — 비우면 보내지 않는다 */
  generalProductName?: string;
  /** 쿠팡 추가 이미지(DETAIL) — 초안 사진 안에서 최대 9장. 서버가 쿠팡 규격으로 다시 보고 안 맞는 것은 빼고 notes 에 남긴다 */
  extraImages?: string[];
  /** 미리보기에 쓴 배송·반품·AS 숫자(prepare 값) — 지금 값과 다르면 등록이 멈추고 무엇이 바뀌었는지 알린다 */
  policy?: DetailPolicy;
}

/**
 * app/api/products/create/route.ts 를 **그대로** 부른다 — 승인 안 된 초안 거부(fail-closed)·법무·필수옵션·품절·이미지 사용권 게이트 전부 그 라우트 것.
 * 쿠팡·게이트가 거절한 것은 실패가 아니라 결과다 → ok:true + created:false(사유 원문 · 막힌 칸 · 보낸 본문).
 * 등록되면 초안을 등록됨(listed)으로 바꾸고(product_draft · 폴더 md) access_log "register" 1줄.
 * 같은 초안의 등록이 진행 중이면 409(두 번 누름 방지).
 */
export type RegisterRes = Res<
  | {
      created: true;
      sellerProductId: string | null;
      /** 쿠팡에 올린 아이템(옵션) 수 — 옵션 없는 상품은 1 */
      itemCount: number;
      requested: boolean;
      note: string;
      notes: string[];
      listingWarning: string | null;
      costWarning: string | null;
      draftStatus: DraftStatus;
      logReason: string | null;
    }
  | {
      created: false;
      reason: string;
      /** 막힌 입력 칸(modelNo·madeIn·kcCert·certificationType·attributes·inventory·images·draftStatus …) */
      field: string | null;
      missing: string[];
      /** 쿠팡에 보낸 본문(쿠팡이 거절했을 때만) */
      payload: unknown | null;
      httpStatus: number;
      /** 상표 거절(field trademark·trademarkAck)이면 걸린 항목 — 화면이 다시 불러오지 않고 확인 이유 칸을 띄운다. 옛 서버 응답엔 없다 */
      trademarkHits?: TrademarkHit[];
    }
>;

// ─────────────────────────────────────────────────────────────────────────
// #28b POST /api/v2/drafts/from-sku — 러너와 같은 머리·꼬리(lib/sourcingRun.ts draftOne). 수 분 걸린다 — 끝난 뒤 응답.
// 🔴 같은 상품의 살아 있는 초안이 있으면 새로 만들지 않고 그 id(existing=true). 공급사 최소 재판매가 위반이면 만들지 않는다.
// ─────────────────────────────────────────────────────────────────────────

export interface DraftFromSkuReq {
  origin: "supply" | "dome";
  no: string;
  /** 발견 키워드 — 초안이 시장 표본을 다시 찾는 앵커 */
  keyword: string;
}

export type DraftFromSkuRes = Res<{
  draftId: string;
  existing: boolean;
  note: string;
  missing: string[];
  failures: string[];
}>;
