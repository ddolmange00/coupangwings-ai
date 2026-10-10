import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTO_CRITERIA,
  SEARCH_CRITERIA,
  applyCriteria,
  criteriaMarginFloor,
  judge,
  normalizeCriteria,
  type SourcingCriteria,
} from "../lib/criteria.ts";
import type { ProductCandidate, ProductDetail } from "../lib/productResolve.ts";
import { PRODUCT_MARGIN_POLICY } from "../lib/sourcingPolicy.ts";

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
      rating: null,
      reviewCount: null,
      mall: null, shippingFee: null, linkKind: null, priceEvidence: "unknown" as const,
    },
    band: null,
    competition: null,
    suggested: null,
    overseas: [],
    margin: { rate: 0.4, amount: 6_000, breakEven: 9_000, effectiveFeeRate: 0.1518 },
    score: 90,
    grade: "A",
    action: "우선 검토",
    scored: { score: 90, blocked: null, components: [], evidence: { observed: 4, total: 4, coverage: 1 } },
    missing: [],
    ...over,
  } as ProductCandidate;
}

test("자동·검색 최소마진은 판매 방식별(위탁 10%·사입 15%)로 같고 자동은 근거 조건으로 더 조인다", () => {
  // 최소마진은 사업 기준이라 자동·검색이 같다(대표님 2026-09-21 확정: 위탁 10% · 사입 15%).
  // 자동은 사진·등급·MOQ·재고 조건으로 더 엄격하다.
  assert.equal(AUTO_CRITERIA.minMarginRate, 0.10);
  assert.equal(SEARCH_CRITERIA.minMarginRate, 0.10);
  assert.equal(AUTO_CRITERIA.minMarginRateDome, 0.15);
  assert.equal(SEARCH_CRITERIA.minMarginRateDome, 0.15);
  assert.equal(AUTO_CRITERIA.evidence, "image", "자동은 사진까지 요구한다");
  assert.equal(SEARCH_CRITERIA.evidence, "any", "검색은 추천가만 있어도 본다");
  assert.equal(AUTO_CRITERIA.minGrade, "A");
  assert.equal(SEARCH_CRITERIA.minGrade, null);
});

test("조건에 맞으면 통과한다", () => {
  const v = judge(candidate(), AUTO_CRITERIA);
  assert.equal(v.pass, true, JSON.stringify(v.failures));
});

test("최소마진가 임시값은 조건 판정의 실제 마진 근거가 아니다", () => {
  const v = judge(candidate({ margin: null, suggested: { price: 13000, low: 13000, high: 13000, floor: 13000,
    basis: "판매가 미상", withinMarket: false, saleBasis: "unknown", margin: 5000, marginRate: 0.4 } }), SEARCH_CRITERIA);
  assert.ok(v.unknown.some((f) => f.field === "minMarginRate"));
});

test("무료배송 판매의 재판매 하한은 경쟁 상품가와 확인된 배송비 합계와 비교한다", () => {
  const base = candidate();
  const d = { ...base, sale: { ...base.sale!, price: 10000, shippingFee: 3000 }, supplyComparison: null, listing: null,
    operations: { model: "위탁", moq: 1, initialCapital: 0, inventory: 100, tiers: [], returnShippingFee: 3000, resaleMinimum: 12000, stockRisk: "낮음" } } as ProductDetail;
  assert.equal(judge(d, SEARCH_CRITERIA).failures.some((f) => f.field === "resale"), false);
  d.operations!.resaleMinimum = 14000;
  assert.match(judge(d, SEARCH_CRITERIA).failures.find((f) => f.field === "resale")?.why ?? "", /13,000원/);
});

test("떨어진 이유를 숫자와 함께 낸다 — 조용히 사라지면 어디를 풀지 모른다", () => {
  const v = judge(candidate({ supply: { no: "1", price: 500_000, moq: 1, shipFee: 0, shipBearer: "P", url: "u" } }), AUTO_CRITERIA);
  assert.equal(v.pass, false);
  const why = v.failures.find((f) => f.field === "cost")!.why;
  assert.match(why, /500,000원/, "얼마여서 걸렸는지가 있어야 한다");
  assert.match(why, /300,000원/, "상한이 얼마인지도 있어야 한다");
});

