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
}

export type OrdersTab = "approve" | "invoice" | "inquiry" | "return";

export type OrdersRes = Res<{
  counts: Record<OrdersTab, number | null>;
  approve: Queue<ApproveRow>;
  invoice: Queue<InvoiceRow>;
  inquiry: Queue<InquiryRow>;
  return: Queue<ReturnRow>;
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
