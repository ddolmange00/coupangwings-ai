/**
 * S11 주문·문의 — Node 어댑터(`app/api/v2/orders/**` · `app/api/v2/cs/**`).
 *   #42 GET  /api/v2/orders                                       4개 큐(결제완료 승인 · 송장 · 문의 · 반품) — 탭 건수가 한 번에 필요해
 *                                                                  문의·반품(#45)도 여기 싣는다
 *   #43 POST /api/v2/orders/{shipmentBoxId}/approve               결제완료 → 상품준비중 — 🔴 쿠팡 쓰기
 *   #44 POST /api/v2/orders/{shipmentBoxId}/invoice               송장 등록 — 🔴 쿠팡 쓰기(6개월 안 같은 번호 재등록 불가)
 *   #46 POST /api/v2/cs/inquiries/{inquiryId}/draft               AI 답변 초안(생성만, 저장 없음)
 *   #47 POST /api/v2/cs/inquiries/{inquiryId}/reply               답변 전송 — 🔴 쿠팡 쓰기(1회, 되돌릴 수 없음)
 *   #48 POST /api/v2/cs/returns/{receiptId}/action                입고 확인 · 승인(환불) — 🔴 쿠팡 쓰기
 *
 * 🔴 쓰기는 옛 라우트(app/api/orders/{approve,invoice} · cs/reply · returns/action · cs-draft)를 그대로 불러
 *    approvals.log(처리자 worker · 시도 → 결과)를 한 벌로 유지한다. 실패는 쿠팡 사유 원문(Fail).
 * 🔴 원가가 없으면 예상 수익을 계산하지 않는다(null — "계산 불가 — 원가 미입력").
 */
import type { Res } from "./common";

export interface Queue<T> {
  rows: T[];
  /** 조회 실패 사유(있으면 rows 는 빈 배열) */
  reason: string | null;
}

export interface ApproveRow {
  shipmentBoxId: number;
  orderId: number | null;
  orderedAt: string | null;
  ordererName: string | null;
  productName: string;
  /** 판매자 상품코드(externalVendorSkuCode) 원문 — 매입 방식 판정(operations.ts modeOfVendorSku)의 재료. 발주서에 없으면 null */
  vendorSku: string | null;
  qty: number;
  /** 옵션 판매가(원) */
  salesPrice: number;
  /** 이름으로 찾은 내 상품의 상태·ID(발주서에 상품ID 가 없다 — 이름이 유일한 연결고리) */
  productStatus: string | null;
  productId: string | null;
  cost: number | null;
  /** 주문 전체 예상 수익(수량 반영). 원가가 없으면 null */
  margin: number | null;
  marginRate: number | null;
  /** 승인 전 상태 스냅샷(approvals.log before) */
  snapshot: unknown;
  /** 판매자 주문 취소(품절 등)에 보낼 옵션·수량 — 이 묶음배송의 모든 옵션(부분 취소 불가). 옵션ID 가 없으면 빈 배열 */
  cancelItems: { vendorItemId: number; count: number }[];
}

export interface InvoiceRow {
  shipmentBoxId: number;
  orderId: number | null;
  /** 없으면 송장을 못 올린다(사유를 화면에) */
  vendorItemId: number | null;
  productName: string;
  /** 판매자 상품코드 원문 — 매입 방식 판정(modeOfVendorSku). 없으면 null */
  vendorSku: string | null;
  qty: number;
  orderedAt: string | null;
  /**
   * 위탁 발주 안내 — 도매매(위탁)·도매꾹(사입)에서 **고객 주소로** 주문할 상품·옵션·수량. 판매자 상품코드("DOMEGGOOK-번호[-조합 키]")와
   * 등록 장부(listings.json)로 낸다. 도매 상품이 아니거나 코드를 못 읽으면 null(사유는 화면이 말한다).
   * 🔴 발주 자동화(도매꾹 Private API setOrder)는 권한 승인 전이라 사람이 도매매에서 주문한다.
   */
  purchase: { domeNo: string; market: "supply" | "dome"; url: string; optionKey: string | null; optionLabel: string | null; qty: number; qtyNote: string } | null;
  /** 수취인 — 공급사에 넘길 배송지. phone 은 쿠팡 안심번호(실번호를 넘기지 않는다) */
  receiver: { name: string; phone: string; postCode: string; address: string; message: string } | null;
  /**
   * 해외 매입 상품(판매자 상품코드 "OVS-{P|S}-{플랫폼}-{상품ID}[-{옵션}][@{개수}]", CP-28)의 할 일. 해외 상품이 아니면 null.
   *   overseas_proxy(구매대행) = 사람이 해외 판매처에서 사서 배대지로 보내는 할 일 — 🔴 자동 구매·결제 없음.
   *       통관 정보(customs)는 쿠팡 발주서 overseaShippingInfoDto 원문 — 전화는 통관용 실번호(ordererPhoneNumber), 안심번호가 아니다.
   *   overseas_stock(사입) = 국내 재고에서 출고(해외 발주 없음).
   */
  overseasTask?: OverseasTask | null;
  /** 판매자 주문 취소에 보낼 옵션·수량(이 묶음배송 전부). 옵션ID 가 없으면 빈 배열 */
  cancelItems?: { vendorItemId: number; count: number }[];
}