test("🔴 모르는 것을 탈락으로 세지 않는다 — 목록 단계는 아직 안 본 것이다", () => {
  // 목록에는 사진도 판매처도 없다. 그걸 "조건 미달"로 적으면 안 본 것이 나쁜 것으로 둔갑한다.
  const listRow = candidate({
    sale: null,
    margin: null,
    suggested: { price: 13_200, low: 13_200, high: 13_200, floor: 13_200, basis: "시장 하위 25%", withinMarket: true, saleBasis: "predicted", margin: 5_000, marginRate: 0.38 },
    missing: [{ field: "sale", reason: "아직 정밀 조회하지 않았습니다 — 한 번에 조회하는 건수가 정해져 있어 상위부터 봅니다" }],
  });
  const v = judge(listRow, AUTO_CRITERIA);
  assert.equal(v.failures.some((f) => f.field === "evidence"), false, "미조회를 탈락으로 세면 안 된다");
  assert.ok(v.unknown.some((f) => f.field === "evidence"), "대신 판정 불가로 담는다");
});

test("조회했는데 못 찾은 것은 탈락이다 — 안 본 것과 다르다", () => {
  const searched = candidate({
    sale: null,
    margin: null,
    suggested: { price: 13_200, low: 13_200, high: 13_200, floor: 13_200, basis: "x", withinMarket: true, saleBasis: "predicted", margin: 5_000, marginRate: 0.38 },
    missing: [{ field: "sale", reason: "이 상품 제목으로 시장을 검색했지만 같은 상품이 없습니다" }],
  });
  const v = judge(searched, AUTO_CRITERIA);
  assert.ok(v.failures.some((f) => f.field === "evidence"), "확인했는데 없으면 탈락이다");
});

test("사진을 못 대조한 것은 탈락이 아니라 판정 불가다", () => {
  const noPhoto = candidate({
    sale: {
      source: "danawa_live", title: "시장 상품", price: 15_000, url: null,
      similarity: 0.95, basis: "title", confidence: "same", via: "live", ratio: 3,
      imageMatch: { distance: Number.NaN, verdict: "unclear", reason: "시장 상품에 대표이미지가 없습니다" },
      rating: null,
      reviewCount: null,
      mall: null, shippingFee: null, linkKind: null, priceEvidence: "unknown" as const,
    },
  });
  const v = judge(noPhoto, AUTO_CRITERIA);
  assert.equal(v.failures.some((f) => f.field === "evidence"), false);
  assert.ok(v.unknown.some((f) => /대표이미지가 없습니다/.test(f.why)));
});

test("등록이 막힌 상품은 조건과 무관하게 탈락이다 — 조건이 아니라 사실이다", () => {
  const blocked = {
    ...candidate(),
    listing: { image: null, imageReusable: false, optionCount: 1, categoryPath: [], country: "", manufacturer: "", model: null, blockers: ["공급사가 이미지 외부 사용을 허용하지 않았습니다"] },
    supplyComparison: null,
    operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const },
  } as ProductDetail;
  const v = judge(blocked, SEARCH_CRITERIA);
  assert.equal(v.pass, false, "가장 느슨한 조건에서도 막힌다");
  assert.match(v.failures[0].why, /등록 불가/);
});

test("사입 초기 발주금 상한이 걸린다 — 위탁은 0이라 항상 통과", () => {
  const base = { image: null, imageReusable: true, optionCount: 1, categoryPath: [], country: "", manufacturer: "", model: null, blockers: [] };
  const 사입 = { ...candidate({ origin: "dome" }), listing: base,
    supplyComparison: null,
    operations: { model: "사입" as const, moq: 100, initialCapital: 500_000, inventory: 999, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const } } as ProductDetail;
  const v = judge(사입, AUTO_CRITERIA);
  assert.ok(v.failures.some((f) => f.field === "capital"), "50만원이 상한 30만원을 넘는다");
  assert.ok(v.failures.some((f) => f.field === "moq"), "최소주문 100개가 상한 10개를 넘는다");

  const 위탁 = { ...candidate(), listing: base,
    supplyComparison: null,
    operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 999, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const } } as ProductDetail;
  assert.equal(judge(위탁, AUTO_CRITERIA).pass, true);
});

