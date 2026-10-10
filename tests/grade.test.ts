import test from "node:test";
import assert from "node:assert/strict";
import {
  ANCHORS,
  adDensityScore,
  applyFloor,
  bidHeatScore,
  combine,
  competitionScore,
  salesProofScore,
  gradeByPercentile,
  gradeCategory,
  gradeKeyword,
  gradeProduct,
  percentileOf,
  priceLevelScore,
  productFloors,
  SIGNAL_WEIGHTS,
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

test("광고를 집행하지 않는 셀러는 검색량보다 공급·경쟁측 성분이 무겁다", () => {
  const weightOf = (key: string) =>
    gradeKeyword({ keyword: "x", monthlyQc: 10_000, monthlyClicks: 100, supplyCount: 50, productCount: 1_000 })
      .components.find((c) => c.key === key)!.weight;

  const supplySide = weightOf("adDensity") + weightOf("bidHeat") + weightOf("competition");
  assert.ok(
    supplySide > weightOf("demand"),
    `경쟁측(밀도+과열+상품수 ${supplySide}) > 수요(${weightOf("demand")}) 여야 한다 — 1차 출처: 광고 없이 팔면 공급측이 더 중요`,
  );
});

test("광고 깊이는 비상업 배제용 — 하위 5%만 감점하고 그 위는 평평하다", () => {
  // 실측(2026-09-02, 5,917건): 깊이 8 이 46.5% · 10 이 35.2% 로 82%가 두 값에 몰려 변별력이 없다.
  // p05 가 이미 4 이므로 그 아래(광고주가 거의 없음 = 아무도 돈이 안 된다고 판단)만 감점한다.
  assert.ok(adDensityScore(0)! < adDensityScore(4)!, "광고주 0은 경쟁 없음이 아니라 수익성 미확인이다");
  assert.equal(adDensityScore(4), 1);
  assert.equal(adDensityScore(8), 1, "82%가 몰린 구간을 서로 다르게 채점해봐야 잡음이다");
  assert.equal(adDensityScore(10), 1);
  assert.equal(adDensityScore(null), null);
});

test("입찰가는 실측 분포 백분위 — 단조 증가다", () => {
  // 광고를 집행하지 않으므로 입찰가는 비용이 아니라 "그 키워드에서 돈이 도는 정도"의 증언이다.
  // 과열 페널티는 성과 라벨로 불리함이 확인된 뒤에 넣는다(지금 넣으면 근거 없는 감점).
  const p05 = bidHeatScore(180)!, median = bidHeatScore(1_000)!, p95 = bidHeatScore(7_312)!;
  assert.ok(Math.abs(p05 - 0.05) < 0.01, `p05 앵커(180원)는 0.05 근처여야 한다 — ${p05}`);
  assert.ok(Math.abs(median - 0.5) < 0.01, `중앙(1,000원)은 0.5 근처여야 한다 — ${median}`);
  assert.ok(Math.abs(p95 - 0.95) < 0.01, `p95(7,312원)는 0.95 근처여야 한다 — ${p95}`);
  assert.ok(median > p05 && p95 > median, "단조 증가");
  assert.equal(bidHeatScore(0), null);
});

test("정규화 앵커는 실측 백분위를 그대로 재현한다", () => {
  // 앵커가 흐트러지면 모든 점수가 조용히 어긋난다 — 값 자체를 고정한다.
  assert.equal(percentileOf(ANCHORS.monthlyQc, 1_310), 0.5, "월검색 중앙 1,310회");
  assert.equal(percentileOf(ANCHORS.monthlyQc, 13_502), 0.95, "월검색 p95 13,502회");
  assert.equal(percentileOf(ANCHORS.bid, 570), 0.25, "입찰가 p25 570원");
  // 범위 밖은 양끝으로 잘린다.
  assert.equal(percentileOf(ANCHORS.monthlyQc, 10), 0);
  assert.equal(percentileOf(ANCHORS.monthlyQc, 9_999_999), 1);
  // 앵커 사이는 선형보간.
  const mid = percentileOf(ANCHORS.bid, (570 + 1_000) / 2);
  assert.ok(mid > 0.25 && mid < 0.5, `p25~p50 사이여야 한다 — ${mid}`);
});

test("경쟁·수익 축의 가중이 실측 변별력을 따른다", () => {
  const w = (key: string) =>
    gradeKeyword({ keyword: "x", monthlyQc: 10_000, adDepth: 8, bid: 1_000, supplyCount: 50, monthlyClicks: 20 })
      .components.find((c) => c.key === key)!.weight;
  // 입찰가는 33배 폭 · 깊이는 1.3배 폭(82%가 두 값에 몰림) — 가중이 그 차이를 반영해야 한다.
  assert.ok(w("bidHeat") > w("adDensity") * 3, `입찰가 ${w("bidHeat")} vs 깊이 ${w("adDensity")}`);
  // 백테스트(2026-10-01): 판매 증가와 검색량 −0.02 · 입찰가 +0.29~0.51 · 시장 리뷰 누적 +0.73 — 판매를 맞힌 축이 검색량보다 무겁다.
  assert.ok(w("bidHeat") > w("demand") && w("salesProof") > w("demand"), `입찰가 ${w("bidHeat")} · 판매 흔적 ${w("salesProof")} vs 수요 ${w("demand")}`);
});

test("소싱 대상 아님으로 분류된 키워드는 채점 전에 차단된다", () => {
  const blocked = gradeKeyword({ keyword: "추석", monthlyQc: 454_200, adDepth: 3, sourcingFit: false });
  assert.equal(blocked.score, 0);
  assert.match(blocked.blocked ?? "", /소싱 대상 아님/);

  // 미분류(null)는 차단하지 않는다 — 판정이 없는 것과 부적합은 다르다.
  assert.equal(gradeKeyword({ keyword: "주방장갑", monthlyQc: 8_200, sourcingFit: null }).blocked, null);
});

test("미확인 성분은 0이 아니라 분모에서 빠지고 근거 비율로 공개된다", () => {
  const full = gradeKeyword({
    keyword: "주방장갑",
    monthlyQc: 10_000,
    adDepth: 4,
    bid: 1_800,
    productCount: 9_400,
    supplyCount: 260,
    monthlyClicks: 320,
    trendRatio: 1.1,
    reviewMedian: 120,
    marketMedianPrice: 15_000,
    signals: {
      salesVelocity: { score: 0.6, evidence: "상위 상품 5개 리뷰 주 +30건(중앙)" },
      overheat: { score: 0.4, evidence: "상위 3개 상품이 리뷰의 80%" },
      supplyStability: { score: 1, evidence: "도매 매물 30→31건" },
    },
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

test("뉴스 비중 임계는 실측 상품군을 통과시킨다 — 과차단보다 과통과", () => {
  // 라이브 상위 20건 실측(2026-09-02). 임계 1.5% 로는 닭가슴살·커블체어가 걸렸다.
  const commercial = (newsShare: number) =>
    gradeKeyword({ keyword: "x", monthlyQc: 50_000, monthlyClicks: 100, newsShare }).components.find(
      (c) => c.key === "commercial",
    )!.value;

  for (const [name, share] of [["베개", 0.0109], ["커블체어", 0.0133], ["키보드", 0.0145], ["닭가슴살", 0.0158]] as const) {
    assert.equal(commercial(share), 1, `${name}(${(share * 100).toFixed(2)}%)은 상품이라 통과해야 한다`);
  }
  for (const [name, share] of [["사우나", 0.0215], ["밴드", 0.0333], ["동물병원", 0.0412], ["추석", 0.1112]] as const) {
    assert.equal(commercial(share), 0, `${name}(${(share * 100).toFixed(2)}%)은 이슈·서비스라 걸려야 한다`);
  }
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
  inventory: null,
  returnShippingFee: null,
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

const stabilityOf = (over: Partial<ProductGradeInput>) =>
  gradeProduct(product(over)).components.find((c) => c.key === "stability")!;

test("매입 안정성 — 목록 단계(재고·반품 모름)는 0 이 아니라 평균에서 뺀다", () => {
  // 공급처 3곳(1) · MOQ 1(1) 만 확인됐으면 1 이다. 모르는 재고를 0 으로 넣으면 2/3 으로 깎인다.
  const listStage = stabilityOf({ inventory: null, returnShippingFee: null });
  assert.equal(listStage.value, 1);
  assert.match(listStage.raw, /재고 미확인/);
  assert.match(listStage.raw, /반품비 미확인/);
  assert.equal(gradeProduct(product({ inventory: null })).blocked, null, "모름은 품절이 아니다");
});

test("매입 안정성 — 재고가 적을수록 낮고, 곡선이 가정값임을 밝힌다", () => {
  const thin = stabilityOf({ inventory: 5 });
  const ample = stabilityOf({ inventory: 500 });
  assert.ok(thin.value! < ample.value!, `재고 5개(${thin.value}) < 재고 500개(${ample.value})`);
  assert.equal(ample.value, 1, "200개 이상이면 재고 충분도 만점");
  // 공급처 1 · MOQ 1 · 재고 log10(5)/log10(200)
  assert.ok(Math.abs(thin.value! - (2 + Math.log10(5) / Math.log10(200)) / 3) < 1e-9);
  assert.match(thin.raw, /재고 5개/);
  assert.match(thin.formula, /\[가정\] 재고 충분도/);
});

test("재고 0 은 등록 게이트다 — 품절 취소는 위탁의 최대 사고다", () => {
  const soldOut = gradeProduct(product({ marginRate: 0.6, inventory: 0 }));
  assert.equal(soldOut.score, 0);
  assert.match(soldOut.blocked ?? "", /공급사 재고 0 — 품절/);
  assert.ok(
    productFloors(product({ inventory: 0 })).some((f) => !f.ok && /공급사 재고 0 — 품절/.test(f.reason)),
    "하한도 같은 게이트를 본다",
  );
});

test("매입 안정성 — 반품 1건이 개당 이익 몇 건을 지우는지로 반품 부담을 본다", () => {
  // 개당 이익 1,000원 · 반품배송비 5,000원 → 반품 1건 = 이익 5건 → [가정] 반품률 10% 면 이익의 절반이 사라진다.
  const heavy = stabilityOf({ marginAmount: 1_000, returnShippingFee: 5_000 });
  const free = stabilityOf({ marginAmount: 1_000, returnShippingFee: 0 });
  assert.match(heavy.raw, /반품 1건 = 이익 5\.0건/);
  assert.ok(Math.abs(heavy.value! - (1 + 1 + 0.5) / 3) < 1e-9, `실제 ${heavy.value}`);
  assert.equal(free.value, 1);
  assert.match(heavy.formula, /\[가정\] 반품 부담/);

  const loss = stabilityOf({ marginAmount: -500, returnShippingFee: 3_000 });
  assert.ok(Math.abs(loss.value! - 2 / 3) < 1e-9, "개당 이익이 없으면 반품비를 메울 수 없다 — 0점");
  assert.match(loss.raw, /메울 수 없음/);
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

test("서비스·용역 검색어는 상품 명사가 들어 있어도 차단된다", () => {
  // 실사고(2026-09-02): "티셔츠주문제작"이 cat1=의류·sourcing_fit=1 로 상품 판정을 받아
  // A등급 93점 상위에 올라왔다. LLM 이 "티셔츠"에 끌린 것이다 — 규칙을 앞에 세운다.
  for (const kw of ["티셔츠주문제작", "키링제작", "사원증제작", "거북이분양", "임플란트치료", "미용사자격증"]) {
    const s = gradeKeyword({ keyword: kw, monthlyQc: 18_620, adDepth: 8, bid: 20_310, sourcingFit: true });
    assert.equal(s.score, 0, `${kw} 는 서비스라 차단돼야 한다`);
    assert.match(s.blocked ?? "", /서비스·용역/);
  }
});

test("정보 탐색형 어미는 서비스와 다른 사유로 차단된다", () => {
  const s = gradeKeyword({ keyword: "올리브유추천", monthlyQc: 5_770, adDepth: 8, bid: 1_000 });
  assert.equal(s.score, 0);
  assert.match(s.blocked ?? "", /정보 탐색형/);
  assert.doesNotMatch(s.blocked ?? "", /서비스/, "사유가 뭉뚱그려지면 안 된다");
});

test("서비스는 '제작' 계열만이 아니다 — 빌리고·달아주고·치워주는 것도 전부", () => {
  // §3-K: "키링제작"은 예시일 뿐 경계가 아니다. 같은 뿌리(= 상품이 아니라 누가 해주는 일)를
  // 전수 스캔하니 383,804개 중 11,880개(3.1%)가 규칙만으로 판정되는데 게이트를 통과했다.
  // 실측 사례: 강아지산소방대여가 B등급 75점으로 분야 랭킹 상위에 올라왔다.
  for (const kw of [
    "강아지산소방대여", "정수기렌탈", "캠핑카렌트", "세면대설치", "양변기교체",
    "욕실공사", "화장실청소", "패딩지퍼수선", "마루철거", "구스이불세탁",
    "국제이사", "식자재납품", "화환예약", "치과상담", "네일디자인",
    "골프레슨", "원데이클래스", "곤충체험", "무인매장창업", "떡볶이가맹",
    "소방시설점검", "수질검사", "미용사필기시험", "정기배송", "옷리폼",
  ]) {
    const s = gradeKeyword({ keyword: kw, monthlyQc: 18_620, adDepth: 8, bid: 20_310, sourcingFit: true });
    assert.equal(s.score, 0, `${kw} 는 서비스라 차단돼야 한다`);
    assert.match(s.blocked ?? "", /서비스·용역/);
  }
});

test("장소 검색어는 서비스와 다른 사유로 차단된다", () => {
  // 코엑스전시회 37,740회·곤충박물관 23,720회 — 검색량이 커서 규칙이 없으면 상위로 올라온다.
  for (const kw of ["코엑스전시회", "곤충박물관", "장난감매장", "유기견센터", "김해캠핑장", "가구대리점", "소품샵"]) {
    const s = gradeKeyword({ keyword: kw, monthlyQc: 37_740, adDepth: 8, bid: 5_000, sourcingFit: true });
    assert.equal(s.score, 0, `${kw} 는 장소라 차단돼야 한다`);
    assert.match(s.blocked ?? "", /장소 검색어/);
    assert.doesNotMatch(s.blocked ?? "", /서비스/, "사유가 뭉뚱그려지면 안 된다");
  }
});

test("접미사 규칙이 진짜 상품을 잡아채지 않는다 — 과차단 확인", () => {
  // 접미사 매칭이라 단어 중간에 들어간 것은 걸리지 않는다.
  // 🔴 메모리폼은 '리폼'으로 끝난다 — 게이트를 넓힐 때 실측 4,020회짜리 진짜 상품이
  //    옷리폼과 함께 걸렸다. 접미사를 늘릴 때마다 이 방향의 충돌을 먼저 확인한다.
  for (const kw of [
    "보냉가방", "여행용가방", "종합비타민", "고압세척기", "지퍼백", "온습도계", "베개", "무릎보호대",
    "메모리폼", "경추베개메모리폼", "쿨젤메모리폼", "클렌징폼", "청소기", "가습기",
    // 접미사가 상품과 겹쳐 일부러 규칙에 넣지 않은 것들 — 넣는 순간 이 줄이 깨진다.
    "물호스연장", "수도꼭지연장", "LG퓨리케어", "구강케어", "치실", "사료보관",
  ]) {
    const s = gradeKeyword({ keyword: kw, monthlyQc: 20_000, adDepth: 8, bid: 2_000 });
    assert.equal(s.blocked, null, `${kw} 는 상품인데 차단됐다`);
    assert.ok(s.score > 0);
  }
});

test("판매 흔적 — 상위 상품 리뷰가 쌓인 시장일수록 높고(백테스트 2026-10-01: 판매 증가와 +0.73), 모르면 null 이다", () => {
  assert.equal(salesProofScore(0), 0);
  assert.ok(Math.abs(salesProofScore(1_461)! - 0.5) < 0.001, "실측 중앙값은 0.5");
  assert.ok(salesProofScore(6_304)! >= 0.9);
  assert.equal(salesProofScore(100_000), 1);
  assert.equal(salesProofScore(null), null);
  assert.equal(salesProofScore(-1), null);
});

test("가격대 — 3천원 미만은 남는 게 없고 1만~6만원이 만점, 30만원 위는 자본·반품 부담", () => {
  assert.equal(priceLevelScore(1_500), 0);
  assert.ok(priceLevelScore(6_500)! > 0 && priceLevelScore(6_500)! < 1);
  assert.equal(priceLevelScore(25_000), 1);
  assert.ok(priceLevelScore(150_000)! < 1 && priceLevelScore(150_000)! > 0.3);
  assert.equal(priceLevelScore(500_000), 0.2);
  assert.equal(priceLevelScore(null), null);
  assert.equal(priceLevelScore(0), null);
});

test("새 축이 없으면 점수가 변하지 않는다 — 미확인은 분모에서 빠진다", () => {
  const base = gradeKeyword({ keyword: "캠핑의자", monthlyQc: 20_000, adDepth: 8, bid: 2_000, monthlyClicks: 50 });
  const same = gradeKeyword({ keyword: "캠핑의자", monthlyQc: 20_000, adDepth: 8, bid: 2_000, monthlyClicks: 50, reviewMedian: null, marketMedianPrice: null });
  assert.equal(base.score, same.score);
  const selling = gradeKeyword({ keyword: "캠핑의자", monthlyQc: 20_000, adDepth: 8, bid: 2_000, monthlyClicks: 50, reviewMedian: 5_000, marketMedianPrice: 25_000 });
  const unproven = gradeKeyword({ keyword: "캠핑의자", monthlyQc: 20_000, adDepth: 8, bid: 2_000, monthlyClicks: 50, reviewMedian: 5, marketMedianPrice: 25_000 });
  assert.ok(selling.score > unproven.score, "리뷰가 쌓인(실제로 팔리는) 시장이 높아야 한다 — 예전 '진입 장벽' 감점은 판매와 반대 방향이었다");
  assert.ok(selling.components.find((c) => c.key === "salesProof")!.raw.includes("5,000건"));
});

test("🔴 추천 신호 — 유행은 검색 가속도·계절성 평균(추이 배율이 있으면 그것), 판매 속도·가격 여유·공급 안정성·경쟁 과열은 성분 · 없으면 미확인", () => {
  const base = { keyword: "캠핑의자", monthlyQc: 20_000, adDepth: 8, bid: 2_000, monthlyClicks: 50 };
  const part = (s: ReturnType<typeof gradeKeyword>, key: string) => s.components.find((c) => c.key === key)!;
  const withSignals = gradeKeyword({
    ...base,
    signals: {
      searchMomentum: { score: 0.8, evidence: "월 검색 +50%" },
      seasonality: { score: 0.4, evidence: "작년 다음 두 달 연평균의 0.8배" },
      salesVelocity: { score: 0.9, evidence: "리뷰 주 +80건" },
      supplyStability: { score: null, evidence: "수집 1회 — 변화 판단에 2회 필요" },
    },
  });
  assert.ok(Math.abs(part(withSignals, "trend").value! - 0.6) < 1e-9);
  assert.match(part(withSignals, "trend").raw, /월 검색 \+50% · 작년 다음 두 달/);
  assert.equal(part(withSignals, "salesVelocity").value, 0.9);
  assert.equal(part(withSignals, "salesVelocity").weight, SIGNAL_WEIGHTS.salesVelocity);
  assert.equal(part(withSignals, "supplyStability").value, null, "재료 없는 신호는 미확인");
  assert.match(part(withSignals, "supplyStability").raw, /미확인 — 수집 1회/);
  // 🔴 가격 여유(키워드 시장 중앙값 비교)는 2026-10-11 폐기 — 성분으로 두지 않는다
  assert.equal(withSignals.components.some((c) => c.key === "priceRoom"), false);
  assert.equal(part(withSignals, "overheat").value, null);
  // 검색 조회가 받아 온 12개월 배율이 있으면 그것이 유행이다(신호보다 앞선다)
  const withRatio = gradeKeyword({ ...base, trendRatio: 2, signals: { searchMomentum: { score: 0, evidence: "x" } } });
  assert.equal(part(withRatio, "trend").value, 1);
  // 🔴 계산했으나 재료가 없는 신호(값은 있고 score null)는 성분이 분모에만 남아 근거 비율이 내려간다(0 으로 세지 않는다)
  const empty = gradeKeyword({
    ...base,
    signals: {
      salesVelocity: { score: null, evidence: "재관측 0개" },
      overheat: { score: null, evidence: "표본 0개" },
      supplyStability: { score: null, evidence: "수집 1회" },
    },
  });
  assert.ok(empty.evidence.coverage < withSignals.evidence.coverage);
  assert.ok(empty.score > 0);
  assert.match(part(empty, "salesVelocity").raw, /미확인 — 재관측 0개/);
  // 🔴 계산 대상이 아니었으면(신호 행 없음 = signals 생략·null — 풀 밖 검색 행) 신호 성분이 아예 없다 — 분모에서 빠져 근거 비율이 깎이지 않는다
  const none = gradeKeyword(base);
  assert.deepEqual(
    ["salesVelocity", "overheat", "supplyStability"].map((key) => none.components.some((c) => c.key === key)),
    [false, false, false],
  );
  assert.ok(none.evidence.coverage > empty.evidence.coverage, "안 잰 것을 근거 부족으로 깎지 않는다");
  assert.equal(none.score, empty.score, "미확인은 점수에 들지 않으므로 점수는 같다");
  assert.deepEqual(gradeKeyword({ ...base, signals: null }).evidence, none.evidence);
  // 과열이면 점수가 내려간다
  const roomy = gradeKeyword({ ...base, signals: { salesVelocity: { score: 1, evidence: "리뷰 주 +80건" }, overheat: { score: 1, evidence: "고르게 나뉨" } } });
  const hot = gradeKeyword({ ...base, signals: { salesVelocity: { score: 1, evidence: "리뷰 주 +80건" }, overheat: { score: 0, evidence: "상위 3개가 97%" } } });
  assert.ok(roomy.score > hot.score);
});
