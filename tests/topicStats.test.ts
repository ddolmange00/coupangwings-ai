import assert from "node:assert/strict";
import test from "node:test";
import {
  competitionLabel,
  portfolioVerdict,
  sparklinePoints,
} from "../lib/topicStats.ts";

test("스파크라인은 스냅샷이 2개 미만이면 선을 그리지 않는다", () => {
  assert.equal(sparklinePoints([100]), null);
  const points = sparklinePoints([100, 150, 120]);
  assert.ok(points?.includes(","));
});

test("포트폴리오 집중도 — 한 주제가 임계를 넘으면 경고한다", () => {
  const concentrated = portfolioVerdict(
    [
      { topic: "생활용품", n: 5 },
      { topic: "주방용품", n: 2 },
      { topic: "반려동물용품", n: 1 },
    ],
    0.6,
  );
  assert.equal(concentrated.total, 8);
  assert.match(concentrated.warning ?? "", /생활용품/);

  const balanced = portfolioVerdict([
    { topic: "생활용품", n: 3 },
    { topic: "주방용품", n: 3 },
  ]);
  assert.equal(balanced.warning, null);
  assert.equal(portfolioVerdict([]).total, 0);
});

test("경쟁 강도 라벨 컷오프", () => {
  assert.equal(competitionLabel(80), "경쟁 치열");
  assert.equal(competitionLabel(50), "경쟁 보통");
  assert.equal(competitionLabel(10), "경쟁 여유");
});