test("걸러낸 것을 버리지 않고 사유와 집계를 함께 낸다", () => {
  const rows = [
    candidate({ id: "a" }),
    candidate({ id: "b", supply: { no: "b", price: 900_000, moq: 1, shipFee: 0, shipBearer: "P", url: "u" } }),
    candidate({ id: "c", grade: "C", score: 40 }),
  ];
  const { passed, rejected, blockedBy } = applyCriteria(rows, AUTO_CRITERIA);
  assert.equal(passed.length, 1);
  assert.equal(rejected.length, 2);
  assert.equal(blockedBy.cost, 1);
  assert.equal(blockedBy.minGrade, 1);
  // "왜 후보가 없나"에 이 집계 하나로 답한다.
  assert.ok(rejected.every((r) => r.verdict.failures.length > 0));
});

test("저장된 조건이 낡거나 깨져도 기본값으로 메운다", () => {
  const partial = normalizeCriteria({ minMarginRate: 0.5, evidence: "이상한값" }, AUTO_CRITERIA);
  assert.equal(partial.minMarginRate, 0.5, "준 값은 살린다");
  assert.equal(partial.evidence, AUTO_CRITERIA.evidence, "이상한 값은 기본으로");
  assert.deepEqual(partial.cost, AUTO_CRITERIA.cost, "없는 필드가 undefined 로 새면 판정이 조용히 어긋난다");

  // null 은 "제한 없음"이라는 뜻이므로 기본값으로 덮지 않는다.
  const unlimited = normalizeCriteria({ cost: { min: null, max: null } }, AUTO_CRITERIA);
  assert.equal(unlimited.cost.max, null);

  const insane = normalizeCriteria({ minMarginRate: 99, sellPricePercentile: -5 }, AUTO_CRITERIA);
  assert.ok(insane.minMarginRate <= 0.95);
  assert.ok(insane.sellPricePercentile >= 0);
});

test("사입 최소마진이 없는 옛 저장분은 사입 기본값(15%)으로 메운다 — 위탁 값으로 새지 않는다", () => {
  const legacy = normalizeCriteria({ minMarginRate: 0.12 }, AUTO_CRITERIA);
  assert.equal(legacy.minMarginRate, 0.12);
  assert.equal(legacy.minMarginRateDome, 0.15);
  const set = normalizeCriteria({ minMarginRateDome: 0.2 }, SEARCH_CRITERIA);
  assert.equal(set.minMarginRateDome, 0.2);
  assert.ok(normalizeCriteria({ minMarginRateDome: 7 }, SEARCH_CRITERIA).minMarginRateDome <= 0.95);
});

test("최소마진은 후보의 판매 방식으로 고른다 — 위탁 10% · 사입 15% · 해외 정책값", () => {
  assert.equal(criteriaMarginFloor(SEARCH_CRITERIA, "supply"), 0.10);
  assert.equal(criteriaMarginFloor(SEARCH_CRITERIA, "dome"), 0.15);
  assert.equal(
    criteriaMarginFloor(SEARCH_CRITERIA, "overseas"),
    PRODUCT_MARGIN_POLICY.minimumOverseas,
    "해외는 조건 화면이 아니라 정책 상수(sourcingPolicy)를 따른다",
  );

  const margin12 = { rate: 0.12, amount: 1_800, breakEven: 9_000, effectiveFeeRate: 0.1518 };
  const consign = judge(candidate({ origin: "supply", margin: margin12 }), SEARCH_CRITERIA);
  assert.equal(consign.pass, true, `위탁 12% 는 10% 기준을 넘는다 — ${JSON.stringify(consign.failures)}`);

  const purchase = judge(candidate({ id: "dome:1", origin: "dome", margin: margin12 }), SEARCH_CRITERIA);
  const domeFail = purchase.failures.find((f) => f.field === "minMarginRateDome");
  assert.ok(domeFail, "사입 12% 는 15% 기준에 걸린다 — 사입 칸으로 집계된다");
  assert.match(domeFail!.why, /사입/);
  assert.match(domeFail!.why, /15%/);

  const overseas = judge(candidate({ id: "overseas:1", origin: "overseas", margin: margin12 }), SEARCH_CRITERIA);
  assert.ok(overseas.failures.some((f) => /해외/.test(f.why) && /15%/.test(f.why)));

  // 사입 기준만 풀면 사입 후보가 산다 — 위탁 기준과 따로 움직인다.
  assert.equal(judge(candidate({ origin: "dome", margin: margin12 }), { ...SEARCH_CRITERIA, minMarginRateDome: 0.1 }).pass, true);
});

