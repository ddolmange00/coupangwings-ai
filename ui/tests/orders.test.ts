import { test } from "node:test";
import assert from "node:assert/strict";
import { checkInvoice, checkReply, tabFrom } from "../src/lib/orders/labels.ts";

test("탭 · 송장번호 · 답변 검사", () => {
  assert.equal(tabFrom("inquiry"), "inquiry");
  assert.equal(tabFrom(null), "approve");
  assert.deepEqual(checkInvoice(" 1234-5678-9012 "), { ok: true, value: "123456789012" });
  assert.equal(checkInvoice("12a").ok, false);
  assert.equal(checkInvoice("123").ok, false);
  assert.equal(checkReply("  ").ok, false);
  assert.equal(checkReply("가".repeat(2001)).ok, false);
  assert.equal(checkReply("내일 출고됩니다").ok, true);
});
