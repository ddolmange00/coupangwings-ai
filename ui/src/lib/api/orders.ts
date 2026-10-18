import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { ActRes, ApproveReq, CallCenterActReq, CancelActReq, CsDraftReq, CsDraftRes, DeliveryHistoryRes, ExchangeActReq, InvoiceReq, InvoiceUpdateReq, LongTermReq, OrderCancelReq, OrdersRes, PickupReq, ReturnActReq, ReturnOneRes, SheetRes } from "./contract/orders";

/** S11 호출 — #42~#48. 쓰기는 전부 🔴 쿠팡 쓰기 */

export function fetchOrders(fetcher?: Fetcher): Promise<OrdersRes | CallFail> {
  return getJson<OrdersRes>("/api/v2/orders", { fetcher });
}
export function approveOrder(box: number, req: ApproveReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/orders/${box}/approve`, req);
}
export function uploadInvoice(box: number, req: InvoiceReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/orders/${box}/invoice`, req);
}
export function draftReply(inquiryId: number, req: CsDraftReq): Promise<CsDraftRes | CallFail> {
  return sendJson<CsDraftRes>("POST", `/api/v2/cs/inquiries/${inquiryId}/draft`, req);
}
export function sendReply(inquiryId: number, content: string): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/cs/inquiries/${inquiryId}/reply`, { content });
}
export function actOnReturn(receiptId: number, req: ReturnActReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/cs/returns/${receiptId}/action`, req);
}
export function cancelOrder(box: number, req: OrderCancelReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/orders/${box}/cancel`, req);
}
export function actOnCancel(receiptId: number, req: CancelActReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/cs/cancels/${receiptId}/action`, req);
}
export function actOnExchange(exchangeId: number, req: ExchangeActReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/cs/exchanges/${exchangeId}/action`, req);
}
export function actOnCallCenter(inquiryId: number, req: CallCenterActReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/cs/callcenter/${inquiryId}/action`, req);
}
/** 발주서 단건 다시 읽기(쿠팡 쓰기 없음) */
export function fetchSheet(box: number): Promise<SheetRes | CallFail> {
  return getJson<SheetRes>(`/api/v2/orders/${box}`);
}
export function fetchDeliveryHistory(box: number): Promise<DeliveryHistoryRes | CallFail> {
  return getJson<DeliveryHistoryRes>(`/api/v2/orders/${box}/history`);
}
export function updateInvoice(box: number, req: InvoiceUpdateReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/orders/${box}/invoice-update`, req);
}
export function completeLongTerm(box: number, req: LongTermReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/orders/${box}/long-term`, req);
}
/** 반품 단건 다시 읽기(쿠팡 쓰기 없음) */
export function fetchReturnOne(receiptId: number): Promise<ReturnOneRes | CallFail> {
  return getJson<ReturnOneRes>(`/api/v2/cs/returns/${receiptId}`);
}
export function uploadPickup(id: number, req: PickupReq): Promise<ActRes | CallFail> {
  return sendJson<ActRes>("POST", `/api/v2/cs/pickups/${id}`, req);
}
