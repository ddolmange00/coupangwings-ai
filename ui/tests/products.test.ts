import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPrice, checkQuantity, filterFrom, registrationText, statusTone } from "../src/lib/products/labels.ts";

test("판매가 — 10원 단위, 50% 넘으면 강제 체크 필요", () => {
  assert.deepEqual(checkPrice("12,000", 10000), { ok: true, price: 12000, ratio: 0.2, needsForce: false });
  assert.equal((checkPrice("4000", 10000) as { needsForce: boolean }).needsForce, true);
  assert.equal(checkPrice("12005", 10000).ok, false);
  assert.equal(checkPrice("", 10000).ok, false);
  assert.equal((checkPrice("15000", null) as { needsForce: boolean }).needsForce, false);
});

test("재고 · 필터 · 등록 경로 · 상태 모양", () => {
  assert.deepEqual(checkQuantity("0"), { ok: true, quantity: 0 });
  assert.equal(checkQuantity("-1").ok, false);
  assert.equal(filterFrom("alert"), "alert");
  assert.equal(filterFrom("x"), "all");
  assert.equal(registrationText({ via: "app", by: "민수", at: null, draftId: null }), "이 앱 · 민수");
  assert.equal(registrationText({ via: "external", by: null, at: null, draftId: null }), "외부 등록");
  assert.equal(statusTone("승인반려"), "neg");
  assert.equal(statusTone("승인대기"), "pend");
  assert.equal(statusTone("승인완료"), "ok");
  assert.equal(statusTone(null), "neutral");
});
