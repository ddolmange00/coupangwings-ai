import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFloor,
  combine,
  competitionScore,
  gradeByPercentile,
  gradeCategory,
  gradeKeyword,
  gradeProduct,
  productFloors,
  sourceabilityScore,
  supplyDensityScore,
  type ProductGradeInput,
} from "../lib/grade.ts";

test("경쟁강도는 상품수÷검색량이 낮을수록 높다 — 아이템스카우트 정의와 부호가 같다", () => {
  const scarce = competitionScore(500, 50_000)!; // 0.01
  const balanced = competitionScore(50_000, 50_000)!; // 1.0 — 수요=공급
  const saturated = competitionScore(5_000_000, 50_000)!; // 100

  assert.ok(scarce > balanced, "공급이 적을수록 좋아야 한다");
  assert.ok(balanced > saturated, "포화 시장은 더 낮아야 한다");
  assert.ok(Math.abs(balanced - 2 / 3) < 0.01, "경쟁강도 1(수요=공급)은 0.67 근처여야 한다");
  assert.equal(saturated, 0, "경쟁강도 100은 0점이다");

  // 검색량이 0이면 비율을 만들 수 없다 — 0으로 때우지 않는다.
  assert.equal(competitionScore(100, 0), null);
});

test("광고를 집행하지 않는 셀러는 검색량보다 공급측 성분이 무겁다", () => {
  const base = { keyword: "x", monthlyQc: 10_000, monthlyClicks: 100, supplyCount: 50 };
  const weightOf = (key: string) =>
    gradeKeyword({ ...base, productCount: 1_000 }).components.find((c) => c.key === key)!.weight;

  const supplySide = weightOf("competition") + weightOf("supplyDensity");
  assert.ok(
    supplySide > weightOf("demand"),
    `공급측(경쟁강도+경쟁사수 ${supplySide}) > 수요(${weightOf("demand")}) 여야 한다 — 1차 출처: 광고 없이 팔면 낮은 상품수가 더 중요`,
  );
});

test("미확인 성분은 0이 아니라 분모에서 빠지고 근거 비율로 공개된다", () => {
  const full = gradeKeyword({
    keyword: "주방장갑",
    monthlyQc: 10_000,
    productCount: 9_400,
    supplyCount: 260,
    monthlyClicks: 320,
    trendRatio: 1.1,
  });
  const partial = gradeKeyword({ keyword: "주방장갑", monthlyQc: 10_000, monthlyClicks: 320 });

  assert.equal(full.evidence.coverage, 1);
  assert.equal(full.evidence.label, "높음");
  assert.ok(partial.evidence.coverage < 0.5, "상품수·도매·추이가 없으면 근거 비율이 낮다");
  assert.equal(partial.evidence.label, "기초");
  // 데이터가 적다는 이유로 점수가 0에 눌리면 안 된다.
  assert.ok(partial.score > 0, "미확인을 0으로 세면 안 된다");
});

test("성인 검색어는 채점 이전에 차단되고 사유가 남는다", () => {
  const blocked = gradeKeyword({ keyword: "성인용품", monthlyQc: 90_000, adult: true });
  assert.equal(blocked.score, 0);
  assert.match(blocked.blocked ?? "", /성인 검색어/);
});

test("이슈성 검색어는 제외가 아니라 상업성 성분이 깎인다", () => {
  const common = { keyword: "말복", monthlyQc: 450_000, monthlyClicks: 500 };
  const issue = gradeKeyword({ ...common, newsShare: 0.052 });
  const product = gradeKeyword({ ...common, newsShare: 0.005 });

  const commercialOf = (s: ReturnType<typeof gradeKeyword>) =>
    s.components.find((c) => c.key === "commercial")!.value;
  assert.equal(commercialOf(issue), 0);
  assert.equal(commercialOf(product), 1);
  assert.equal(issue.blocked, null, "이슈어는 차단이 아니라 감점이다 — 목록에서 사라지면 안 된다");
  assert.ok(issue.score < product.score);
});

test("도매 매물 0건은 0점이지만 미조회는 null이다 — 둘은 다른 정보다", () => {
  assert.equal(sourceabilityScore(0), 0);
  assert.equal(sourceabilityScore(-1), null);
  assert.ok(sourceabilityScore(50)! >= 0.99);
  assert.ok(sourceabilityScore(5)! < sourceabilityScore(50)!);
});

test("절대 상품수는 100건 이하 만점, 10만건이면 0점", () => {
  assert.equal(supplyDensityScore(50), 1);
  assert.equal(supplyDensityScore(100), 1);
  assert.equal(supplyDensityScore(100_000), 0);
  assert.ok(supplyDensityScore(3_000)! > supplyDensityScore(30_000)!);
});

test("등급은 분포 백분위로 매기고 표본이 20 미만이면 만들지 않는다", () => {
  const scores = Array.from({ length: 100 }, (_, i) => i); // 0..99
  const grade = gradeByPercentile(scores);
  assert.equal(grade(99), "A"); // 상위 10%
  assert.equal(grade(80), "B"); // 상위 30%
  assert.equal(grade(50), "C"); // 상위 60%
  assert.equal(grade(10), "D");

  // 데이터가 통째로 커져도 각 등급의 양은 그대로다 — 고정 임계였다면 전부 A가 된다.
  const inflated = scores.map((s) => s * 10);
  const gradeInflated = gradeByPercentile(inflated);
  assert.equal(gradeInflated(990), "A");
  assert.equal(gradeInflated(100), "D");

  assert.equal(gradeByPercentile([1, 2, 3])(3), null, "표본이 얇으면 등급을 만들지 않는다");
});

