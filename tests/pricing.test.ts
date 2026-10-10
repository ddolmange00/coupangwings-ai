import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { calcMargin, judgeSale, minMarginPrice, type FeeChoice } from "../lib/margin.ts";
import { feeFromCategoryPath, keywordCategoryFee, resolveCategoryFee } from "../lib/fees.ts";
import { applyPriceRecommendation, recommendPrice, type PricingInput } from "../lib/pricing.ts";

// ── 수수료표(lib/fees.ts · lib/data/coupangFees-2026.json)

test("수수료 — 2026 쿠팡 최상위 이름을 2019 공개표 대분류에 맺고, 소분류 행이 맞으면 그 요율", () => {
  const cases: [string[], number][] = [
    [["가전/디지털", "컴퓨터/게임/SW", "모니터"], 0.045],
    [["스포츠/레져", "골프", "골프클럽"], 0.076],
    [["자동차용품", "오토바이용품", "헬멧/장갑/부츠"], 0.076],
    [["가구/홈데코", "침구", "이불"], 0.108],
    [["문구/오피스", "문구/학용품", "샤프"], 0.108],
    [["패션의류잡화", "여성패션", "원피스"], 0.105],
    [["출산/유아동", "유아동침구", "베개"], 0.1],
    [["음반/DVD", "가요", "CD"], 0.108],
  ];
  for (const [path, rate] of cases) {
    const f = resolveCategoryFee({ coupangPath: path, productLevel: true });
    assert.equal(f.source, "coupang-path", path.join(">"));
    assert.equal(f.rate, rate, path.join(">"));
  }
});

test("수수료 — 키워드 단위 경로의 낮은 기기 요율은 상품 분류가 같은 이름일 때만(블랙박스 거치대에 6.8% 를 주지 않는다)", () => {
  const kw = ["자동차용품", "차량가전용품", "블랙박스"];
  // 상품 분류 없이 키워드 경로만 — 자동차용품 최고 요율로 올린다(기본 10%)
  const bare = resolveCategoryFee({ coupangPath: kw });
  assert.equal(bare.rate, 0.1);
  assert.match(bare.label, /상품 분류로 확인되지 않아/);
  // 도매꾹 분류가 거치대 — 여전히 확인 안 됨
  assert.equal(resolveCategoryFee({ coupangPath: kw, supplierPath: ["자동차용품", "차량용 거치대"] }).rate, 0.1);
  // 도매꾹 분류에도 블랙박스 — 기기 요율 인정
  assert.equal(resolveCategoryFee({ coupangPath: kw, supplierPath: ["자동차용품", "블랙박스/내비"] }).rate, 0.068);
  // 등록 카테고리(상품 단위)면 그대로
  assert.equal(resolveCategoryFee({ coupangPath: kw, productLevel: true }).rate, 0.068);
});

test("수수료 — 도매꾹 분류 힌트가 여러 대분류에 걸리면 높은 쪽(전자담배를 가전디지털 7.8% 로 보지 않는다)", () => {
  assert.equal(resolveCategoryFee({ supplierPath: ["생활/건강", "흡연용품", "전자담배"] }).rate, 0.108);
  assert.equal(resolveCategoryFee({ supplierPath: ["가전", "음향", "이어폰"] }).rate, 0.078);
});

