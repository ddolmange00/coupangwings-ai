import assert from "node:assert/strict";
import test from "node:test";
import { approveRows, callCenterRows, cancelItemsOf, cancelRows, courierCodeOf, deliveryEventRows, exchangeRows, idAfter, inquiryRows, invoiceRows, returnRowOf, returnRows, sheetStatusOf, shippingRows, withdrawnIds } from "../app/api/v2/_lib/orders.ts";
import { callCenterParent } from "../lib/coupangOps.ts";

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

import { bundleUnitsOf, overseasTaskOf, phoneKey } from "../app/api/v2/_lib/orders.ts";

test("🔴 구매대행 주문(OVS-P-) — 해외 구매 할 일: 판매처 주소·옵션·수량 · 통관부호 · 통관용 전화(안심번호 아님)", () => {
  const listings = [{ coupang_product_id: "777", dome_no: "", market: "", sourcingMode: "overseas_proxy" as const, sourceItemId: "123456", options: [{ key: "01", label: "화이트", itemName: "화이트" }] }];
  const order = {
    shipmentBoxId: 9,
    orderId: 99,
    ordererName: "홍길동",
    receiver: { name: "홍길동", safeNumber: "050-1234-5678", receiverNumber: "010-1111-2222", addr1: "서울 중구", addr2: "1층", postCode: "04524" },
    overseaShippingInfoDto: { personalCustomsClearanceCode: "P123456789012", ordererPhoneNumber: "+82-10-1111-2222" },
    orderItems: [{ externalVendorSkuCode: "OVS-P-1688-123456-01@2", sellerProductId: 777, shippingCount: 3, vendorItemId: 5 }],
  };
  const t = overseasTaskOf(order, listings)!;
  assert.deepEqual(
    [t.mode, t.platform, t.itemId, t.url, t.optionKey, t.optionLabel, t.qty],
    ["overseas_proxy", "1688", "123456", "https://detail.1688.com/offer/123456.html", "01", "화이트", 6],
    "주문 3건 × 2개 묶음 = 6개",
  );
  assert.deepEqual(t.customs, { pcc: "P123456789012", oneTimePccc: null, recipientName: "홍길동", phone: "+82-10-1111-2222", postCode: "04524", address: "서울 중구 1층" });
  assert.ok(!JSON.stringify(t).includes("050-1234-5678"), "안심번호는 통관에 쓰지 않는다");
  assert.equal(t.warnings.length, 1, "이름·전화가 맞으면 우편번호 대조 불가 안내만");
  assert.match(t.warnings[0]!, /우편번호를 대조하지 못합니다/);
  assert.match(t.note, /자동 구매·결제 없음/);
  // 도매 발주 안내는 없다(DOMEGGOOK 코드가 아니다) · invoiceRows 에 실린다
  const row = invoiceRows([order], listings)[0]!;
  assert.equal(row.purchase, null);
  assert.equal(row.overseasTask?.qty, 6);
});

test("구매대행 통관 위험 — 통관부호 없음 · 주문자≠수취인 · 통관용 전화≠수취인 전화", () => {
  const t = overseasTaskOf(
    {
      ordererName: "김철수",
      receiver: { name: "홍길동", receiverNumber: "010-3333-4444", postCode: "04524" },
      overseaShippingInfoDto: { ordererPhoneNumber: "+821011112222" },
      orderItems: [{ externalVendorSkuCode: "OVS-P-aliexpress-1005001", shippingCount: 1 }],
    },
    [],
  )!;
  assert.equal(t.url, "https://www.aliexpress.com/item/1005001.html");
  assert.ok(t.warnings.some((w) => w.includes("개인통관고유부호가 발주서에 없습니다")));
  assert.ok(t.warnings.some((w) => w.includes("주문자(김철수)와 수취인(홍길동)이 다릅니다")));
  assert.ok(t.warnings.some((w) => w.includes("통관용 전화번호와 수취인 연락처가 다릅니다")));
  assert.equal(phoneKey("+82-10-1111-2222"), phoneKey("010-1111-2222"));
});

