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

test("방식 탭 — 주소 값 검사 · 방식 모름 탭은 있을 때만 · 모르는 방식은 국내로 치지 않는다", async () => {
  const { modeTabFrom, modeTabsShown, modeText } = await import("../src/lib/products/labels.ts");
  assert.equal(modeTabFrom("overseas_stock"), "overseas_stock");
  assert.equal(modeTabFrom("nope"), "all");
  assert.equal(modeTabFrom(null), "all");
  const counts = { all: 3, domestic: 1, overseas_proxy: 1, overseas_stock: 1, unknown: 0 };
  assert.deepEqual(modeTabsShown(counts, "all").map((t) => t.id), ["all", "domestic", "overseas_proxy", "overseas_stock"]);
  assert.equal(modeTabsShown({ ...counts, unknown: 2 }, "all").at(-1)?.id, "unknown");
  assert.equal(modeTabsShown(counts, "unknown").at(-1)?.id, "unknown", "지금 고른 탭은 0건이어도 보인다");
  assert.equal(modeText(null), "방식 모름");
  assert.equal(modeText("overseas_proxy"), "해외 구매대행");
});