test("동일상품 실판매가가 공급사 최소 재판매가보다 낮으면 그 가격엔 못 판다 — 상세에서만 본다", () => {
  const ops = { model: "위탁" as const, moq: null, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 3_000, stockRisk: "낮음" as const };
  const listing = { image: "i", imageReusable: true, optionCount: 1, categoryPath: [], country: "", manufacturer: "", model: null, blockers: [] };
  const below = { ...candidate(), listing, supplyComparison: null, operations: { ...ops, resaleMinimum: 18_000 } } as ProductDetail;
  const v = judge(below, SEARCH_CRITERIA);
  assert.equal(v.pass, false);
  const fail = v.failures.find((f) => f.field === "resale");
  assert.ok(fail, JSON.stringify(v.failures));
  assert.match(fail!.why, /공급사 최소 재판매가 18,000원 > 시장 게시가 15,000원/);

  const above = { ...below, operations: { ...ops, resaleMinimum: 12_000 } } as ProductDetail;
  assert.equal(judge(above, SEARCH_CRITERIA).pass, true, "하한 아래가 아니면 막지 않는다");
  const none = { ...below, operations: { ...ops, resaleMinimum: null } } as ProductDetail;
  assert.equal(judge(none, SEARCH_CRITERIA).pass, true, "최소 재판매가가 없으면 게이트도 없다");
});

test("3 lane — 동일상품 S급은 자동, 신규등록 strong·viable 은 사람 검토, 나머지는 관찰·탈락", async () => {
  const { extractTopProducts } = await import("../lib/criteria.ts");
  const newListing = (id: string, viability: "strong" | "watch", title: string) =>
    candidate({
      id, title, quadrant: "band", sale: null, margin: null, grade: "C", score: 55,
      suggested: {
        price: 15_000, low: 14_500, high: 15_500, floor: 12_000, basis: "x", withinMarket: true, saleBasis: "predicted",
        marketEvidence: { source: "band", sampleN: 8, soldSamples: 3, low: 11_000, p25: 13_000, median: 15_000, p75: 17_000, high: 20_000 },
        viability, margin: 5_250, marginRate: 0.35,
      },
      missing: [{ field: "sale", reason: "동일 상품은 없지만 유사상품 시세가 있습니다" }],
    });
  const margin12 = { rate: 0.12, amount: 1_800, breakEven: 9_000, effectiveFeeRate: 0.1518 };
  const rows = [
    candidate({ id: "supply:s", title: "위탁 S급" }),
    newListing("supply:n", "strong", "신규등록 strong"),
    newListing("supply:w", "watch", "신규등록 watch"),
    candidate({ id: "dome:thin", origin: "dome", title: "사입 12%", margin: margin12 }),
  ];
  const result = await extractTopProducts(
    rows,
    AUTO_CRITERIA,
    async (c) => ({
      ...c,
      listing: { image: "i", imageReusable: true, optionCount: 1, categoryPath: [], country: "중국", manufacturer: "", model: null, blockers: [] },
      supplyComparison: null,
      operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const },
    }) as ProductDetail,
    { now: () => 0 },
  );
  assert.deepEqual(result.picked.map((d) => d.title), ["위탁 S급"]);
  assert.deepEqual(result.newListings.map((d) => d.title), ["신규등록 strong"]);
  assert.deepEqual(result.watch.map((w) => w.title), ["신규등록 watch"]);
  const thin = result.rejected.find((r) => r.title === "사입 12%");
  assert.ok(thin && /사입 최소 15%/.test(thin.why), `사입은 15% 기준으로 탈락 — ${JSON.stringify(result.rejected)}`);
  assert.equal(result.blockedBy.minMarginRateDome, 1);
});

