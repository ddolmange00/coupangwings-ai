import type { OrdersRes } from "../src/lib/api/contract/orders.ts";

/** 가짜 S11 응답(dev:mock 전용) — 처리하면 메모리에서 빠진다 */
const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const state = {
  approve: [
    { shipmentBoxId: 1001, orderId: 5001, orderedAt: ago(2), ordererName: "김**", productName: "스텐 수저통 3구, 화이트", vendorSku: "DOMEGGOOK-49959915-02", qty: 2, salesPrice: 11500, productStatus: "승인완료", productId: "15000500", cost: 5200, margin: 6240, marginRate: 0.27, snapshot: {}, cancelItems: [{ vendorItemId: 88001, count: 2 }] },
    { shipmentBoxId: 1003, orderId: 5003, orderedAt: ago(1), ordererName: "정**", productName: "차량용 무선 충전 거치대 15W", vendorSku: "OVS-P-taobao-712345678901", qty: 1, salesPrice: 32900, productStatus: "승인완료", productId: "15010009", cost: null, margin: null, marginRate: null, snapshot: {}, cancelItems: [{ vendorItemId: 88003, count: 1 }] },
    { shipmentBoxId: 1002, orderId: 5002, orderedAt: ago(5), ordererName: "이**", productName: "외부 등록 캠핑 랜턴", vendorSku: null, qty: 1, salesPrice: 19900, productStatus: null, productId: null, cost: null, margin: null, marginRate: null, snapshot: {}, cancelItems: [] },
  ],
  invoice: [{ shipmentBoxId: 2001, orderId: 6001, vendorItemId: 8800001, productName: "스텐 수저통 3구, 블랙", vendorSku: "DOMEGGOOK-49959915-01", qty: 1, orderedAt: ago(30), purchase: { domeNo: "49959915", market: "supply" as const, url: "https://domeme.domeggook.com/s/49959915", optionKey: "01", optionLabel: "블랙", qty: 1, qtyNote: "쿠팡 주문 1개" }, receiver: { name: "홍길동(흉내)", phone: "050-0000-0000", postCode: "07328", address: "서울특별시 영등포구 국제금융로6길 30 5층", message: "문 앞" } },
    { shipmentBoxId: 3001, orderId: 9100011, vendorItemId: 88001, productName: "접이식 실리콘 수납 바구니 3종, 그레이 L", vendorSku: "OVS-P-1688-678123456@2", qty: 1, orderedAt: ago(24 * 11), purchase: null, receiver: null,
      overseasTask: { mode: "overseas_proxy" as const, platform: "1688", itemId: "678123456", url: "https://detail.1688.com/offer/678123456.html", urlNote: null, optionKey: null, optionLabel: null, qty: 2, qtyNote: "쿠팡 주문 1건 × 2개 묶음",
        customs: { pcc: "P123456789012", oneTimePccc: null, recipientName: "김민지(흉내)", phone: "+82-10-1111-2222", postCode: "04524", address: "서울특별시 중구 세종대로 110 (흉내 주소) 3층" },
        warnings: [], note: "구매대행 — 해외 판매처에서 직접 구매해 배대지로 보내십시오(자동 구매·결제 없음). 국내 송장이 나오면 아래에 등록하십시오." } },
    { shipmentBoxId: 4105, orderId: 9200001, vendorItemId: 99001, productName: "실리콘 주걱 5종 세트", vendorSku: "OVS-S-1688-610001@2", qty: 2, orderedAt: ago(20), purchase: null, receiver: null,
      overseasTask: { mode: "overseas_stock" as const, platform: "1688", itemId: "610001", url: null, urlNote: null, optionKey: null, optionLabel: null, qty: 4, qtyNote: "쿠팡 주문 2건 × 2개 묶음", customs: null, warnings: [], note: "사입 상품 — 국내 재고에서 출고합니다(해외 발주 없음). 포장해 보낸 뒤 송장을 등록하십시오." } },
    { shipmentBoxId: 4106, orderId: 9200002, vendorItemId: 99003, productName: "방수 스마트폰 파우치", vendorSku: "OVS-S-1688-803003", qty: 1, orderedAt: ago(5), purchase: null, receiver: null,
      overseasTask: { mode: "overseas_stock" as const, platform: "1688", itemId: "803003", url: null, urlNote: null, optionKey: null, optionLabel: null, qty: 1, qtyNote: "쿠팡 주문 1개", customs: null, warnings: [], note: "사입 상품 — 국내 재고에서 출고합니다(해외 발주 없음). 포장해 보낸 뒤 송장을 등록하십시오." } },
  ],
  shipping: [
    { shipmentBoxId: 5001, orderId: 9300001, vendorItemId: 88002, productName: "스텐 수저통 3구, 화이트", vendorSku: "DOMEGGOOK-49959915-02", qty: 1, status: "DELIVERING", statusLabel: "배송중", orderedAt: ago(24 * 3), inTransitAt: ago(24 * 2), courierName: "CJ 대한통운", courierCode: "CJGLS", invoiceNumber: "123412341234", daysSinceShip: 2, longTerm: false },
    { shipmentBoxId: 5002, orderId: 9300002, vendorItemId: 88003, productName: "TPE 요가매트 8mm", vendorSku: "DOMEGGOOK-50001111", qty: 1, status: "DEPARTURE", statusLabel: "배송지시", orderedAt: ago(24 * 40), inTransitAt: ago(24 * 38), courierName: "한진택배", courierCode: "HANJIN", invoiceNumber: "567856785678", daysSinceShip: 38, longTerm: true },
  ],
  inquiry: [{ inquiryId: 3001, productName: "TPE 요가매트 8mm", content: "두께가 8mm 맞나요? 내일까지 받을 수 있을까요?", inquiryAt: ago(3) }],
  return: [
    { receiptId: 4001, orderId: 7001, status: "RETURNS_UNCHECKED", statusLabel: "반품접수", type: "RETURN", reason: "단순변심", requester: "박**", createdAt: ago(20), count: 1, items: "경추베개 ×1", next: "confirm" as const, canPickup: true },
    { receiptId: 4002, orderId: 7002, status: "VENDOR_WAREHOUSE_CONFIRM", statusLabel: "입고완료", type: "RETURN", reason: "상품 불량", requester: "최**", createdAt: ago(50), count: 2, items: "요가매트 ×2", next: "approve" as const, canPickup: false },
  ],
};

