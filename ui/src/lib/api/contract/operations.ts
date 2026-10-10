import type { Res } from "./common.ts";
import type { OverseasTask } from "./orders.ts";

/**
 * 매입 방식별 운영(대표님 2026-10-10 "이 방식들로 자유롭게 운영 가능하게") — 해외 구매대행 진행 상태 · 사입 재고 · 홈 요약.
 * 매입 방식 이름은 lib/productDraft.ts SourcingMode 와 같다.
 */
export type SourcingMode = "domestic" | "overseas_proxy" | "overseas_stock";

export const MODE_LABEL: Readonly<Record<SourcingMode, string>> = {
  domestic: "국내 위탁",
  overseas_proxy: "해외 구매대행",
  overseas_stock: "해외 사입",
};

// ── 해외 구매대행: 주문 1건(쿠팡 주문 아이템)마다 해외에서 사서 배대지로 보내는 할 일의 진행 ──────────────

/** todo 구매 전 · bought 해외 판매처에서 구매함 · warehouse 배대지 도착 · shipped 국내로 발송(송장 있음) · canceled 취소 */
export type ProxyStage = "todo" | "bought" | "warehouse" | "shipped" | "canceled";

export const PROXY_STAGE_LABEL: Readonly<Record<ProxyStage, string>> = {
  todo: "구매 전",
  bought: "구매함",
  warehouse: "배대지 도착",
  shipped: "발송",
  canceled: "취소",
};