test("사입 주문(OVS-S-) — 국내 재고 출고 안내 · 테무는 장부 주소가 없으면 사유 · 도매 코드는 해외 할 일 없음", () => {
  const stock = overseasTaskOf({ orderItems: [{ externalVendorSkuCode: "OVS-S-temu-601099", shippingCount: 2 }] }, [])!;
  assert.deepEqual([stock.mode, stock.customs, stock.url, stock.qty], ["overseas_stock", null, null, 2]);
  assert.match(stock.urlNote ?? "", /주소를 ID 만으로 만들 수 없습니다/);
  assert.match(stock.note, /국내 재고에서 출고/);
  const withUrl = overseasTaskOf(
    { orderItems: [{ externalVendorSkuCode: "OVS-S-temu-601099", shippingCount: 1 }] },
    [{ coupang_product_id: "1", dome_no: "", market: "", sourceItemId: "601099", sourceUrl: "https://www.temu.com/x-g-601099.html" }],
  )!;
  assert.equal(withUrl.url, "https://www.temu.com/x-g-601099.html");
  assert.equal(overseasTaskOf({ orderItems: [{ externalVendorSkuCode: "DOMEGGOOK-123" }] }, []), null);
  assert.deepEqual([bundleUnitsOf("OVS-P-1688-1@4"), bundleUnitsOf("OVS-P-1688-1-02"), bundleUnitsOf("DOMEGGOOK-1@3")], [4, null, 3]);
});

test("판매자 주문 취소 — 묶음배송의 모든 옵션·수량(부분 취소 불가), 옵션ID 없는 줄은 뺀다", () => {
  const o = { shipmentBoxId: 1, orderId: 11, orderItems: [{ vendorItemId: 501, shippingCount: 2 }, { vendorItemId: 502, shippingCount: 1 }, { shippingCount: 1 }] };
  assert.deepEqual(cancelItemsOf(o), [{ vendorItemId: 501, count: 2 }, { vendorItemId: 502, count: 1 }]);
  assert.deepEqual(approveRows([o], [], {})[0]?.cancelItems, cancelItemsOf(o));
  assert.deepEqual(invoiceRows([o])[0]?.cancelItems, cancelItemsOf(o));
});

test("고객 취소 요청 — 출고중지 요청·미출고 접수만 판매자 결정, 처리됨·완료·철회는 뺀다", () => {
  const rows = cancelRows(
    [
      { receiptId: 1, orderId: 11, receiptStatus: "RELEASE_STOP_UNCHECKED", releaseStopStatus: "미처리", cancelCountSum: 2, returnItems: [{ vendorItemName: "A", cancelCount: 2, releaseStatus: "N" }] },
      { receiptId: 2, receiptStatus: "RETURNS_UNCHECKED", returnItems: [{ vendorItemName: "B", purchaseCount: 1, releaseStatus: "N" }] },
      { receiptId: 3, receiptStatus: "RETURNS_UNCHECKED", returnItems: [{ vendorItemName: "C", purchaseCount: 1, releaseStatus: "Y" }] },
      { receiptId: 4, receiptStatus: "RELEASE_STOP_UNCHECKED", releaseStopStatus: "처리(출고중지)" },
      { receiptId: 5, receiptStatus: "RETURNS_COMPLETED" },
      { receiptId: 6, receiptStatus: "RELEASE_STOP_UNCHECKED" },
    ],
    withdrawnIds([{ cancelId: 6 }]),
  );
  assert.deepEqual(rows.map((r) => [r.receiptId, r.next]), [[1, "decide"], [2, "decide"], [3, null], [4, null]]);
  assert.equal(rows[0]?.count, 2, "출고중지 수량 = 접수 수량 합");
  assert.equal(rows[0]?.statusLabel, "출고중지 요청");
});

test("교환 — 끝난 것은 빼고, 할 수 있는 일은 쿠팡이 준 successable·rejectable 그대로", () => {
  const rows = exchangeRows([
    { exchangeId: 1, exchangeStatus: "RECEIPT", successable: false, rejectable: true, exchangeItemDtoV1s: [{ vendorItemName: "블랙", targetItemName: "화이트", quantity: 1 }] },
    { exchangeId: 2, exchangeStatus: "PROGRESS", successable: true, rejectable: false },
    { exchangeId: 3, exchangeStatus: "SUCCESS" },
    { exchangeStatus: "RECEIPT" },
  ]);
  assert.deepEqual(rows.map((r) => [r.exchangeId, r.canConfirm, r.canReject]), [[1, false, true], [2, true, false]]);
  assert.equal(rows[0]?.items, "블랙 → 화이트 ×1");
});