test("절대 하한이 '나쁜 모집단의 1등'을 A로 올리는 것을 막는다", () => {
  const withFloor = applyFloor("A", [
    { ok: true, reason: "" },
    { ok: false, reason: "마진율 3% < 최소 15%" },
  ]);
  assert.equal(withFloor.grade, "D");
  assert.deepEqual(withFloor.failed, ["마진율 3% < 최소 15%"]);

  assert.equal(applyFloor("A", [{ ok: true, reason: "" }]).grade, "A");
});

test("카테고리는 합계가 아니라 기회 밀도가 주 성분이다 — 큰 분야가 자동으로 이기지 않는다", () => {
  const big = gradeCategory({
    name: "큰 분야",
    keywordScores: Array(200).fill(40),
    strongCount: 4, // 2%
    totalQc: 5_000_000,
  });
  const small = gradeCategory({
    name: "작은 분야",
    keywordScores: Array(30).fill(70),
    strongCount: 12, // 40%
    totalQc: 200_000,
  });
  assert.ok(
    small.score > big.score,
    `검색량이 25배 작아도 기회 밀도가 높으면 이겨야 한다 — 작은 ${small.score} vs 큰 ${big.score}`,
  );
});

const product = (over: Partial<ProductGradeInput> = {}): ProductGradeInput => ({
  title: "실리콘 주방장갑",
  marginRate: 0.32,
  marginAmount: 4_400,
  matchBasis: "image",
  supplierCount: 3,
  moq: 1,
  pricePosition: 0.25,
  registrationBlockers: [],
  minMarginRate: 0.15,
  ...over,
});

test("이미지 일치가 제목 유사보다 강한 근거로 채점된다", () => {
  const byImage = gradeProduct(product({ matchBasis: "image" }));
  const byTitle = gradeProduct(product({ matchBasis: "title", matchConfidence: 0.8 }));
  const unknown = gradeProduct(product({ matchBasis: null }));

  const certainty = (s: ReturnType<typeof gradeProduct>) =>
    s.components.find((c) => c.key === "certainty")!.value;
  assert.equal(certainty(byImage), 1);
  assert.ok(certainty(byTitle)! < 0.5, "제목 유사도 80%도 이미지 일치의 절반 미만이다");
  assert.equal(certainty(unknown), null, "근거가 없으면 0이 아니라 미확인이다");
});

test("가격 경쟁력은 최저가 경쟁을 피하고 중앙값 아래를 선호한다", () => {
  const at = (p: number) =>
    gradeProduct(product({ pricePosition: p })).components.find((c) => c.key === "price")!.value!;
  assert.ok(at(0.25) > at(0.0), "최저가(0%)보다 하위 25% 지점이 낫다");
  assert.ok(at(0.25) > at(0.9), "최고가 근처보다 낫다");
  assert.equal(at(0.25), 1);
});

test("등록 불가는 하드 게이트 — 마진이 아무리 좋아도 점수가 0이다", () => {
  const good = gradeProduct(product({ marginRate: 0.6 }));
  const cannotList = gradeProduct(
    product({ marginRate: 0.6, registrationBlockers: ["공급사가 이미지 외부 사용을 허용하지 않음"] }),
  );
  assert.ok(good.score > 0);
  assert.equal(cannotList.score, 0);
  assert.match(cannotList.blocked ?? "", /등록 불가/);
});

test("상품 하한 — 매입처 0곳과 마진 미달은 등급과 무관하게 탈락한다", () => {
  assert.deepEqual(productFloors(product()).filter((f) => !f.ok), []);

  const noSupplier = productFloors(product({ supplierCount: 0 }));
  assert.ok(noSupplier.some((f) => !f.ok && f.reason.includes("매입처")));

  const thin = productFloors(product({ marginRate: 0.03 }));
  assert.ok(thin.some((f) => !f.ok && f.reason.includes("최소")));
});

test("모든 성분이 원본 수치·출처·산출식을 함께 낸다 — 왜 이 등급인지 화면이 설명할 수 있어야 한다", () => {
  for (const scored of [
    gradeKeyword({ keyword: "주방장갑", monthlyQc: 8_200, productCount: 9_400, supplyCount: 260, monthlyClicks: 320, trendRatio: 1.1 }),
    gradeCategory({ name: "생활", keywordScores: [50, 60], strongCount: 1, totalQc: 10_000 }),
    gradeProduct(product()),
  ]) {
    for (const c of scored.components) {
      assert.ok(c.raw.length > 0, `${c.key}: 원본 수치가 비었다`);
      assert.ok(c.source.length > 0, `${c.key}: 출처가 비었다`);
      assert.ok(c.formula.length > 0, `${c.key}: 산출식이 비었다`);
    }
  }
});

test("combine 은 가중치 합이 달라도 0~100 안에 머문다", () => {
  const all = combine([
    { key: "a", label: "a", value: 1, weight: 30, raw: "-", source: "-", formula: "-" },
    { key: "b", label: "b", value: 1, weight: 70, raw: "-", source: "-", formula: "-" },
  ]);
  assert.equal(all.score, 100);

  const half = combine([
    { key: "a", label: "a", value: 1, weight: 30, raw: "-", source: "-", formula: "-" },
    { key: "b", label: "b", value: null, weight: 70, raw: "-", source: "-", formula: "-" },
  ]);
  assert.equal(half.score, 100, "확인된 성분만 만점이면 100 — 미확인이 점수를 깎지 않는다");
  assert.ok(Math.abs(half.evidence.coverage - 0.3) < 1e-9);
});
