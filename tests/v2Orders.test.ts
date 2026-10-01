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

import { purchaseOf, receiverOf } from "../app/api/v2/_lib/orders.ts";

test("위탁 발주 안내 — 판매자 상품코드로 도매 상품·옵션을, 등록 장부로 시장·한 건 개수를 안다 · 수취인은 안심번호", () => {
  const listings = [{ coupang_product_id: "15000500", dome_no: "49959915", market: "supply", unitsPerSale: 2, options: [{ key: "01", label: "블랙", itemName: "블랙" }] }];
  const p = purchaseOf({ externalVendorSkuCode: "DOMEGGOOK-49959915-01", sellerProductId: 15000500, shippingCount: 3 }, listings);
  assert.deepEqual(
    [p?.domeNo, p?.market, p?.url, p?.optionKey, p?.optionLabel, p?.qty],
    ["49959915", "supply", "https://domeme.domeggook.com/s/49959915", "01", "블랙", 6],
    "주문 3건 × 한 건 2개 = 6개",
  );
  const old = purchaseOf({ externalVendorSkuCode: "DOMEGGOOK-123", shippingCount: 1 }, []);
  assert.equal(old?.qty, 1);
  assert.match(old?.qtyNote ?? "", /구성 개수가 없습니다/, "장부에 개수가 없으면 그렇다고 말한다");
  assert.equal(purchaseOf({ externalVendorSkuCode: "OTHER-1" }, listings), null);
  const rc = receiverOf({ receiver: { name: "홍길동", safeNumber: "050-1234-5678", receiverNumber: "010-9999-9999", addr1: "서울", addr2: "5층", postCode: "07328" }, parcelPrintMessage: "문 앞" });
  assert.deepEqual(rc, { name: "홍길동", phone: "050-1234-5678", postCode: "07328", address: "서울 5층", message: "문 앞" });
  assert.ok(!JSON.stringify(rc).includes("010-9999-9999"), "실번호는 공급사 쪽으로 넘기지 않는다");
});

test("묶음 판매 발주 — 판매자 상품코드 @개수(DOMEGGOOK-번호[-조합]@N)로 발주 수량을 곱한다", () => {
  const listings = [{ coupang_product_id: "1", dome_no: "49959915", market: "supply", unitsPerSale: 1, options: [{ key: "01", label: "화이트", itemName: "화이트 3개" }] }];
  const p = purchaseOf({ externalVendorSkuCode: "DOMEGGOOK-49959915-01@3", shippingCount: 2 }, listings);
  assert.deepEqual([p?.optionKey, p?.optionLabel, p?.qty], ["01", "화이트", 6], "주문 2건 × 3개 묶음");
  assert.match(p?.qtyNote ?? "", /3개 묶음/);
  const plain = purchaseOf({ externalVendorSkuCode: "DOMEGGOOK-49959915@2", shippingCount: 1 }, listings);
  assert.deepEqual([plain?.optionKey, plain?.qty], [null, 2], "옵션 없는 상품의 2개 묶음");
});