test("수수료 — 표에 없는 세부 분류에 대분류의 낮은 기본 요율을 쓰지 않는다(없는 이익 방지)", () => {
  // 생활용품 기본 7.8% 지만 표의 공구·수납·청소 등은 10.8% — 세부가 안 맞으면 10.8%
  const living = resolveCategoryFee({ coupangPath: ["생활용품", "생활잡화", "비닐/포장용품", "쇼핑백"] });
  assert.equal(living.rate, 0.108);
  assert.match(living.label, /최고 요율 10\.8%\(기본 7\.8%\)/);
  // 식품 > 신선식품 아래 '쌀/잡곡류 5.8%' 하나만 있다고 신선식품 전체가 5.8% 가 아니다 → 식품 최고 10.9%
  assert.equal(resolveCategoryFee({ coupangPath: ["식품", "신선식품", "수산물/건어물", "새우"] }).rate, 0.109);
  assert.equal(resolveCategoryFee({ coupangPath: ["식품", "신선식품", "쌀/잡곡류", "백미"] , productLevel: true }).rate, 0.058);
  // 가전디지털은 예외가 모두 기본(7.8%)보다 낮다 → 세부가 안 맞으면 기본
  assert.equal(resolveCategoryFee({ coupangPath: ["가전/디지털", "음향기기", "이어폰"] }).rate, 0.078);
  // '기타' 같은 일반 소분류는 중분류까지 맞아야 행으로 친다(컴퓨터주변기기 > 기타 6.4% 가 새지 않게)
  assert.equal(resolveCategoryFee({ coupangPath: ["가전/디지털", "음향기기", "기타"] }).rate, 0.078);
  // 기기 요율 행(모니터 4.5%) 아래에 주변기기 단계가 이어지면 기기 요율을 주지 않는다(실측 키워드 «모니터선반»·«모니터암»)
  assert.equal(resolveCategoryFee({ coupangPath: ["가전/디지털", "컴퓨터/게임/SW", "모니터", "모니터 주변기기", "모니터암"] }).rate, 0.078);
  assert.equal(resolveCategoryFee({ coupangPath: ["가전/디지털", "컴퓨터/게임/SW", "모니터", "모니터"] , productLevel: true }).rate, 0.045);
  assert.equal(resolveCategoryFee({ coupangPath: ["가전/디지털", "냉장고/밥솥/주방가전", "냉장고", "냉동고"] , productLevel: true }).rate, 0.058);
});

test("수수료 — 쿠팡 경로 → 도매꾹 분류 → 상한 10.9% 순서, 모르면 상한이라고 밝힌다", () => {
  const sup = resolveCategoryFee({ coupangPath: null, supplierPath: ["주방", "정리"] });
  assert.equal(sup.source, "supplier-path");
  assert.equal(sup.rate, 0.108);
  const unknownTop = resolveCategoryFee({ coupangPath: ["헬스/건강식품", "비타민"] });
  assert.equal(unknownTop.source, "max");
  assert.equal(unknownTop.rate, 0.109);
  assert.match(unknownTop.label, /헬스\/건강식품/);
  assert.equal(resolveCategoryFee({}).rate, 0.109);
  // 표시용 옛 계약(app/api/item)도 같은 표
  const item = feeFromCategoryPath(["생활용품", "욕실용품"]);
  assert.ok(item.ok);
  assert.equal(item.data.percent, 10.8);
});

test("수수료 — 키워드의 쿠팡 카테고리 추천(status=ok)만 쓰고, 표가 없는 DB 는 도매꾹 분류로 넘어간다", () => {
  const db = new DatabaseSync(":memory:");
  try {
    assert.equal(keywordCategoryFee(db, "모니터암", ["컴퓨터", "모니터"]).source, "supplier-path");
    db.exec(`CREATE TABLE keyword_category_predict (keyword TEXT PRIMARY KEY, category_path TEXT, status TEXT NOT NULL)`);
    db.prepare("INSERT INTO keyword_category_predict VALUES(?,?,?)").run("모니터암", "가전/디지털 > 컴퓨터/게임/SW > 모니터", "ok");
    db.prepare("INSERT INTO keyword_category_predict VALUES(?,?,?)").run("실패키워드", "가전/디지털 > 컴퓨터/게임/SW > 모니터", "failed");
    const ok = keywordCategoryFee(db, "모니터암");
    assert.equal(ok.source, "coupang-path");
    // 키워드 «모니터암»의 경로가 «모니터»여도 기기 요율 4.5% 를 상품에 주지 않는다(가전디지털 최고 7.8%)
    assert.equal(ok.rate, 0.078);
    // 도매꾹 분류의 마지막 단계가 «모니터»면 상품 분류가 확인한 것으로 본다 · 넓은 단계에만 있으면 아니다
    assert.equal(keywordCategoryFee(db, "모니터암", ["컴퓨터", "모니터"]).rate, 0.045);
    assert.equal(keywordCategoryFee(db, "모니터암", ["컴퓨터", "모니터", "모니터암"]).rate, 0.078);
    assert.equal(keywordCategoryFee(db, "실패키워드").source, "max");
  } finally {
    db.close();
  }
});

