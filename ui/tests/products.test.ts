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

test("등록 상태 칩 표기 · 가격 제안 묶음(같은 판정·같은 값끼리, 급한 것 먼저)", async () => {
  const { CHIP, PRICE_ACTION, groupSuggestions, pctText, filterFrom: f } = await import("../src/lib/products/labels.ts");
  assert.equal(CHIP.draft.long, "임시저장 — 승인요청 전");
  assert.equal(CHIP.rejected.tone, "neg");
  assert.equal(PRICE_ACTION.raise.tone, "warn");
  assert.equal(f("priceCheck"), "priceCheck");
  assert.equal(f("rejected"), "rejected");
  const s = (id: string | null, action: "raise" | "keep" | "match", salePrice: number, suggested: number | null, applyBlock: string | null = null) => ({
    vendorItemId: id, itemName: `옵션${id}`, salePrice, cost: 1000, costNote: "", shipping: 3000, margin: 1, marginRate: 0.05, minPrice: 9000, action, suggested, marginAfter: null, marginRateAfter: null, reasons: [], applyBlock,
  });
  const g = groupSuggestions([s("1", "keep", 9900, null), s("2", "raise", 8000, 9000), s("3", "raise", 8000, 9000), s(null, "raise", 8000, 9000, "임시저장")]);
  assert.equal(g.length, 3);
  assert.equal(g[0]?.head.action, "raise");
  assert.deepEqual(g[0]?.applicable, ["2", "3"], "같은 제안 옵션은 한 번에 바꾼다");
  assert.deepEqual(g[1]?.applicable, [], "임시저장 옵션은 바꿀 수 없다");
  assert.equal(g[2]?.head.action, "keep");
  assert.equal(pctText(0.1234), "12.3%");
  assert.equal(pctText(null), "—");
});
