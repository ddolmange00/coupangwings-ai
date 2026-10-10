/**
 * S9 내 상품 · S10 상품 상세 — Node 어댑터(`app/api/v2/products/**` · `app/api/v2/costs/**`).
 *   #37 GET   /api/v2/products                                  상품 표(노출제한·공급사 경보·손익분기·원가·등록 경로)
 *   #38 GET   /api/v2/products/{sellerProductId}                옵션 · 원가 · 등록 이력 · 경보 · 쓰기 기록
 *   #39 PATCH /api/v2/products/{sellerProductId}/items/{vendorItemId}   가격 · 재고 · 판매중지 · 재개 — 🔴 쿠팡 쓰기
 *   #40 PUT   /api/v2/costs/{key}                               원가 장부(costs.json) — key = 쿠팡 상품ID(등록 때 쓰는 키와 같다)
 *   #41 POST  /api/v2/products/watch-check                      공급사 재고·가격 지금 확인(도매꾹 조회 · 경보 쓰기)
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
}

export type ProductFilter = "all" | "blocked" | "alert" | "belowFloor";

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
}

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
