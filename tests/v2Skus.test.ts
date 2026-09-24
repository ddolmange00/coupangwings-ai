import assert from "node:assert/strict";
import test from "node:test";
import { buildSkuList, competitionLabel, laneCounts, sortSkus } from "../app/api/v2/_lib/skuList.ts";
import { skuFromPath, skuVerdictOf } from "../app/api/v2/_lib/skuDetail.ts";

/** S4 #17 · S5 #18 — SKU 한 행 · 레인 · 판매 방식별 최소마진 · 제외 요약 */

const m = (no: string, patch: Record<string, unknown> = {}) => ({
  id: Number(no), matched_date: "2026-09-23", keyword: "수저통", dome_no: no, dome_market: "supply", dome_name: `상품 ${no}`, dome_price: 5000,
  deli_fee: 3000, deli_who: "C", market_source: "naver", market_name: "같은 수저통", market_price: 12000, similarity: 0.9,
  verdict: "matched", verdict_note: null, breakeven: null, margin: null, margin_rate: null, ...patch,
});

test("레인 — 최소마진 이상 / 미달 / 판매가 미확인, 판매 방식별 최소마진", () => {
  const { rows, excluded } = buildSkuList({
    matches: [m("1"), m("2", { market_price: 6000 }), m("3", { market_price: null }), m("4", { dome_market: "dome", market_price: 6400 }), m("1"), m("5", { keyword: "밖" }), m("6", { keyword: "인증" })],
    seedOf: (k) => (k === "밖" ? "꺼진시드" : k === "인증" ? "켜진시드" : null),
    activeSeeds: new Set(["켜진시드"]),
    legalBlocked: (k) => k === "인증",
    competition: { 수저통: { value: 75 } },
    starred: new Set(["수저통"]),
    drafts: new Map([["1", { id: "supply:1@x", status: "approved" as const }]]),
  });
  assert.deepEqual(excluded, { outOfFocus: 1, legal: 1 });
  assert.deepEqual(rows.map((r) => `${r.no}:${r.lane}:${r.verdict}`), ["1:pass:S급", "2:below:탈락", "3:unpriced:관찰", "4:below:탈락"]);
  assert.equal(rows[0]?.minMarginRate, 0.1);
  assert.equal(rows[3]?.minMarginRate, 0.15, "사입은 15%");
  assert.equal(rows[0]?.competition, "경쟁 치열");
  assert.equal(rows[0]?.starred, true);
  assert.equal(rows[0]?.draft?.id, "supply:1@x");
  assert.equal(rows[2]?.saleLabel, "시장가 없음");
  assert.deepEqual(laneCounts(rows), { pass: 1, below: 2, unpriced: 1 });
  const sorted = sortSkus(rows, "unit");
  assert.equal(sorted[0]?.no, "1");
  assert.equal(sorted[sorted.length - 1]?.no, "3", "모르는 값은 뒤");
  assert.equal(competitionLabel(undefined), null);
});

test("SKU 경로 · 판정", () => {
  assert.deepEqual(skuFromPath("/api/v2/sourcing/skus/dome/123"), { ok: true, origin: "dome", no: "123" });
  assert.equal((skuFromPath("/api/v2/sourcing/skus/1688/9") as { status: number }).status, 400, "해외는 overseas 경로로");
  assert.equal(skuFromPath("/api/v2/sourcing/skus/supply/abc").ok, false);
  assert.equal(skuVerdictOf({ legalBlocked: true, marginRate: 0.5, minRate: 0.1, exact: true }).verdict, "탈락");
  assert.equal(skuVerdictOf({ legalBlocked: false, marginRate: null, minRate: 0.1, exact: false }).verdict, "관찰");
  assert.equal(skuVerdictOf({ legalBlocked: false, marginRate: 0.08, minRate: 0.1, exact: true }).verdict, "탈락");
  assert.equal(skuVerdictOf({ legalBlocked: false, marginRate: 0.2, minRate: 0.1, exact: true }).verdict, "S급");
  assert.equal(skuVerdictOf({ legalBlocked: false, marginRate: 0.2, minRate: 0.1, exact: false }).verdict, "검토");
});