export interface ProxyTaskRow {
  /** 쿠팡 주문 아이템 키(shipmentBoxId:vendorItemId) — 진행 기록의 키 */
  key: string;
  shipmentBoxId: number;
  vendorItemId: number;
  orderId: string;
  orderedAt: string;
  productName: string;
  /** 해외 판매처 · 상품 주소(주문 화면 OverseasTask 와 같은 값) */
  platform: string;
  itemId: string;
  url: string | null;
  /** 주소를 못 만든 사유(OverseasTask.urlNote) */
  urlNote: string | null;
  optionLabel: string | null;
  /** 해외에서 살 개수(주문 수량 × 묶음) · 그 계산 설명 */
  qty: number;
  qtyNote: string;
  /** 배대지 신청서에 넣을 통관 정보(OverseasTask.customs — 발주서 원문). 🔴 장부·로그에 남기지 않는다(응답에만) */
  customs: OverseasTask["customs"];
  stage: ProxyStage;
  /** 해외 판매처 주문번호 · 배대지 송장 · 실제 결제액(원) — 사람이 적는다 */
  overseasOrderNo: string | null;
  forwarderTracking: string | null;
  paidKrw: number | null;
  /** 주문 후 지난 일 수 — 출고 기한 경고용 */
  ageDays: number;
  /** 출고 기한(일) — 등록 장부에 출고 소요일이 없어 기본값(DEFAULT_OUTBOUND_DAYS 10일, 가정)을 쓴다 */
  deadlineDays: number;
  /** ok 여유 · soon 3일 이내 · over 지남(발송 전 단계에서만) */
  due: "ok" | "soon" | "over";
  warnings: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

/**
 * rows = 송장 대기(상품준비중) 주문 중 구매대행 상품. 진행 기록은 sourcing.db proxy_task 에서 붙인다(없으면 todo).
 * skipped = 구매대행인데 할 일로 못 만든 주문의 사유(옵션ID 없음 등 — 키를 지어내지 않는다).
 * 🔴 송장이 등록돼 상품준비중을 벗어난 주문은 목록에서 빠진다(진행 기록은 표에 남는다).
 */
export type ProxyTasksRes = Res<{ rows: ProxyTaskRow[]; counts: Record<ProxyStage, number>; skipped: string[]; reason: string | null }>;

export interface ProxyTaskUpdateReq {
  key: string;
  stage: ProxyStage;
  overseasOrderNo?: string | null;
  forwarderTracking?: string | null;
  paidKrw?: number | null;
}

// ── 해외 사입 재고 ──────────────────────────────────────────────────────────────────────────

/**
 * 사입 상품 한 줄 — 판매자 상품코드(OVS-S-{플랫폼}-{상품ID}, 묶음 "@N" 뗀 값)가 키.
 * 🔴 재고 = 이 앱의 재고 장부(stock_lot): 입고(received) + 조정(adjust) − 출고(shipped).
 *    출고는 이 앱에서 송장을 등록할 때 자동으로 적힌다(주문 수량 × 묶음 개수). 쿠팡 발주서 조회는 기간이 최대 31일이라
 *    재고를 쿠팡 이력으로 세지 않는다 — 쿠팡 기록(운영 원장)은 하루 판매(dailySales)와 대조 사유(reason)에만 쓴다.
 */
export interface StockRow {
  vendorSku: string;
  name: string;
  platform: string;
  /** 쿠팡 상품ID(등록 장부) — 장부에 없고 재고 기록만 있으면 null */
  coupangProductId: string | null;
  /** 재고 장부의 지금 수량(입고 + 조정 − 출고). 기록이 하나도 없으면 null(reason) */
  onHand: number | null;
  /** 해외 발주했지만 아직 안 들어온 수량 */
  inbound: number;
  /** 최근 30일 하루 평균 판매 */
  dailySales: number | null;
  /** 지금 재고로 버틸 날 수(onHand ÷ dailySales) */
  daysLeft: number | null;
  /** 이 수량 이하면 다시 주문할 때 — 정하지 않았으면 0(reorderAtSet false) */
  reorderAt: number;
  reorderAtSet: boolean;
  /** 들어온 재고의 개당 원가(관부가세·운송 포함, 가중 평균) */
  unitCost: number | null;
  /** 재고에 묶인 돈(onHand × unitCost) */
  capital: number | null;
  status: "ok" | "low" | "out" | "unknown";
  reason: string | null;
}

/** ordered 해외 발주(오는 중) · received 입고 · shipped 출고(송장 등록 때 자동) · adjust 조정(분실·불량·실사 — ± 수량) */
export type StockLotKind = "ordered" | "received" | "shipped" | "adjust";

export const STOCK_LOT_LABEL: Readonly<Record<StockLotKind, string>> = {
  ordered: "해외 발주",
  received: "입고",
  shipped: "출고",
  adjust: "조정",
};

/** 재고 장부 한 줄 */
export interface StockLot {
  id: number;
  vendorSku: string;
  kind: StockLotKind;
  /** 개수 — adjust 만 음수가 될 수 있다 */
  qty: number;
  /** 개당 원가(관부가세·운송 포함) */
  unitCost: number | null;
  note: string | null;
  at: string;
  by: string | null;
  /** received 가 어느 발주(ordered)를 받은 것인지 */
  fromLotId: number | null;
  /** ordered 가 입고로 닫힌 시각 — 닫히면 오는 중(inbound)에서 빠진다 */
  closedAt: string | null;
  /** shipped 의 쿠팡 주문 아이템 키(shipmentBoxId:vendorItemId) — 같은 주문을 두 번 빼지 않는다 */
  ref: string | null;
}

export type StockRes = Res<{ rows: StockRow[]; lots: StockLot[]; reason: string | null }>;

/** 사람이 적는 기록 — shipped 는 송장 등록이 자동으로 적는다(여기서 못 보낸다) */
export interface StockLotReq {
  vendorSku: string;
  kind: "ordered" | "received" | "adjust";
  /** ordered·received 는 1 이상, adjust 는 0 이 아닌 정수(빼면 음수) */
  qty: number;
  unitCost?: number | null;
  note?: string | null;
  /** received 만 — 이 발주(ordered)를 받았다. 발주는 닫히고(오는 중에서 빠짐) 입고 한 줄이 생긴다. 덜 왔으면 qty 를 실제 개수로 */
  fromLotId?: number;
}

export type StockLotRes = Res<{ lot: StockLot; done: string }>;

export interface StockSettingReq {
  vendorSku: string;
  reorderAt: number;
}

export type StockSettingRes = Res<{ vendorSku: string; reorderAt: number; done: string }>;

export type ProxyTaskUpdateRes = Res<{ key: string; stage: ProxyStage; updatedAt: string; updatedBy: string | null; done: string }>;

// ── 홈 요약: 방식별 상품·주문·할 일 ─────────────────────────────────────────────────────────────

export interface ModeSummary {
  mode: SourcingMode;
  /** 쿠팡에 올린 상품 수(등록 장부) */
  listed: number;
  /** 최근 30일 주문 수 · 매출(원). 모르면 null */
  orders30d: number | null;
  sales30d: number | null;
  /** 주문·매출 숫자의 기준 — 운영 원장 마지막 주문 적재 시각. 모르면 null */
  ordersAsOf?: string | null;
  /** 지금 처리할 일 수 — 국내 위탁: 도매 발주, 구매대행: 구매 전+구매함, 사입: 출고 대기 */
  todo: number | null;
  /** 경고 수 — 국내: 품절·가격인상, 구매대행: 출고 기한 임박, 사입: 재고 부족·없음 */
  alerts: number | null;
  reason: string | null;
}

export type OperationsSummaryRes = Res<{ modes: ModeSummary[] }>;

// ── 매입 방식 판정(서버·화면 공용) ───────────────────────────────────────────────────────────────

/**
 * 판매자 상품코드(externalVendorSkuCode)로 매입 방식을 정한다 — 등록(create)이 넣는 코드 규칙(app/api/v2/_lib/orders.ts SKU·OVS_SKU).
 *   "OVS-P-…" 구매대행 · "OVS-S-…" 사입 · "DOMEGGOOK-…" 국내 위탁. 그 밖(직접 등록 등)은 null — 국내로 간주하지 않는다.
 */
export function modeOfVendorSku(code: string | null | undefined): SourcingMode | null {
  const c = (code ?? "").trim();
  if (/^OVS-P-/i.test(c)) return "overseas_proxy";
  if (/^OVS-S-/i.test(c)) return "overseas_stock";
  if (/^DOMEGGOOK-\d/.test(c)) return "domestic";
  return null;
}

/**
 * 재고 키 — 상품 단위로 모은다: "OVS-S-{플랫폼 소문자}-{상품ID}". 옵션 키("-01")와 묶음 개수("@2")는 뗀다
 * (등록 장부 lib/operations.ts listingStockKey 와 같은 키 — 등록(create)이 사입 코드에 옵션 키를 넣지 않는다).
 * 코드 모양은 app/api/v2/_lib/orders.ts OVS_SKU 와 같다. 사입 코드가 아니면 null.
 */
export function stockKeyOf(code: string | null | undefined): string | null {
  const m = /^OVS-S-([a-z0-9]+)-([^-@]+)(?:-[^@]+)?(?:@\d+)?$/i.exec((code ?? "").trim());
  return m ? `OVS-S-${m[1]!.toLowerCase()}-${m[2]}` : null;
}

/** 등록 장부(lib/listings.ts Listing) 한 줄의 매입 방식 — sourcingMode 가 없으면 2026-10-10 이전 도매 등록분이라 domestic(장부 주석 규칙) */
export function modeOfListing(l: { sourcingMode?: SourcingMode | null }): SourcingMode {
  return l.sourcingMode ?? "domestic";
}