test("조건 계약은 자동·검색이 같은 모양이다 — 잣대가 두 벌이면 비교가 안 된다", () => {
  const keys = (c: SourcingCriteria) => Object.keys(c).sort();
  assert.deepEqual(keys(AUTO_CRITERIA), keys(SEARCH_CRITERIA));
});

test("S급 추출은 2단이다 — 목록에서 좁히고 남은 것만 연다", async () => {
  // 🔴 전건을 열면 60건 × 50초 = 50분이다. 목록은 2초, 상세는 50초 —
  //    조건으로 좁힌 뒤에 여는 것이 자동화가 성립하는 유일한 방법이다.
  const { extractTopProducts } = await import("../lib/criteria.ts");
  const rows = [
    candidate({ id: "a", title: "통과할 것" }),
    candidate({ id: "b", title: "비싼 것", supply: { no: "b", price: 900_000, moq: 1, shipFee: 0, shipBearer: "P", url: "u" } }),
    candidate({ id: "c", title: "등급 낮은 것", grade: "C", score: 30 }),
  ];
  const opened: string[] = [];
  const result = await extractTopProducts(
    rows,
    AUTO_CRITERIA,
    async (c) => {
      opened.push(c.title);
      return {
        ...c,
        listing: { image: "i", imageReusable: true, optionCount: 1, categoryPath: [], country: "중국", manufacturer: "", model: null, blockers: [] },
        supplyComparison: null,
    operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const },
      } as ProductDetail;
    },
    { now: () => 0 },
  );
  assert.deepEqual(opened, ["통과할 것"], "떨어진 것은 열지 않는다 — 그게 2단의 요점이다");
  assert.equal(result.scanned, 3);
  assert.equal(result.opened, 1);
  assert.equal(result.picked.length, 1);
  assert.equal(result.blockedBy.cost, 1);
  assert.equal(result.blockedBy.minGrade, 1);
  assert.equal(result.rejected.length, 2, "떨어진 것을 버리지 않고 사유와 함께 남긴다");
});

test("열어보고 떨어지는 것도 있다 — 사진이 다르면 S급이 아니다", async () => {
  const { extractTopProducts } = await import("../lib/criteria.ts");
  const result = await extractTopProducts(
    [candidate({ title: "제목은 맞지만 사진이 다른 것" })],
    AUTO_CRITERIA,
    async (c) =>
      ({
        ...c,
        sale: null,
        margin: null,
        suggested: { price: 15_000, low: 15_000, high: 15_000, floor: 15_000, basis: "x", withinMarket: true, saleBasis: "predicted", margin: 5_000, marginRate: 0.35 },
        missing: [{ field: "sale", reason: "제목은 닮았지만 대표이미지가 다릅니다(거리 25) — 같은 상품이 아닙니다" }],
        listing: { image: "i", imageReusable: true, optionCount: 1, categoryPath: [], country: "", manufacturer: "", model: null, blockers: [] },
        supplyComparison: null,
    operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const },
      }) as ProductDetail,
    { now: () => 0 },
  );
  assert.equal(result.picked.length, 0, "목록에서 통과해도 근거가 안 서면 S급이 아니다");
  assert.equal(result.opened, 1);
  assert.match(result.rejected[0].why, /확인하지 못했습니다/);
});