// ── 판정(lib/margin.ts judgeSale)이 카테고리 요율을 쓴다

test("판정 — 같은 판매가 10,000원도 생활가전 7.8% 면 추천, 요율 미확인(상한 10.9%)이면 비추천", () => {
  const base = { cost: 5_000, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, predicted: null,
    same: { price: 10_000, label: "네이버 동일상품", reviewCount: 12, shippingFee: 0 } };
  const low: FeeChoice = { rate: 0.078, source: "coupang-path", label: "test 7.8%" };
  const withFee = judgeSale({ ...base, fee: low });
  const noFee = judgeSale(base);
  assert.equal(withFee.judgement, "추천");
  assert.equal(noFee.judgement, "비추천");
  assert.equal(withFee.minMarginPrice, minMarginPrice(5_000, 3_000, "P", 0.1, 0.078));
  assert.equal(withFee.margin?.margin, calcMargin({ sellPrice: 10_000, costPrice: 5_000, shippingFee: 3_000, shippingBearer: "P", categoryFeeRate: 0.078 }).margin);
  assert.equal(noFee.fee?.source, "max");
  assert.ok(withFee.assumptions?.some((a) => a.includes("7.8%(test 7.8%)")));
});

// ── 추천가(lib/pricing.ts recommendPrice)

const FEE: FeeChoice = { rate: 0.108, source: "coupang-path", label: "주방용품 기본 10.8%" };
const input = (over: Partial<PricingInput> = {}): PricingInput => ({
  cost: 5_900,
  shippingFee: 3_000,
  shippingBearer: "P",
  fee: FEE,
  minMarginRate: 0.1,
  decision: { basis: "same", price: 13_000, basisLabel: "동일상품 · 네이버" },
  ...over,
});

test("추천가 — 동일상품 합계 13,000원이면 100원 아래 12,900원(이기는 가장 높은 값), 기대 이익은 같은 산식", () => {
  const r = recommendPrice(input());
  assert.equal(r.salePrice, 12_900);
  assert.equal(r.position.diff, -100);
  assert.equal(r.originalPrice, 12_900);
  assert.match(r.originalPriceNote, /근거 없는 할인율은 표시하지 않습니다/);
  const m = calcMargin({ sellPrice: 12_900, costPrice: 5_900, shippingFee: 3_000, shippingBearer: "P", categoryFeeRate: 0.108 });
  assert.equal(r.expected?.margin, m.margin);
  assert.equal(r.expected?.marginRate, m.marginRate);
  assert.equal(r.minViablePrice, minMarginPrice(5_900, 3_000, "P", 0.1, 0.108));
  assert.equal(r.range?.high, 12_900);
  // 기대 이익 줄 합 = 이익
  assert.equal(r.expected!.lines.reduce((s, l) => s + l.amount, 0), m.margin);
});

test("추천가 — 100원 아래가 최소 수익가 미만이면 같은 값(무승부), 합계가 최소 수익가보다 낮으면 추천가 없음", () => {
  // 공급사 최소 재판매가 12,950원이 문턱 → 12,900원은 규정 위반, 13,000원(합계와 같은 값)만 가능
  const tie = recommendPrice(input({ resaleMinimum: 12_950 }));
  assert.equal(tie.floorBinding, "resale");
  assert.equal(tie.salePrice, 13_000);
  assert.equal(tie.position.diff, 0);
  const none = recommendPrice(input({ resaleMinimum: 13_500 }));
  assert.equal(none.salePrice, null);
  assert.equal(none.expected, null);
  assert.equal(none.originalPrice, null);
  assert.equal(none.minViablePrice, 13_500);
});

