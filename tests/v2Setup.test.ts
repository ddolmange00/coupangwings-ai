import assert from "node:assert/strict";
import test from "node:test";

import { collectRunRows, criteriaParam, parseMarketsSave, trialOf } from "../app/api/v2/_lib/setup.ts";
import { AUTO_CRITERIA } from "../lib/criteria.ts";
import type { ProductCandidate } from "../lib/productResolve.ts";

function candidate(over: Partial<ProductCandidate> = {}): ProductCandidate {
  return {
    id: "supply:1",
    title: "테스트 상품",
    origin: "supply",
    quadrant: "confirmed",
    supply: { no: "1", price: 5_000, moq: 1, shipFee: 3_000, shipBearer: "P", url: "u" },
    sale: {
      source: "danawa_live", title: "시장 상품", price: 15_000, url: null,
      similarity: 0.95, basis: "image", confidence: "same", via: "live", ratio: 3,
      imageMatch: { distance: 1, verdict: "same", reason: null },
      rating: null, reviewCount: null, mall: null, shippingFee: null, linkKind: null, priceEvidence: "unknown" as const,
    },
    band: null, competition: null, suggested: null, overseas: [],
    margin: { rate: 0.4, amount: 6_000, breakEven: 9_000, effectiveFeeRate: 0.1518 },
    score: 90, grade: "A", action: "우선 검토",
    scored: { score: 90, blocked: null, components: [], evidence: { observed: 4, total: 4, coverage: 1 } },
    missing: [],
    ...over,
  } as ProductCandidate;
}

test("조건 시험 — 통과 N/전체 · 막는 조건 건수 · 풀면 +N · 통과가 먼저", () => {
  const rows = [
    candidate({ id: "supply:1" }),
    candidate({ id: "supply:2", margin: { rate: 0.05, amount: 500, breakEven: 9_000, effectiveFeeRate: 0.15 } }),
    candidate({ id: "supply:3", supply: { no: "3", price: 500_000, moq: 1, shipFee: 0, shipBearer: "P", url: "u" } }),
    candidate({ id: "supply:4", grade: "C", margin: { rate: 0.05, amount: 500, breakEven: 9_000, effectiveFeeRate: 0.15 } }),
  ];
  const t = trialOf(rows, AUTO_CRITERIA);
  assert.equal(t.total, 4);
  assert.equal(t.passed, 1);
  assert.equal(t.rows[0]?.id, "supply:1", "통과가 맨 앞");
  assert.equal(t.blockedBy.minMarginRate, 2);
  assert.equal(t.blockedBy.cost, 1);
  assert.equal(t.gains.cost, 1, "매입가만 풀면 3번이 통과");
  assert.equal(t.gains.minMarginRate, 1, "마진만 풀면 2번만(4번은 등급에도 걸린다)");
  assert.ok(t.rows.find((r) => r.id === "supply:2")?.failures.some((f) => f.field === "minMarginRate"));
  assert.equal(t.avgMarginRate, 0.4);
  assert.equal(t.rows[0]?.mode, "위탁");
});

test("criteria 쿼리 — 없음 null · 깨짐 undefined(400) · JSON 이면 그대로", () => {
  assert.equal(criteriaParam(null), null);
  assert.equal(criteriaParam("{oops"), undefined);
  assert.deepEqual(criteriaParam('{"minMarginRate":0.2}'), { minMarginRate: 0.2 });
});

test("수집 시장 저장 — 모르는 시장 거절 · 시드 20개 상한 · 분류 한도 범위 · 빈 본문 거절", () => {
  const labels = ["주방", "생활"];
  assert.deepEqual(parseMarketsSave({ focus: [" 주방 ", "주방"] }, labels), { ok: true, req: { focus: ["주방"] } });
  const bad = parseMarketsSave({ focus: ["주방", "무기"] }, labels);
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.reason, /무기/);
  assert.equal(parseMarketsSave({ seeds: Array.from({ length: 21 }, (_, i) => `s${i}`) }, labels).ok, false);
  assert.equal(parseMarketsSave({ classifyLimit: 0 }, labels).ok, false);
  assert.deepEqual(parseMarketsSave({ classifyLimit: 250.4 }, labels), { ok: true, req: { classifyLimit: 250 } });
  assert.equal(parseMarketsSave({}, labels).ok, false);
  assert.deepEqual(parseMarketsSave({ focus: [] }, labels), { ok: true, req: { focus: [] } }, "0개도 저장은 된다(화면이 경고 1줄)");
});

test("수집 이력 — 모르는 단계는 원문 그대로", () => {
  const rows = collectRunRows([
    { run_id: 2, tier: "sourcing", snapshot_date: "2026-09-24", seeds_total: 18, seeds_ok: 15, seeds_failed: 3, rows_written: 2, finished_at: null },
    { run_id: 1, tier: "weird", snapshot_date: "2026-09-23", seeds_total: 1, seeds_ok: 1, seeds_failed: 0, rows_written: 9, finished_at: "x" },
  ]);
  assert.equal(rows[0]?.tierLabel, "매일 소싱");
  assert.equal(rows[1]?.tierLabel, "weird");
});