export function handleOrders(method: string, url: URL, body: string): { status: number; body: unknown } | null {
  const p = url.pathname;
  const ok = (done: string) => ({ status: 200, body: { ok: true, asOf: now(), done } });
  if (method === "GET" && p === "/api/v2/orders") {
    const res: OrdersRes = {
      ok: true, asOf: now(),
      counts: { approve: state.approve.length, invoice: state.invoice.length, shipping: state.shipping.length, cancel: 0, inquiry: state.inquiry.length, callcenter: 0, return: state.return.length, exchange: 0 },
      approve: { rows: state.approve, reason: null }, invoice: { rows: state.invoice, reason: null }, shipping: { rows: state.shipping, reason: null }, cancel: { rows: [], reason: null }, inquiry: { rows: state.inquiry, reason: null },
      callcenter: { rows: [], reason: null }, return: { rows: state.return, reason: null }, exchange: { rows: [], reason: null },
      couriers: [{ code: "CJGLS", name: "CJ대한통운", digits: "10 또는 12자리" }, { code: "HANJIN", name: "한진택배", digits: "10 또는 12자리" }],
      vendorMissing: null, coupangFetchedAt: ago(0.1),
    };
    return { status: 200, body: res };
  }
  let m = /^\/api\/v2\/orders\/(\d+)\/(approve|invoice)$/.exec(p);
  if (method === "POST" && m) {
    const box = Number(m[1]);
    if (m[2] === "approve") {
      state.approve = state.approve.filter((r) => r.shipmentBoxId !== box);
      return ok("상품준비중으로 전환했습니다");
    }
    const b = JSON.parse(body || "{}") as { invoiceNumber?: string };
    if (b.invoiceNumber === "111111111111") return { status: 502, body: { ok: false, reason: "쿠팡이 거부했습니다 — 이미 등록된 송장번호(흉내)" } };
    state.invoice = state.invoice.filter((r) => r.shipmentBoxId !== box);
    return ok("송장을 등록했습니다 — 배송지시 상태로 넘어갑니다");
  }
  m = /^\/api\/v2\/orders\/(\d+)(?:\/(history|invoice-update|long-term))?$/.exec(p);
  if (m) {
    const r = state.shipping.find((x) => x.shipmentBoxId === Number(m?.[1]));
    if (method === "GET" && !m[2]) {
      return { status: 200, body: { ok: true, asOf: now(), sheet: { shipmentBoxId: Number(m[1]), status: r?.status ?? "INSTRUCT", statusLabel: r?.statusLabel ?? "상품준비중", courierName: r?.courierName ?? null, invoiceNumber: r?.invoiceNumber ?? null, inTransitAt: r?.inTransitAt ?? null, deliveredAt: null } } };
    }
    if (method === "GET" && m[2] === "history") {
      return { status: 200, body: { ok: true, asOf: now(), events: [{ status: "DEPARTURE", label: "배송지시", at: ago(48) }, { status: "DELIVERING", label: "배송중", at: ago(30) }] } };
    }
    if (method === "POST" && m[2] === "invoice-update") {
      const b = JSON.parse(body || "{}") as { invoiceNumber?: string };
      if (r && b.invoiceNumber) r.invoiceNumber = b.invoiceNumber;
      return ok("송장을 고쳤습니다(흉내)");
    }
    if (method === "POST" && m[2] === "long-term") {
      state.shipping = state.shipping.filter((x) => x.shipmentBoxId !== Number(m?.[1]));
      return ok("배송완료로 처리했습니다(흉내)");
    }
  }
  m = /^\/api\/v2\/cs\/returns\/(\d+)$/.exec(p);
  if (method === "GET" && m) {
    const r = state.return.find((x) => x.receiptId === Number(m?.[1]));
    return { status: 200, body: { ok: true, asOf: now(), row: r ?? null } };
  }
  m = /^\/api\/v2\/cs\/pickups\/(\d+)$/.exec(p);
  if (method === "POST" && m) return ok("회수 송장을 올렸습니다(흉내)");
  m = /^\/api\/v2\/cs\/inquiries\/(\d+)\/(draft|reply)$/.exec(p);
  if (method === "POST" && m) {
    if (m[2] === "draft") return { status: 200, body: { ok: true, asOf: now(), draft: "안녕하세요, 문의 주셔서 감사합니다. 두께는 8mm 가 맞습니다. 오늘 오후 3시 전 주문은 내일 도착 예정입니다.", needsReview: true, warnings: ["배송 예정일은 실제 출고 일정과 대조하십시오"], provider: "ollama", model: "mock" } };
    state.inquiry = state.inquiry.filter((r) => r.inquiryId !== Number(m?.[1]));
    return ok("쿠팡에 답변을 전송했습니다");
  }
  m = /^\/api\/v2\/cs\/returns\/(\d+)\/action$/.exec(p);
  if (method === "POST" && m) {
    const id = Number(m[1]);
    const b = JSON.parse(body || "{}") as { action?: string };
    const r = state.return.find((x) => x.receiptId === id);
    if (r && b.action === "confirm") Object.assign(r, { status: "VENDOR_WAREHOUSE_CONFIRM", statusLabel: "입고완료", next: "approve" });
    if (b.action === "approve") state.return = state.return.filter((x) => x.receiptId !== id);
    return ok(b.action === "confirm" ? "입고 확인 처리했습니다 — 이제 승인(환불)할 수 있습니다" : "반품을 승인했습니다 — 쿠팡이 환불을 진행합니다");
  }
  return null;
}
