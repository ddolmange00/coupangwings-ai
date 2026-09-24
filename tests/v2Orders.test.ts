import assert from "node:assert/strict";
import test from "node:test";
import { approveRows, idAfter, inquiryRows, invoiceRows, returnRows } from "../app/api/v2/_lib/orders.ts";

/** S11 #42 모양 — 원가 없으면 수익 계산 안 함 · 반품 다음 행동 · 송장 키 */

test("결제완료 — 이름으로 내 상품을 잇고, 원가 없으면 수익 null", () => {
  const orders = [
    { shipmentBoxId: 1, orderId: 11, orderItems: [{ sellerProductName: "수저통", vendorItemName: "수저통, 화이트", shippingCount: 2, salesPrice: 12000 }] },
    { shipmentBoxId: 2, orderId: 12, orderItems: [{ sellerProductName: "모르는 상품", shippingCount: 1, salesPrice: 9000 }] },
  ];
  const rows = approveRows(orders, [{ sellerProductId: 900, sellerProductName: "수저통", statusName: "승인완료" }], { "900": { cost: 5000, shipping: 0, updatedAt: "" } });
  assert.equal(rows[0]?.productId, "900");
  assert.equal(rows[0]?.productStatus, "승인완료");
  assert.ok((rows[0]?.margin ?? 0) > 0);
  assert.equal(rows[0]?.qty, 2);
  assert.equal(rows[1]?.margin, null, "원가 없으면 계산하지 않는다");
  assert.equal(rows[1]?.productId, null);
});

test("송장·문의 — 옵션ID·문의 원문", () => {
  assert.equal(invoiceRows([{ shipmentBoxId: 3, orderId: 13, orderItems: [{ vendorItemId: 77, vendorItemName: "블랙", shippingCount: 1 }] }])[0]?.vendorItemId, 77);
  assert.equal(invoiceRows([{ shipmentBoxId: 4 }])[0]?.vendorItemId, null);
  assert.equal(inquiryRows([{ inquiryId: 5, content: "언제 와요?", sellerProductName: "수저통" }])[0]?.content, "언제 와요?");
});

test("반품 — 완료 빼고, 상태별 다음 행동, 수량 합", () => {
  const rows = returnRows([
    { receiptId: 1, receiptStatus: "RETURNS_UNCHECKED", returnItems: [{ vendorItemName: "화이트", purchaseCount: 2 }] },
    { receiptId: 2, receiptStatus: "VENDOR_WAREHOUSE_CONFIRM" },
    { receiptId: 3, receiptStatus: "RETURNS_COMPLETED" },
    { receiptId: 4, receiptStatus: "REQUEST_COUPANG_CHECK" },
  ]);
  assert.deepEqual(rows.map((r) => `${r.receiptId}:${r.next}:${r.count}`), ["1:confirm:2", "2:approve:1", "4:null:1"]);
  assert.equal(rows[0]?.statusLabel, "반품접수");
  assert.equal(rows[0]?.items, "화이트 ×2");
});

test("경로 id", () => {
  assert.equal(idAfter("/api/v2/orders/123/approve", "orders"), 123);
  assert.equal(idAfter("/api/v2/cs/returns/x/action", "returns"), null);
});