test("추천가 — 판매가 예측은 중앙값 자리(10원 단위 내림)에 걸고 깎지 않는다 · 폭 ±5%", () => {
  const r = recommendPrice(input({
    cost: 1_000, shippingFee: 0, shippingBearer: "C",
    decision: { basis: "predicted", price: 2_255, basisLabel: "판매가 예측 · 같은 종류 6건" },
    band: { sampleN: 6, low: 1_580, median: 2_255, high: 4_180 },
  }));
  assert.equal(r.salePrice, 2_250);
  assert.equal(r.range?.high, 2_400); // ⌈2,255 × 1.05 / 100⌉ × 100
  assert.ok(r.range!.low <= 2_250 && r.range!.low >= r.minViablePrice!);
  assert.match(r.position.label, /1,580원~4,180원\(6건\)/);
});

test("추천가 — 판매가 미상이면 최소 수익가를 판매가로 채우지 않는다", () => {
  const r = recommendPrice(input({ decision: { basis: "unknown", price: null, basisLabel: "판매가 미상" } }));
  assert.equal(r.salePrice, null);
  assert.equal(r.range, null);
  assert.ok(r.minViablePrice! > 0);
  assert.ok(r.reasons.some((x) => /판매가가 아닙니다/.test(x)));
});

test("추천가 — 광고비는 입찰가가 없으면 가정하지 않고, 있어도 기대 이익에서 빼지 않는다", () => {
  const none = recommendPrice(input({ ad: { bid: null, bidLabel: "", cvr: 0.02 } }));
  assert.equal(none.ad.status, "none");
  assert.equal(none.ad.perOrder, null);
  assert.match(none.ad.note, /가정하지 않았습니다/);
  const withAd = recommendPrice(input({ ad: { bid: 1_000, bidLabel: "네이버 3위 입찰가", cvr: 0.02 } }));
  assert.equal(withAd.ad.perOrder, 50_000);
  assert.equal(withAd.expected?.margin, none.expected?.margin, "광고 시나리오가 기대 이익을 바꾸지 않는다");
  assert.equal(withAd.ad.marginAfterAd, none.expected!.margin - 50_000);
  assert.match(withAd.ad.note, /쿠팡 광고 CPC가 아닙니다/);
});

test("추천가 — 반품은 실측 반품률이 있을 때만 충당하고, 근거 있는 기준가만 정가로 쓴다", () => {
  const plain = recommendPrice(input());
  assert.equal(plain.returns.applied, false);
  const r = recommendPrice(input({ returns: { rate: 0.05, roundTripFee: 6_000 }, referencePrice: { price: 15_900, label: "공급사 소비자가" } }));
  assert.equal(r.returns.applied, true);
  assert.equal(r.expected!.margin, plain.expected!.margin - 300);
  assert.ok(r.expected!.lines.some((l) => l.label === "반품 충당(실측)" && l.amount === -300));
  assert.equal(r.originalPrice, 15_900);
});

test("초안 적용 — 추천가가 있으면 가격·마진율을 바꾸고 문턱(floor)은 그대로, 없으면 근거만 남긴다", () => {
  const draft = { price: { low: 13_000, mid: 13_000, high: 13_000, floor: 10_000 }, marginRate: 0.2, evidence: { band: null } };
  const rec = recommendPrice(input());
  const applied = applyPriceRecommendation(draft, rec);
  assert.deepEqual(applied.price, { low: rec.range!.low, mid: 12_900, high: 12_900, floor: 10_000 });
  assert.equal(applied.marginRate, rec.expected!.marginRate);
  assert.equal((applied.evidence as { pricing?: unknown }).pricing, rec);
  const noRec = recommendPrice(input({ decision: { basis: "unknown", price: null, basisLabel: "판매가 미상" } }));
  const kept = applyPriceRecommendation(draft, noRec);
  assert.deepEqual(kept.price, draft.price);
  assert.equal(kept.marginRate, 0.2);
  assert.equal((kept.evidence as { pricing?: unknown }).pricing, noRec);
  assert.equal(applyPriceRecommendation(null, rec), null);
});
