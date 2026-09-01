import assert from "node:assert/strict";
import test from "node:test";
import { keywordTrendState, trendDirection } from "../lib/keywordTrend.ts";

test("12개월 추이는 ±20% 경계 밖에서만 상승·하락으로 판정한다", () => {
  assert.equal(trendDirection(1.2), "rising");
  assert.equal(trendDirection(1.19), "stable");
  assert.equal(trendDirection(0.81), "stable");
  assert.equal(trendDirection(0.8), "falling");
  assert.equal(trendDirection(null), "insufficient");
});

test("인기도와 변화 방향은 독립된 상태로 유지한다", () => {
  assert.deepEqual(keywordTrendState(30_000, 0.7), {
    direction: "falling",
    directionLabel: "하락",
    popularity: "popular",
    popularityLabel: "인기",
  });
  assert.equal(keywordTrendState(2_000, 1.5).popularityLabel, "틈새");
  assert.equal(keywordTrendState(2_000, 1.5).directionLabel, "상승");
});
