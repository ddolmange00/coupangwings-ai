/**
 * S9 내 상품 · S10 상품 상세 — Node 어댑터(`app/api/v2/products/**` · `app/api/v2/costs/**`).
 *   #37 GET   /api/v2/products                                  상품 표(노출제한·공급사 경보·손익분기·원가·등록 경로)
 *   #38 GET   /api/v2/products/{sellerProductId}                옵션 · 원가 · 등록 이력 · 경보 · 쓰기 기록
 *   #39 PATCH /api/v2/products/{sellerProductId}/items/{vendorItemId}   가격 · 재고 · 판매중지 · 재개 — 🔴 쿠팡 쓰기
 *   #40 PUT   /api/v2/costs/{key}                               원가 장부(costs.json) — key = 쿠팡 상품ID(등록 때 쓰는 키와 같다)
 *   #41 POST  /api/v2/products/watch-check                      공급사 재고·가격 지금 확인(도매꾹 조회 · 경보 쓰기)
 *   #41a GET   /api/v2/products/checks                           등록 상태·가격 점검 — 저장된 마지막 점검(쿠팡 호출 0)
 *   #41b POST  /api/v2/products/checks                           등록 상태·가격 점검 실행 — 이 앱 등록 상품을 쿠팡 조회(캐시·순차)해 마지막 상태를 저장
 *   #41c GET   /api/v2/products/{sellerProductId}/check          한 상품 등록 상태(이력·반려 사유)·가격 점검 — 쿠팡 조회는 캐시 경유, 저장하지 않는다
 *   #41d POST  /api/v2/products/{sellerProductId}/approval       승인요청 — 🔴 쿠팡 쓰기(임시저장 상태·이 앱 등록 상품만)
 *
 * 🔴 쿠팡 조회는 캐시(scope products) 경유. 쿠팡 쓰기(#39)는 옛 app/api/products/item 라우트를 그대로 불러
 *    approvals.log(누가·무엇을·전후)에 남긴다. 등록자·원천은 approvals.log "product-create" 기록 + listings.json 에서 찾는다.
 * 🔴 모르는 값은 null + 사유. 목록 응답에는 판매가가 없다(실측) — 손익분기는 "판정 불가"로 정직하게.
 */
import type { Res } from "./common";
import type { SourcingMode } from "./operations";

export interface ProductViolation {
  code: string;
  label: string;
  /** 노출제한 · 노출낮음 */
  severity: string;
}

export type FloorStatus = "ok" | "below" | "unknown";

export interface Registration {
  /** app = 이 앱으로 등록(approvals.log 기록 있음) · external = 기록 없음(외부 등록 또는 장부 이전) */
  via: "app" | "external";
  by: string | null;
  at: string | null;
  draftId: string | null;
}

export interface ProductRow {
  sellerProductId: string;
  name: string;
  status: string | null;
  brand: string | null;
  createdAt: string | null;
  violations: ProductViolation[];
  /** 미해소 공급사 경보 수와 가장 최근 것 한 줄 */
  alerts: number;
  alertLabel: string | null;
  floor: { status: FloorStatus; floor: number | null; reason: string };
  costSet: boolean;
  registration: Registration;
  /**
   * 매입 방식 — 등록 장부(listings.json)에 이 상품이 있으면 modeOfListing(장부에 방식이 없으면 옛 도매 등록분 = domestic).
   * 장부에 없으면(외부 등록·장부 이전) null = "방식 모름". 🔴 모르는 상품을 국내 위탁으로 간주하지 않는다.
   * 쿠팡 목록 응답에는 판매자 상품코드가 없어 modeOfVendorSku 로는 정할 수 없다.
   */
  mode: SourcingMode | null;
  /** 등록 상태 칩 — 목록의 쿠팡 상태어(statusName)와 노출제한 위반으로 정한다(lib/listingCheck.ts listingChip) */
  chip: ListingChip;
  /** 저장된 마지막 점검(#41b) — 이 앱 등록 상품이고 한 번이라도 점검했을 때만. 반려 사유·가격 제안 한 줄 */
  check: ProductRowCheck | null;
}

