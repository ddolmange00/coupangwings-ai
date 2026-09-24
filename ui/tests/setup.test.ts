import assert from "node:assert/strict";
import test from "node:test";

import type { SourcingCriteria } from "../src/lib/api/contract/setup.ts";
import { limitFrom, loosenOnce, parseSeeds, sameCriteria, scopeLine } from "../src/lib/setup/labels.ts";

const AUTO: SourcingCriteria = {
  minMarginRate: 0.1,
  minMarginRateDome: 0.15,
  cost: { min: 1000, max: 300000 },
  maxMoq: 10,
  maxInitialCapital: 300000,
  allow: { consign: true, purchase: true, overseas: false },
  evidence: "image",
  minGrade: "A",
  maxStockRisk: "보통",
  sellPricePercentile: 0.25,
};

test("저장분과 화면 값 비교 — 키 순서와 무관, 한 칸만 달라도 다르다", () => {
  const reordered = JSON.parse(JSON.stringify({ ...AUTO, allow: { overseas: false, purchase: true, consign: true } })) as SourcingCriteria;
  assert.equal(sameCriteria(AUTO, reordered), true);
  assert.equal(sameCriteria(AUTO, { ...AUTO, cost: { min: 1000, max: null } }), false);
});

test("가장 많이 막는 조건을 한 단계 푼다 — 공급사 재판매가는 풀 수 없다", () => {
  const r = loosenOnce(AUTO, { minGrade: 3, cost: 1, resale: 9 });
  assert.equal(r?.field, "minGrade");
  assert.equal(r?.next.minGrade, "B");
  assert.equal(loosenOnce(AUTO, { minMarginRate: 2 })?.next.minMarginRate, 0.05);
  assert.equal(loosenOnce(AUTO, { resale: 4 }), null);
  assert.equal(loosenOnce(AUTO, {}), null);
});

test("다음 수집 범위 — 켜진 시장만 합하고, 트리를 못 읽으면 모른다고 적는다", () => {
  const labels = ["주방", "생활", "캠핑"];
  const markets = [
    { label: "주방", note: "", midCount: 3, leafCount: 20, seedCount: 40 },
    { label: "생활", note: "", midCount: 2, leafCount: 10, seedCount: 15 },
    { label: "캠핑", note: "", midCount: 9, leafCount: 90, seedCount: 99 },
  ];
  assert.equal(scopeLine(["주방", "생활"], labels, markets, 2), "다음 수집 범위 — 시장 2/3개 · 중위 5 · 하위 30 · 시드 최대 55개(시장 간 겹침 포함) + 사용자 시드 2개");
  assert.match(scopeLine(["주방"], labels, null, 0), /모름/);
  assert.match(scopeLine([], labels, markets, 1), /켜진 시장이 없습니다/);
});

test("시드·한도 입력", () => {
  assert.deepEqual(parseSeeds(" 수저통, 도마\n수저통,, "), ["수저통", "도마"]);
  assert.equal(limitFrom(""), null);
  assert.equal(limitFrom("300,000원"), 300000);
  assert.equal(limitFrom("abc"), undefined);
  assert.equal(limitFrom("-1"), undefined);
});
