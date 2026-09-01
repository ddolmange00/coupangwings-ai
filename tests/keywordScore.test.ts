import assert from "node:assert/strict";
import test from "node:test";
import { keywordOpportunity } from "../lib/keywordScore.ts";

const base = {
  totalQc: 10_000,
  plAvgDepth: 7,
  compIdx: "중간",
  mobileClk: 20,
  pcClk: 5,
};

test("유행·입찰가가 없으면 확인된 근거만 재가중하고 완성도를 밝힌다", () => {
  const result = keywordOpportunity(base);
  assert.equal(result.score, 76);
  assert.deepEqual(result.evidence, { observed: 3, total: 5, label: "기초" });
  assert.match(result.note, /유행 미확인/);
  assert.match(result.note, /입찰가 미확인/);
});

test("낮은 3위 예상 입찰가는 같은 조건의 비싼 키워드보다 광고비 효율을 높인다", () => {
  const cheap = keywordOpportunity({ ...base, trendRatio: 1.1, bid1: 3_000, bid3: 900 });
  const expensive = keywordOpportunity({ ...base, trendRatio: 1.1, bid1: 18_000, bid3: 12_000 });
  assert.ok(cheap.score > expensive.score);
  assert.ok((cheap.components.adEfficiency ?? 0) > (expensive.components.adEfficiency ?? 0));
  assert.equal(cheap.evidence.label, "높음");
});

test("같은 수요·경쟁에서는 유행 배율 상승 후보를 더 높게 평가한다", () => {
  const falling = keywordOpportunity({ ...base, trendRatio: 0.5 });
  const stable = keywordOpportunity({ ...base, trendRatio: 1 });
  const breakout = keywordOpportunity({ ...base, trendRatio: 2 });

  assert.ok(falling.score < stable.score);
  assert.ok(stable.score < breakout.score);
  assert.match(breakout.note, /2\.00배/);
});

test("비정상 유행 배율은 0점으로 오인하지 않고 미확인 처리한다", () => {
  const missing = keywordOpportunity({ ...base, trendRatio: 0 });
  assert.equal(missing.score, keywordOpportunity(base).score);
  assert.match(missing.note, /유행 미확인/);
});