/** 목록 한 줄에 싣는 점검 요약 — 상세는 #41c */
export interface ProductRowCheck {
  /** 가격 조정 제안이 있다(올림·내림 — "유지"·"모름"은 false) */
  needsPrice: boolean;
  priceAction: PriceAction;
  /** 화면 한 줄 — 예: "최소마진 미달 · 8,900원 → 9,500원" */
  priceHeadline: string | null;
  /** 반려 사유(쿠팡 상태 이력의 반려 줄 설명). 반려가 아니면 null, 반려인데 사유 칸이 비면 "사유 모름 …" */
  rejectReason: string | null;
  /** 마지막으로 쿠팡 상태를 읽은 시각 */
  checkedAt: string | null;
  /** 옵션 판매 상태 한 줄(판매중·판매중지·품절) — 모르면 null */
  sale: { label: string; tone: "ok" | "neg" | "pend" | "neutral" } | null;
  /** 같은 상품 페이지에서 위너보다 비싸 노출이 안 되는 상태면 그 한 줄 */
  catalogWarning: string | null;
}

/**
 * 등록 상태 칩 — 쿠팡 상태어(statusName: 심사중·임시저장·승인대기중·승인완료·부분승인완료·승인반려·상품삭제, 2026-10-11 명세 확인)를 5+2 칸으로.
 *   draft 임시저장(승인요청 전) · pending 승인 대기(심사중·승인대기중·승인요청) · approved 승인완료(부분승인완료 포함)
 *   rejected 반려 · limited 노출제한(승인완료인데 노출제한 위반이 붙음) · deleted 삭제됨 · unknown 상태 모름
 */
export type ListingChip = "draft" | "pending" | "approved" | "rejected" | "limited" | "deleted" | "unknown";

export type ProductFilter = "all" | "blocked" | "alert" | "belowFloor" | "priceCheck" | "rejected";

/** 내 상품 방식 탭 — 전체 · 세 방식 · 방식 모름(장부에 없는 상품) */
export type ProductModeTab = "all" | SourcingMode | "unknown";