export interface OverseasTask {
  mode: "overseas_proxy" | "overseas_stock";
  platform: string;
  itemId: string;
  /** 해외 판매처 상품 주소 — 등록 장부의 원문 주소, 없으면 ID 로 만든 주소. 못 만들면 null(urlNote 가 사유) */
  url: string | null;
  urlNote: string | null;
  optionKey: string | null;
  optionLabel: string | null;
  /** 해외에서 살 개수(주문 수량 × 묶음) */
  qty: number;
  qtyNote: string;
  /** 구매대행만 — 배대지 신청서에 넣을 통관 정보 */
  customs: {
    pcc: string | null;
    oneTimePccc: string | null;
    recipientName: string | null;
    /** 통관용 전화(E.164 원문) — 안심번호 아님 */
    phone: string | null;
    postCode: string | null;
    address: string | null;
  } | null;
  /** 통관 보류 위험·누락 경고 — 화면에 그대로 */
  warnings: string[];
  note: string;
}

export interface InquiryRow {
  inquiryId: number | null;
  productName: string;
  content: string;
  inquiryAt: string | null;
}

export interface ReturnRow {
  receiptId: number | null;
  orderId: number | null;
  /** RETURNS_UNCHECKED · VENDOR_WAREHOUSE_CONFIRM · … */
  status: string | null;
  statusLabel: string;
  type: string | null;
  reason: string | null;
  requester: string | null;
  createdAt: string | null;
  /** 접수 수량 합(승인 수량) */
  count: number;
  items: string;
  /** 다음 행동 — confirm 입고 확인 · approve 승인(환불) · null 없음 */
  next: "confirm" | "approve" | null;
  /** 회수 송장(판매자가 직접 회수 택배를 보냄)을 올릴 수 있나 — 반품접수 상태에서만 */
  canPickup: boolean;
}

/**
 * 고객 취소 요청(상품준비중 이후) — 쿠팡 반품·취소 목록의 cancelType=CANCEL. 판매자가 둘 중 하나로 답해야 한다:
 *   stop 출고중지 완료(아직 안 보냄) · shipped 이미출고(이미 보냄 — 송장 필요). 자동 처리된 건은 next null.
 */
export interface CancelRow {
  receiptId: number | null;
  orderId: number | null;
  status: string | null;
  statusLabel: string;
  /** 쿠팡의 출고중지 처리 상태(미처리 · 처리(이미출고) …) */
  releaseStopStatus: string | null;
  reason: string | null;
  requester: string | null;
  createdAt: string | null;
  count: number;
  items: string;
  next: "decide" | null;
}

/** 교환 요청 — 입고 확인(회수 상품 받음) · 거부(품절 · 고객 철회). 교환 상품 송장은 쿠팡 Wing 에서(명세에 요청 본문이 없음) */
export interface ExchangeRow {
  exchangeId: number;
  orderId: number | null;
  status: string | null;
  statusLabel: string;
  collectLabel: string | null;
  reason: string | null;
  createdAt: string | null;
  items: string;
  canConfirm: boolean;
  canReject: boolean;
  /** 회수 송장(판매자 수기 회수)을 올릴 수 있나 — 회수 전(접수·진행)에만 */
  canPickup: boolean;
}

/**
 * 배송중 — 송장을 올린 뒤(배송지시 DEPARTURE · 배송중 DELIVERING). 송장 수정 · 배송 이력 · 장기 미배송 완료를 여기서 한다.
 *   courierCode = 발주서의 택배사 이름을 송장 코드로 되짚은 값(못 맞추면 null — 송장 수정에서 고른다).
 */
export interface ShippingRow {
  shipmentBoxId: number;
  orderId: number | null;
  vendorItemId: number | null;
  productName: string;
  vendorSku: string | null;
  qty: number;
  status: string | null;
  statusLabel: string;
  orderedAt: string | null;
  inTransitAt: string | null;
  courierName: string | null;
  courierCode: string | null;
  invoiceNumber: string | null;
  /** 배송지시(없으면 주문) 뒤 지난 날 */
  daysSinceShip: number | null;
  /** 30일 넘음 — 장기 미배송 완료 처리 대상 */
  longTerm: boolean;
}

