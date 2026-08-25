import assert from "node:assert/strict";
import test from "node:test";
import {
  adScenarios,
  bidLadder,
  combineDevices,
  keywordMerit,
} from "../lib/adCost.ts";
import type { PerformanceRow } from "../lib/naver.ts";

const perf: PerformanceRow[] = [
  // 실측(2026-08-25, 텀블러)과 같은 모양 — bid 1000
  { device: "pc", bid: 1000, clicks: 40, impressions: 4_974, cost: 32_395 },
  { device: "mobile", bid: 1000, clicks: 966, impressions: 43_586, cost: 784_655 },
  // 입찰 미달 — 클릭 0 (실측: PC 500원)
  { device: "pc", bid: 500, clicks: 0, impressions: 0, cost: 0 },
  { device: "mobile", bid: 500, clicks: 0, impressions: 0, cost: 0 },
];

test("combineDevices는 PC+모바일을 입찰가별로 합산한다", () => {
  const rows = combineDevices(perf);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((r) => r.bid),
    [500, 1000],
  );
  const b1000 = rows.find((r) => r.bid === 1000)!;
  assert.equal(b1000.clicks, 1_006);
  assert.equal(b1000.cost, 817_050);
});

test("adScenarios — 실효CPC·주당 광고비·광고포함 순익을 계산한다", () => {
  const rows = combineDevices(perf);
  const scenarios = adScenarios(rows, { sellPrice: 20_000, baseMargin: 5_000, cvr: 0.02 });

  const low = scenarios.find((s) => s.bid === 500)!;
  assert.equal(low.effectiveCpc, null);
  assert.match(low.note, /입찰가 미달/);

  const s = scenarios.find((x) => x.bid === 1000)!;
  const cpc = 817_050 / 1_006;
  assert.equal(s.effectiveCpc, Math.round(cpc));
  // 주당 광고비 = CPC ÷ CVR(2%)
  assert.equal(s.adCostPerOrder, Math.round(cpc / 0.02));
  // 광고포함 순익 = 무광고 마진 − 주당 광고비 (음수면 음수로 — 좋은 소식을 지어내지 않는다)
  assert.equal(s.netProfit, Math.round(5_000 - cpc / 0.02));
  assert.ok(s.netProfit! < 0, "이 시세에선 적자가 나야 정상이다");
  // 매출 대비 광고비율 = CPC ÷ (판매가×CVR)
  assert.equal(s.adRateOfRevenue, Number((cpc / (20_000 * 0.02)).toFixed(4)));
});

test("CVR이 없으면 계산하지 않고 '가정 필요'로 말한다", () => {
  const scenarios = adScenarios(combineDevices(perf).slice(-1), {
    sellPrice: 20_000,
    baseMargin: 5_000,
    cvr: 0,
  });
  assert.equal(scenarios[0].effectiveCpc != null, true);
  assert.equal(scenarios[0].adCostPerOrder, null);
  assert.match(scenarios[0].note, /전환율 가정 필요/);
});

test("bidLadder — 1위 평균입찰가의 0.5/1/2배, 하한 70원", () => {
  assert.deepEqual(bidLadder(12_870), [6_440, 12_870, 25_740]);
  assert.deepEqual(bidLadder(null), [1000, 3000, 8000]);
  assert.deepEqual(bidLadder(50), [70, 70, 100]);
});

test("키워드 메리트: 수요 충분 + 경쟁 여유 + 광고비율 10% 이하 = 숨은 꿀", () => {
  const v = keywordMerit({
    totalQc: 12_000,
    plAvgDepth: 5,
    compIdx: "중간",
    bestAdRate: 0.07,
    adCostPerOrder: 2_000,
    baseMargin: 8_000,
  });
  assert.equal(v.grade, "숨은 꿀");
});

test("키워드 메리트: 건당 광고비가 마진을 넘으면 비추", () => {
  const v = keywordMerit({
    totalQc: 60_000,
    plAvgDepth: 10,
    compIdx: "높음",
    bestAdRate: 0.509,
    adCostPerOrder: 50_000,
    baseMargin: 10_000,
  });
  assert.equal(v.grade, "비추");
});

test("키워드 메리트: 시장가 미확정이면 지어내지 않고 판정 보류", () => {
  const v = keywordMerit({
    totalQc: 8_000,
    plAvgDepth: 7,
    compIdx: "중간",
    bestAdRate: null,
    adCostPerOrder: null,
    baseMargin: null,
  });
  assert.equal(v.grade, "판정 보류");
});

test("키워드 메리트: 수요 미달은 비추", () => {
  const v = keywordMerit({
    totalQc: 900,
    plAvgDepth: 3,
    compIdx: "낮음",
    bestAdRate: 0.05,
    adCostPerOrder: 500,
    baseMargin: 5_000,
  });
  assert.equal(v.grade, "비추");
});