export type ProductsRes = Res<{
  rows: ProductRow[];
  /** 필터 칩 건수 — 고른 방식 탭 안에서(검색어와 무관) */
  counts: Record<ProductFilter, number>;
  /** 방식 탭 건수 — 모든 상품 기준(필터·검색어와 무관) */
  modeCounts: Record<ProductModeTab, number>;
  /** 목록 조회 상한(50)에 닿았다 — 표·건수가 부분 표본 */
  truncated: boolean;
  /** 쿠팡 업체코드 미설정 사유(있으면 rows 는 빈 배열) */
  vendorMissing: string | null;
  /** 노출제한 조회 실패(유형별) — 표의 노출제한 열이 부분이다 */
  violationErrors: string[];
  alertsReason: string | null;
  /** 장부 손상(listings.json · costs.json · approvals.log 깨진 줄) */
  fileIssues: string[];
  coupangFetchedAt: string | null;
  /**
   * 화면이 열릴 때 자동으로 상태·가격 점검(#41b)을 돌릴까 — 최근 등록 50개 안에 점검 전이 있거나 마지막 점검이 6시간 넘었을 때만
   * (lib/listingCheckStore.ts checksDue). 그 밖의 오래된 등록 상품은 점검 때마다 돌려가며 읽는다.
   */
  checksDue: boolean;
  /** 최근 등록 50개의 가장 오래된 마지막 점검 시도(점검 전이 있으면 null) */
  lastCheckAt: string | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #38
// ─────────────────────────────────────────────────────────────────────────

export interface ProductItem {
  /** 임시저장이면 null — 수정 불가(사유를 화면에 쓴다) */
  vendorItemId: string | null;
  itemName: string;
  modelNo: string | null;
  salePrice: number | null;
  quantity: number | null;
}

export interface RegistrationDetail {
  at: string;
  by: string | null;
  market: string | null;
  domeNo: string;
  /** 도매꾹/도매매 원문 주소 */
  sourceUrl: string;
  title: string | null;
  sellPrice: number | null;
  costPrice: number | null;
  shippingFee: number | null;
  categoryCode: number | string | null;
  draftId: string | null;
  requestApproval: boolean | null;
  /** 이 앱에서 쿠팡 삭제를 한 시각(장부 deletedAt) — 없으면 null */
  deletedAt: string | null;
}

export interface AlertRow {
  at: string;
  kind: string;
  /** 화면 말 — 품절 · 가격 인상 · 상품 사라짐 … */
  label: string;
  detail: string | null;
  resolved: boolean;
}

export interface WriteRow {
  at: string;
  /** 화면 말 — 판매가 변경 · 재고 변경 · 판매중지 · 판매재개 · 상품 등록 */
  action: string;
  by: string | null;
  target: string | null;
  result: "attempt" | "ok" | "fail";
  reason: string | null;
  detail: string | null;
}

export type ProductRes = Res<{
  sellerProductId: string;
  name: string | null;
  status: string | null;
  /** 옵션 조회 실패 사유(있으면 items 는 빈 배열) */
  itemsReason: string | null;
  items: ProductItem[];
  cost: { cost: number; shipping: number; updatedAt: string } | null;
  registration: RegistrationDetail | null;
  /** 등록 기록이 없는 이유(외부 등록·장부 이전 · 장부 손상) */
  registrationReason: string | null;
  alerts: AlertRow[];
  writes: WriteRow[];
  fileIssues: string[];
  /**
   * 이 상품 옵션의 진행 중 주문(배송완료 전) 줄 수 — 운영 원장(ops_order_line, 최근 적재분). 모르면 null.
   * 삭제 확인 문장에 경고로 싣는다(막지 않는다 — 이미 받은 주문은 삭제와 무관하게 발송해야 한다).
   */
  openOrders: number | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #42 상품 삭제(쿠팡) — 수정은 옵션 가격·재고·판매중지(#39)와 삭제 → 초안 고치기 → 재등록
// ─────────────────────────────────────────────────────────────────────────

export interface ProductDeleteReq {
  /** 사람이 다시 적은 쿠팡 상품ID — 경로의 상품ID 와 같아야 한다(잘못 누른 삭제를 막는다) */
  confirm: string;
}

export interface ProductDeleteStep {
  /** stop = 옵션 판매중지 · delete = 상품 삭제 · ledger = 이 앱 장부 표시 */
  kind: "stop" | "delete" | "ledger";
  target: string;
  ok: boolean;
  text: string;
}

export type ProductDeleteRes = Res<{
  sellerProductId: string;
  /** 쿠팡에서 실제로 삭제됐나 — false 면 reason(판매중지까지만 됐는지 등) */
  deleted: boolean;
  /** 판매중지한 옵션 수(이미 중지였던 것 포함) */
  stopped: number;
  steps: ProductDeleteStep[];
  reason: string | null;
  /** 초안을 다시 등록할 수 있게 돌렸으면 그 초안 id */
  draftReopened: string | null;
  warnings: string[];
}>;

// ─────────────────────────────────────────────────────────────────────────
// #39 · #40 · #41
// ─────────────────────────────────────────────────────────────────────────

export type ItemAction = "price" | "quantity" | "stop" | "resume";

export interface ItemChangeReq {
  action: ItemAction;
  /** 10원 단위 양수 */
  price?: number;
  quantity?: number;
  /** 50% 넘는 가격 변경은 쿠팡이 막는다 — 사람이 체크해야 true */
  force?: boolean;
  /**
   * 원가 장부에 원가가 없어 서버가 마진을 확인할 수 없을 때, 사람이 "원가 모름 — 그래도 바꿉니다"를 확인했다(2026-10-11).
   * 서버 관문: 원가를 알면 최소마진가 아래 판매가는 409 로 거절, 원가를 모르면 이 값이 true 일 때만 통과(lib/listingCheckStore.ts priceGuard).
   */
  costUnknownAck?: boolean;
}

/** #39 가 원가 모름으로 거절했을 때 사유의 머리(409) — 화면은 이 머리를 보고 확인 칸을 띄운 뒤 costUnknownAck 로 다시 보낸다 */
export const COST_UNKNOWN_PREFIX = "원가 모름";

/** 쿠팡이 거절하면 Fail(쿠팡 사유 원문). done = 한 일 한 줄 */
export type ItemChangeRes = Res<{ done: string }>;

export interface CostReq {
  cost: number;
  shipping: number;
  name?: string;
}

export type CostRes = Res<{ key: string; cost: number; shipping: number; updatedAt: string }>;

/** 이미 확인 중이면 started=false */
export type WatchCheckRes = Res<{ started: boolean; checked: number | null; alerts: number | null; resolved: number | null; note: string }>;

// ─────────────────────────────────────────────────────────────────────────
// #41a ~ #41d 등록 상태 추적 · 가격 점검 · 승인요청
// ─────────────────────────────────────────────────────────────────────────

/** 쿠팡 상태변경이력 한 줄(GET …/seller-products/{id}/histories — 실응답 필드 statusName · comment · createdBy · createdAt) */
export interface StatusEvent {
  status: string;
  /** 쿠팡이 단 설명(반려 줄이면 반려 사유). 비었으면 null */
  comment: string | null;
  by: string | null;
  /** ISO(+09:00). 쿠팡 응답은 시간대 없는 한국 시각이다(2026-10-11 실측: 등록 19:13Z = 이력 04:13) */
  at: string | null;
}

/** 같은 상품 시세 한 건 — 저장된 근거만(초안 근거 evidence_json.matched · 상품 대조 product_match verdict=matched) */
export interface MarketRef {
  /** draft 초안 근거 · match 상품 대조 · catalog 우리 상품이 붙은 쿠팡 같은 상품 페이지의 위너(예전에 읽어 저장한 값 — 2026-10-20 부터 안 읽음) */
  source: "draft" | "match" | "catalog";
  title: string;
  price: number;
  /** 배송비(원). 0 = 무료 · null = 모름 */
  shippingFee: number | null;
  /** 고객이 내는 값 = 가격 + 배송비(모르면 가격만) */
  total: number;
  /** 리뷰 수 = 판매 흔적. null = 모름 */
  reviewCount: number | null;
  /**
   * 그 값을 시장에서 잰 날 — 상품 대조는 matched_date, 초안 근거는 그 값이 실린 market_item 스냅샷 날짜(초안 만든 날이 아니다).
   * 못 찾으면 null = 모름(가격 판정에 쓰지 않는다)
   */
  at: string | null;
  url: string | null;
  /** 가격 판정에 쓸 수 있나(30일 안 — 2026-10-18부터 리뷰 수·배송비 미확인은 막지 않는다) — false 면 참고로만 */
  usable: boolean;
  /** usable 이 false 인 이유(쓸 수 있으면 null) */
  why: string | null;
  /**
   * 그 시장 상품 제목의 묶음 개수(lib/productMatch.ts packSpec — 표기 없으면 1, 여러 뜻으로 읽히면 null = 모름).
   * 🔴 market_price·초안 근거 price 는 **개당 값이 아니라 그 시장 상품 하나(그 묶음)의 판매가**다 — 짝 판정(quantityVerdict)이
   *    매입 상품 제목과 같은 수량일 때만 matched 로 둔다. 그래서 묶음 옵션(units > 1)·추가금 옵션과는 바로 비교하지 않는다.
   */
  packCount: number | null;
  /** 우리 상품 제목과 묶음 개수가 달라 개당으로 환산했으면 원래 값(total 은 환산 뒤 값) */
  perUnit: { fromTotal: number; fromCount: number; toCount: number } | null;
}

/** raise = 최소마진까지 올림 · match = 같은 상품 값으로 내림 · up = 같은 상품보다 너무 싸서 올림 · keep = 유지 · unknown = 모름(원가·판매가 없음) */
export type PriceAction = "raise" | "match" | "up" | "keep" | "unknown";

/** 옵션(쿠팡 아이템) 하나의 가격 점검 */
export interface PriceSuggestion {
  /** 임시저장이면 null — 가격을 바꿀 수 없다 */
  vendorItemId: string | null;
  itemName: string;
  salePrice: number | null;
  /** 판매 한 건 원가(구매옵션 수량 포함). 모르면 null */
  cost: number | null;
  /** 원가를 어디서 왔나(원가 장부 · 옵션별 등록 원가) */
  costNote: string;
  shipping: number | null;
  margin: number | null;
  marginRate: number | null;
  /** 최소마진을 맞추는 판매가(10원 올림). 원가를 모르면 null */
  minPrice: number | null;
  action: PriceAction;
  /** 제안 판매가(10원 단위). 유지·모름이면 null */
  suggested: number | null;
  marginAfter: number | null;
  marginRateAfter: number | null;
  /** 사람이 읽는 판단 근거(숫자·날짜 포함) */
  reasons: string[];
  /** 한 번 눌러 바꿀 수 없는 이유(임시저장 · 50% 넘는 변경). 바꿀 수 있으면 null */
  applyBlock: string | null;
  /** 쿠팡 옵션 판매 상태(옵션 재고 조회) — true 판매중 · false 판매중지 · null 모름(못 읽음·옛 기록) */
  onSale?: boolean | null;
  /** 쿠팡에 걸린 재고 수량. 모르면 null */
  stock?: number | null;
  /** 쿠팡 자동생성 옵션(우리가 등록하지 않은 묶음)이면 설명 — 최소마진가 아래면 자동으로 올리고, 못 올리면 판매중지한다 */
  coupangMade?: string | null;
}

/** 옵션 판매 상태 요약 — 옵션 재고 조회(inventories) 기준 */
export interface ListingSale {
  total: number;
  onSale: number;
  stopped: number;
  /** 판매중인데 재고 0 */
  soldOut: number;
  unknown: number;
  /** 화면 한 줄 — "판매중" · "판매중지" · "판매중 3/5" · "품절 2" · "판매 상태 모름" */
  label: string;
  tone: "ok" | "neg" | "pend" | "neutral";
}

/**
 * 같은 상품 페이지(쿠팡 노출상품) — 쿠팡은 같은 상품을 한 페이지로 묶고 아이템위너 한 명의 가격만 보인다.
 * 우리 상품이 다른 판매자 페이지에 붙었는데 위너 가격보다 비싸면 고객에게 우리 상품이 보이지 않는다.
 */
export interface ListingCatalog {
  productId: string | null;
  url: string | null;
  /** 이 페이지의 다른 판매자 수(우리 제외 아님 — 쿠팡 "다른 판매자 보기(N)"). 못 읽었으면 null */
  otherSellers: number | null;
  winnerPrice: number | null;
  winnerSeller: string | null;
  /** 우리 판매중 옵션 중 가장 낮은 판매가 */
  ourPrice: number | null;
  /** 위너보다 비싸 노출이 안 되는 상태로 보인다 */
  losing: boolean;
  note: string | null;
  /** 마지막으로 읽은 시각 */
  at: string | null;
}

export interface ListingPrice {
  /** 최소마진율(위탁 10% · 사입·해외 15% — lib/sourcingPolicy.ts) */
  minMarginRate: number;
  /** 최소마진 기준 이름(국내 위탁 · 도매꾹 사입 · 해외) */
  minLabel: string;
  fee: { rate: number; label: string };
  /** 원가 장부 마지막 저장 시각 */
  costAt: string | null;
  /** 판정에 쓴(또는 참고한) 같은 상품 시세 */
  market: MarketRef | null;
  /** 비슷한 상품 시세(초안 근거 밴드) — 참고만, 판정에 쓰지 않는다 */
  band: { median: number; n: number; at: string | null } | null;
  items: PriceSuggestion[];
  /** 가장 급한 제안(raise > match > up > keep > unknown) */
  action: PriceAction;
  needs: boolean;
  headline: string | null;
  /** 판단에 영향을 준 경보(공급사 매입가 인상 등) */
  warnings: string[];
}

export interface ListingCheck {
  sellerProductId: string;
  name: string;
  draftId: string | null;
  mode: SourcingMode;
  statusName: string | null;
  chip: ListingChip;
  /** 지금 상태가 된 시각(상태 이력의 가장 최근 줄) */
  statusAt: string | null;
  /** 반려면 사유 — 쿠팡 응답에 사유 칸이 없어 이력의 반려 줄 설명을 그대로 싣는다 */
  reject: { reason: string | null; at: string | null } | null;
  history: StatusEvent[];
  approval: {
    /** 지금 승인요청을 보낼 수 있나(임시저장 · 이 앱 등록) */
    canRequest: boolean;
    why: string | null;
    requestedAt: string | null;
    requestedBy: string | null;
  };
  /** 쿠팡 상태를 마지막으로 읽은 시각. 한 번도 안 읽었으면 null */
  checkedAt: string | null;
  /** 마지막 조회 실패 사유(그 전 상태는 그대로 둔다) */
  checkError: string | null;
  price: ListingPrice;
  /** 옵션 판매 상태 요약. 점검 전이면 null */
  sale: ListingSale | null;
  /** 같은 상품 페이지 — 노출상품ID 를 모르면 null */
  catalog: ListingCatalog | null;
}

/** #41a·#41b — rows 는 이 앱 등록 상품(listings.json)만 */
export type ChecksRes = Res<{
  rows: ListingCheck[];
  /** #41b 이 이번에 쿠팡을 읽었나(#41a 는 false) */
  refreshed: boolean;
  /** 상품별 조회 실패 — 그 상품은 저장된 마지막 상태로 보인다 */
  errors: string[];
  /** 점검 상한에 닿아 못 본 상품이 있으면 그 사유 */
  truncated: string | null;
  /** 가장 오래된 마지막 점검 시각(모든 상품이 이 시각 이후로 점검됨). 한 번도 점검 안 한 상품이 있으면 null */
  oldestCheckedAt: string | null;
  issues: string[];
}>;

/** #41c — check null = 이 앱이 등록한 상품이 아니다(reason) */
export type CheckRes = Res<{ check: ListingCheck | null; reason: string | null; live: boolean }>;

/** #41d — 쿠팡이 거절하면 Fail(쿠팡 사유 원문) */
export type ApprovalRes = Res<{ done: string }>;