test("동일상품이 없어도 유사시장 안에서 최소마진이 성립하면 신규등록 lane 으로 살린다", async () => {
  const { extractTopProducts } = await import("../lib/criteria.ts");
  const listRow = candidate({
    id: "new:1",
    title: "시장에 동일상품 없는 새 상품",
    quadrant: "band",
    sale: null,
    margin: null,
    grade: "C",
    score: 55,
    suggested: {
      price: 15_000, low: 14_500, high: 15_500, floor: 12_000,
      basis: "비슷한 상품 8건 중앙값 15,000원",
      withinMarket: true, saleBasis: "predicted",
      marketEvidence: { source: "band", sampleN: 8, soldSamples: 3, low: 11_000, p25: 13_000, median: 15_000, p75: 17_000, high: 20_000 },
      viability: "strong",
      margin: 5_250, marginRate: 0.35,
    },
    missing: [{ field: "sale", reason: "동일 상품은 없지만 유사상품 시세가 있습니다 — 신규등록 가격과 최소마진을 계산합니다" }],
  });
  const result = await extractTopProducts(
    [listRow],
    AUTO_CRITERIA,
    async (c) => ({
      ...c,
      listing: { image: "i", imageReusable: true, optionCount: 1, categoryPath: [], country: "중국", manufacturer: "", model: null, blockers: [] },
      supplyComparison: null,
      operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const },
    }) as ProductDetail,
    { now: () => 0 },
  );
  assert.equal(result.opened, 1, "C등급이어도 신규등록 가능성이 있으면 상세까지 확인한다");
  assert.equal(result.picked.length, 0, "동일상품 S급으로 위장하지 않는다");
  assert.equal(result.newListings.length, 1, "별도 신규등록 기회로 보존한다");
  assert.equal(result.watch.length, 0);
  assert.equal(result.rejected.length, 0, "유효한 신규등록 기회를 탈락 목록에 중복으로 넣지 않는다");
});

test("신규등록 watch는 기회 수에 섞지 않고 관찰 lane으로 분리한다", async () => {
  const { extractTopProducts } = await import("../lib/criteria.ts");
  const listRow = candidate({
    id: "supply:watch",
    sale: null,
    margin: null,
    grade: "C",
    score: 48,
    suggested: {
      price: 15_000, low: 14_500, high: 15_500, floor: 12_000,
      basis: "비슷한 상품 5건 중앙값 15,000원",
      withinMarket: true, saleBasis: "predicted",
      marketEvidence: { source: "band", sampleN: 5, soldSamples: 1, low: 11_000, p25: 13_000, median: 15_000, p75: 17_000, high: 20_000 },
      viability: "watch",
      margin: 5_250, marginRate: 0.35,
    },
    missing: [{ field: "sale", reason: "동일 상품은 없지만 표본이 부족합니다" }],
  });
  const result = await extractTopProducts(
    [listRow],
    AUTO_CRITERIA,
    async () => { throw new Error("watch 후보는 자동 상세조회하면 안 된다"); },
    { now: () => 0 },
  );
  assert.equal(result.opened, 0, "관찰 후보에 자동 상세조회 예산을 쓰지 않는다");
  assert.equal(result.newListings.length, 0, "watch를 신규등록 기회로 부풀리지 않는다");
  assert.equal(result.watch.length, 1, "별도 관찰 lane에 남긴다");
  assert.equal(result.rejected.length, 0, "관찰과 탈락을 섞지 않는다");
});

test("여는 건수 상한에 걸린 것을 침묵하지 않는다 — 전부 본 것처럼 읽히면 안 된다", async () => {
  const { extractTopProducts } = await import("../lib/criteria.ts");
  const rows = Array.from({ length: 5 }, (_, i) => candidate({ id: `x${i}`, title: `상품${i}` }));
  const result = await extractTopProducts(
    rows,
    AUTO_CRITERIA,
    async (c) =>
      ({
        ...c,
        listing: { image: "i", imageReusable: true, optionCount: 1, categoryPath: [], country: "", manufacturer: "", model: null, blockers: [] },
        supplyComparison: null,
    operations: { model: "위탁" as const, moq: 1, initialCapital: 0, inventory: 500, tiers: [], returnShippingFee: 0, resaleMinimum: null, stockRisk: "낮음" as const },
      }) as ProductDetail,
    { maxOpen: 2, now: () => 0 },
  );
  assert.equal(result.opened, 2);
  assert.ok(
    result.rejected.some((r) => /상한\(2건\)에 걸려 확인하지 않았습니다/.test(r.why)),
    "자른 것을 말하지 않으면 '후보가 2건뿐'으로 오독된다",
  );
});