test("쿠팡 고객센터 문의 — 답할 줄(parentAnswerId)이 있으면 답변, 없으면 확인만 · 같은 문의는 한 번", () => {
  const ask = { inquiryId: 7, itemName: "수저통", content: "언제 와요?", replies: [{ answerId: 70, answerType: "csAgent", partnerTransferStatus: "requestAnswer", content: "배송일 안내 부탁드립니다" }] };
  assert.equal(callCenterParent(ask), 70);
  const rows = callCenterRows([ask, { inquiryId: 8, replies: [] }], [{ inquiryId: 7 }, { inquiryId: 9 }]);
  assert.deepEqual(rows.map((r) => [r.inquiryId, r.kind, r.parentAnswerId]), [[7, "answer", 70], [8, "confirm", null], [9, "confirm", null]]);
  assert.equal(rows[0]?.ask, "배송일 안내 부탁드립니다");
});

test("배송중 — 택배사 이름을 송장 코드로 되짚고, 배송지시 뒤 30일 넘으면 장기 미배송", () => {
  const now = new Date("2026-10-19T00:00:00+09:00");
  const rows = shippingRows(
    [
      { shipmentBoxId: 1, orderId: 11, status: "DELIVERING", deliveryCompanyName: "CJ 대한통운", invoiceNumber: "123456789012", inTrasitDateTime: "2026-09-10T10:00:00", orderItems: [{ vendorItemId: 501, vendorItemName: "A", shippingCount: 2 }] },
      { shipmentBoxId: 2, orderId: 12, status: "DEPARTURE", deliveryCompanyName: "알 수 없는 택배", invoiceNumber: " 999 ", orderedAt: "2026-10-15T10:00:00+09:00" },
    ],
    now,
  );
  assert.deepEqual(rows.map((r) => [r.shipmentBoxId, r.statusLabel, r.courierCode, r.invoiceNumber, r.longTerm]), [[1, "배송중", "CJGLS", "123456789012", true], [2, "배송지시", null, "999", false]]);
  assert.equal(rows[0]?.vendorItemId, 501);
  assert.equal(rows[0]?.qty, 2);
  assert.equal(rows[1]?.daysSinceShip, 3, "배송지시 시각이 없으면 주문 시각으로 센다");
  assert.equal(courierCodeOf("롯데택배"), "HYUNDAI");
  assert.equal(courierCodeOf("현대택배"), "HYUNDAI");
  assert.equal(courierCodeOf(""), null);
});

test("발주서 단건 · 배송 이력 — 지금 상태 한 줄, 이력은 시각 순", () => {
  assert.deepEqual(sheetStatusOf({ shipmentBoxId: 1, status: "FINAL_DELIVERY", deliveryCompanyName: "한진택배", invoiceNumber: "1", deliveredDate: "2026-10-18" }), {
    shipmentBoxId: 1, status: "FINAL_DELIVERY", statusLabel: "배송완료", courierName: "한진택배", invoiceNumber: "1", inTransitAt: null, deliveredAt: "2026-10-18",
  });
  const ev = deliveryEventRows([{ deliveryStatus: "DELIVERING", updatedAt: "2026-10-02" }, { deliveryStatus: "DEPARTURE", deliveryStatusDesc: "출고", updatedAt: "2026-10-01" }]);
  assert.deepEqual(ev.map((e) => e.label), ["출고", "배송중"]);
});

test("회수 송장 — 반품은 반품접수일 때만, 교환은 회수 전(접수·진행)일 때만", () => {
  assert.equal(returnRowOf({ receiptId: 1, receiptStatus: "RETURNS_UNCHECKED" }).canPickup, true);
  assert.equal(returnRowOf({ receiptId: 2, receiptStatus: "VENDOR_WAREHOUSE_CONFIRM" }).canPickup, false);
  const ex = exchangeRows([
    { exchangeId: 1, exchangeStatus: "RECEIPT" },
    { exchangeId: 2, exchangeStatus: "PROGRESS", collectStatusLabel: "회수완료" },
  ]);
  assert.deepEqual(ex.map((r) => [r.exchangeId, r.canPickup]), [[1, true], [2, false]]);
});