/** 발주서 단건 다시 읽기(GET /api/v2/orders/{shipmentBoxId}) */
export interface SheetStatus {
  shipmentBoxId: number | null;
  status: string | null;
  statusLabel: string;
  courierName: string | null;
  invoiceNumber: string | null;
  inTransitAt: string | null;
  deliveredAt: string | null;
}
export type SheetRes = Res<{ sheet: SheetStatus }>;

export interface DeliveryEventRow {
  status: string | null;
  label: string;
  at: string | null;
}
export type DeliveryHistoryRes = Res<{ events: DeliveryEventRow[] }>;

/** 반품 단건 다시 읽기(GET /api/v2/cs/returns/{receiptId}) — 쿠팡이 못 찾으면 row null */
export type ReturnOneRes = Res<{ row: ReturnRow | null }>;

/** 쿠팡 고객센터 문의(상담원이 판매자에게 넘긴 문의) — 24시간 안에 답하지 않으면 쿠팡이 자동 답변한다 */
export interface CallCenterRow {
  inquiryId: number;
  orderId: number | null;
  itemName: string;
  content: string;
  /** 상담원이 판매자에게 넘긴 말(마지막 요청 줄) */
  ask: string | null;
  inquiryAt: string | null;
  /** answer = 답변 필요(parentAnswerId 있음) · confirm = 미확인(확인만) */
  kind: "answer" | "confirm";
  parentAnswerId: number | null;
}

export type OrdersTab = "approve" | "invoice" | "shipping" | "cancel" | "inquiry" | "callcenter" | "return" | "exchange";

export type OrdersRes = Res<{
  counts: Record<OrdersTab, number | null>;
  approve: Queue<ApproveRow>;
  invoice: Queue<InvoiceRow>;
  shipping: Queue<ShippingRow>;
  cancel: Queue<CancelRow>;
  inquiry: Queue<InquiryRow>;
  callcenter: Queue<CallCenterRow>;
  return: Queue<ReturnRow>;
  exchange: Queue<ExchangeRow>;
  couriers: { code: string; name: string; digits: string }[];
  vendorMissing: string | null;
  coupangFetchedAt: string | null;
}>;

/** 쓰기 결과 — 한 일 한 줄 */
export type ActRes = Res<{ done: string }>;

export interface ApproveReq {
  orderId: number | null;
  snapshot: unknown;
}

export interface InvoiceReq {
  orderId: number;
  vendorItemId: number;
  deliveryCompanyCode: string;
  invoiceNumber: string;
}

export interface CsDraftReq {
  productName: string;
  inquiryText: string;
}

export type CsDraftRes = Res<{ draft: string; needsReview: boolean; warnings: string[]; provider: string; model: string }>;

export interface ReplyReq {
  content: string;
}

export interface ReturnActReq {
  action: "confirm" | "approve";
  cancelCount?: number;
}

/** 판매자 주문 취소 — 🔴 쿠팡 쓰기 · 판매자 출고 점수가 깎인다 */
export interface OrderCancelReq {
  orderId: number;
  items: { vendorItemId: number; count: number }[];
  reason: "CCTTER" | "CCPNER" | "CCPRER";
}

/** 고객 취소 요청 처리 — stop 출고중지 완료(cancelCount) · shipped 이미출고(택배사·송장) */
export interface CancelActReq {
  action: "stop" | "shipped";
  cancelCount?: number;
  deliveryCompanyCode?: string;
  invoiceNumber?: string;
}

export interface ExchangeActReq {
  action: "confirm" | "reject";
  code?: "SOLDOUT" | "WITHDRAW";
}

export interface CallCenterActReq {
  action: "reply" | "confirm";
  content?: string;
  parentAnswerId?: number | null;
}

/** 송장 수정 — 🔴 쿠팡 쓰기(배송지시·배송중·배송완료 상태에서만) */
export interface InvoiceUpdateReq {
  orderId: number;
  vendorItemId: number;
  deliveryCompanyCode: string;
  invoiceNumber: string;
}
/** 장기 미배송 배송완료 처리 — 🔴 쿠팡 쓰기(배송지시 뒤 30일 넘은 주문만) */
export interface LongTermReq {
  invoiceNumber: string;
}
/** 회수 송장 등록(판매자 수기 회수) — 🔴 쿠팡 쓰기. RETURN = 반품 접수번호 · EXCHANGE = 교환 ID */
export interface PickupReq {
  type: "RETURN" | "EXCHANGE";
  deliveryCompanyCode: string;
  invoiceNumber: string;
}

