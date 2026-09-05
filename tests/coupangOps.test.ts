import assert from "node:assert/strict";
import test from "node:test";

import {
  approveReturn,
  changeItemPrice,
  changeItemQuantity,
  COURIER_CODES,
  replyInquiry,
  uploadInvoice,
} from "../lib/coupangOps.ts";

/**
 * 🔴 쿠팡 쓰기 호출은 되돌릴 수 없어 테스트에서 실제로 부르지 않는다.
 *    여기서는 **네트워크에 닿기 전에 막아야 하는 입력 검증**만 확인한다 — 잘못된 값이 실계정에 나가는 것을 막는 게이트다.
 *    env() 는 .env 파일 mtime 기준으로 캐시하므로(lib/env.ts) 첫 호출 **전에** vendorId 를 프로세스 환경에 심는다.
 */
process.env.COUPANG_VENDOR_ID = "A00000000";

test("택배사 코드표는 공식 문서 10곳이고 코드가 겹치지 않는다", () => {
  assert.equal(COURIER_CODES.length, 10);
  assert.equal(new Set(COURIER_CODES.map((c) => c.code)).size, 10);
  assert.ok(COURIER_CODES.some((c) => c.code === "CJGLS" && c.name === "CJ대한통운"));
  assert.ok(COURIER_CODES.some((c) => c.code === "HYUNDAI" && c.name === "롯데택배"), "롯데택배 코드는 HYUNDAI 다(공식 표)");
});

test("송장 업로드 — 택배사 코드·송장 자릿수는 호출 전에 막힌다", async () => {
  const courier = await uploadInvoice({ shipmentBoxId: 1, orderId: 2, vendorItemId: 3, deliveryCompanyCode: "LOTTE", invoiceNumber: "123456789012" });
  assert.equal(courier.ok, false);
  if (!courier.ok) assert.match(courier.reason, /택배사 코드가 공식 표에 없습니다/);
  const digits = await uploadInvoice({ shipmentBoxId: 1, orderId: 2, vendorItemId: 3, deliveryCompanyCode: "CJGLS", invoiceNumber: "12-34" });
  assert.equal(digits.ok, false);
  if (!digits.ok) assert.match(digits.reason, /8~16자리/);
});

test("가격은 10원 단위만, 재고는 0 이상 정수만 — 그 밖은 호출 전에 거부한다", async () => {
  const one = await changeItemPrice(1, 12_345);
  assert.equal(one.ok, false);
  if (!one.ok) assert.match(one.reason, /10원 단위/);
  const zero = await changeItemPrice(1, 0);
  assert.equal(zero.ok, false);
  const neg = await changeItemQuantity(1, -1);
  assert.equal(neg.ok, false);
  const frac = await changeItemQuantity(1, 1.5);
  assert.equal(frac.ok, false);
});

test("문의 답변·반품 승인 — 빈 내용·replyBy 없음·수량 0 은 나가지 않는다", async () => {
  const empty = await replyInquiry(1, "   ", "wingid");
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.reason, /비어/);
  const noReplyBy = await replyInquiry(1, "답변", "");
  assert.equal(noReplyBy.ok, false);
  if (!noReplyBy.ok) assert.match(noReplyBy.reason, /replyBy/);
  const zero = await approveReturn(10, 0);
  assert.equal(zero.ok, false);
  if (!zero.ok) assert.match(zero.reason, /1 이상/);
});