test("조건 화면과 자동화가 같은 judge 를 부른다 — 규칙을 옮겨 적으면 갈라진다", async () => {
  // 🔴 이 세션의 실사고: 화면만 고치고 자동화는 옛 매처를 쓰고 있었다.
  //    lib/criteria.ts 가 **타입 import 만** 갖는 것이 클라이언트에서 그대로 쓰이는 조건이다 —
  //    node 전용 모듈이 정적으로 딸려 오면 번들이 깨지고, 그러면 화면이 규칙을 베끼게 된다.
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../lib/criteria.ts", import.meta.url), "utf-8");
  const staticImports = [...source.matchAll(/^import\s+(?!type\b)[^;]+from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.deepEqual(staticImports, [], `값 import 가 있으면 클라이언트에서 못 쓴다 — ${staticImports.join(", ")}`);

  // 🔴 동적 import 로 감추는 것도 안 된다. Turbopack 은 `await import()` 도 추적해 번들에 끌어온다 —
  //    실사고(2026-09-02): settings.ts 를 동적으로 부르던 것 때문에 조건 화면이
  //    "the chunking context does not support external modules (request: node:fs)" 로 500 이 났다.
  //    감추는 것으로는 안 되고 **파일을 나눠야** 한다(lib/criteriaStore.ts 로 분리).
  const dynamicImports = [...source.matchAll(/await import\(["']([^"']+)["']\)/g)].map((m) => m[1]);
  assert.deepEqual(dynamicImports, [], `동적 import 도 번들에 딸려 온다 — ${dynamicImports.join(", ")}`);
  assert.doesNotMatch(source, /node:(fs|sqlite|path)/, "node 전용 모듈이 보이면 안 된다");

  // 저장소는 서버 전용 파일에 있고, 거기서는 settings 를 정적으로 부른다.
  const store = fs.readFileSync(new URL("../lib/criteriaStore.ts", import.meta.url), "utf-8");
  assert.match(store, /from "\.\/settings\.ts"/, "저장소가 조건에서 갈라져 있어야 한다");
});

test("한계 이득이 0이면 그 조건만 풀어선 소용없다 — 화면이 그걸 말해야 한다", () => {
  // 두 조건에 동시에 걸린 상품: 등급도 낮고 매입가도 비싸다.
  const both = candidate({
    grade: "D",
    score: 20,
    supply: { no: "1", price: 900_000, moq: 1, shipFee: 0, shipBearer: "P", url: "u" },
  });
  const base = applyCriteria([both], AUTO_CRITERIA).passed.length;
  const onlyGrade = applyCriteria([both], { ...AUTO_CRITERIA, minGrade: null }).passed.length;
  const onlyCost = applyCriteria([both], { ...AUTO_CRITERIA, cost: { min: null, max: null } }).passed.length;
  assert.equal(base, 0);
  assert.equal(onlyGrade - base, 0, "등급만 풀어도 매입가에 걸려 안 는다");
  assert.equal(onlyCost - base, 0, "매입가만 풀어도 등급에 걸려 안 는다");

  // 둘 다 풀어야 통과한다 — 차단 건수만 보면 이걸 모른다.
  const bothRelaxed = applyCriteria([both], { ...AUTO_CRITERIA, minGrade: null, cost: { min: null, max: null } });
  assert.equal(bothRelaxed.passed.length, 1);
});

test("저장한 조건이 되읽힌다 — 계약에 넣고 쓰기만 배선하면 조용히 사라진다", async () => {
  // 🔴 실사고(2026-09-02): Settings 에 autoCriteria 를 넣고 writeCriteria 도 만들었는데
  //    readSettings 가 **아는 필드만 골라 새 객체를 만드는** 구조라 되읽을 때 사라졌다.
  //    저장은 ok:true 를 내는데 새로고침하면 기본값으로 돌아갔다 —
  //    필드를 늘릴 때 쓰기와 읽기를 같이 고쳐야 한다.
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../lib/settings.ts", import.meta.url), "utf-8");
  const returned = source.slice(source.indexOf("export function readSettings"), source.indexOf("export function writeSettings"));
  for (const field of ["autoCriteria", "searchCriteria"]) {
    assert.ok(returned.includes(field), `readSettings 가 ${field} 를 돌려주지 않으면 저장이 무의미하다`);
  }
});
