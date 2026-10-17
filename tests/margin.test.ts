import assert from "node:assert/strict";
import test from "node:test";

import { calcMargin, judgeSale, lowestSame, minMarginPrice, priceAtQty, priceEvidenceOf, purchaseCost, saleView, shippedTotalMedian, type SaleInput } from "../lib/margin.ts";
import { parseUnit } from "../lib/domeggook.ts";
import { parseSamples } from "../app/api/v2/_lib/skuList.ts";

/**
 * 원가 단일 기준(purchaseCost) · 판매가 판정 단일 규칙(judgeSale) · 판정 문턱(minMarginPrice) — 대표님 2026-09-24.
 * 각 규칙은 성공 경계와 바로 다음 실패 경계를 함께 본다.
 */

const detail = (over: Partial<Parameters<typeof purchaseCost>[0]> = {}): Parameters<typeof purchaseCost>[0] => ({
  priceSupply: 6_000,
  priceDome: 5_500,
  priceSupplyTiers: [],
  priceDomeTiers: [],
  domeMoq: 1,
  supplyUnit: 1,
  domeUnit: 1,
  ...over,
});

test("purchaseCost 위탁 — 개당가 × 단위 1 = 상세 공급가 1개 기준. 다른 시장 가격으로 메우지 않는다", () => {
  const r = purchaseCost(detail({ priceSupplyTiers: [{ qty: 1, price: 6_000 }, { qty: 10, price: 5_400 }] }), "supply");
  assert.deepEqual(r, { ok: true, cost: 6_000, qty: 1, market: "supply", basis: "위탁(도매매) 상세 공급가 · 최소 주문 1개 기준 개당 6,000원" });
  // 위탁은 늘 1개 — 사입 MOQ 가 커도 위탁 원가에는 영향이 없다
  assert.equal((purchaseCost(detail({ domeMoq: 50 }), "supply") as { cost: number }).cost, 6_000);
  // 🔴 위탁 공급가가 없으면 사입가(5,500원)로 메우지 않는다(옛 app/api/item: priceDome || priceSupply)
  const none = purchaseCost(detail({ priceSupply: 0 }), "supply");
  assert.equal(none.ok, false);
  assert.match((none as { reason: string }).reason, /원가 미확인 — 도매꾹 상세에 위탁\(도매매\) 공급가가 없습니다/);
});

test("purchaseCost 사입 — 최소 주문 수량(MOQ)에 걸리는 구간가, 경계 수량과 바로 아래 수량", () => {
  const tiers = [{ qty: 100, price: 4_900 }, { qty: 1, price: 5_500 }, { qty: 50, price: 5_100 }]; // 정렬 안 된 채로 와도 된다
  const at = (domeMoq: number) => purchaseCost(detail({ priceDomeTiers: tiers, domeMoq }), "dome");
  assert.deepEqual(at(50), { ok: true, cost: 5_100, qty: 50, market: "dome", basis: "사입(도매꾹) 상세 공급가 · 최소 주문 50개 기준 개당 5,100원" });
  assert.equal((at(49) as { cost: number }).cost, 5_500, "50개 구간 바로 아래는 1개 구간가");
  assert.equal((at(100) as { cost: number }).cost, 4_900);
  assert.equal((at(0) as { qty: number }).qty, 1, "MOQ 0 은 1개로 본다");
  // 구간이 없으면 단일가
  assert.equal((purchaseCost(detail({ domeMoq: 30 }), "dome") as { cost: number }).cost, 5_500);
  // 사입 공급가가 없으면 위탁가(6,000원)로 메우지 않는다
  assert.equal(purchaseCost(detail({ priceDome: 0 }), "dome").ok, false);
});

test("priceAtQty — 수량 이하 구간 중 가장 큰 구간, 모든 구간이 수량보다 크면 원가 미확인", () => {
  assert.equal(priceAtQty([], 777, 5), 777);
  assert.ok(Number.isNaN(priceAtQty([{ qty: 10, price: 900 }, { qty: 20, price: 800 }], 1_000, 1)));
  assert.equal(purchaseCost(detail({ priceSupplyTiers: [{ qty: 10, price: 900 }] }), "supply").ok, false);
  assert.equal(priceAtQty([{ qty: 10, price: 900 }, { qty: 20, price: 800 }], 1_000, 20), 800);
  assert.equal(priceAtQty([{ qty: 10, price: 900 }, { qty: 20, price: 800 }], 1_000, 19), 900);
});

test("🔴 purchaseCost — 구매 단위가 1이 아니거나 모르면 원가 미확인(개당가×단위 여부 미확인)", () => {
  const supply2 = purchaseCost(detail({ supplyUnit: 2 }), "supply");
  assert.equal(supply2.ok, false);
  assert.match((supply2 as { reason: string }).reason, /원가 미확인 — 위탁\(도매매\) 구매 단위가 2개입니다/);
  const dome10 = purchaseCost(detail({ domeUnit: 10 }), "dome");
  assert.match((dome10 as { reason: string }).reason, /사입\(도매꾹\) 구매 단위가 10개입니다/);
  // 시장별 단위만 본다 — 사입 단위가 10이어도 위탁 원가는 확정된다
  assert.equal(purchaseCost(detail({ domeUnit: 10 }), "supply").ok, true);
  // 🔴 필드가 없거나 0·형식 오류로 오면 실제 파서(lib/domeggook.ts parseUnit — supplyDetail 이 쓰는 것)가 null 로 두고
  //    purchaseCost 가 "구매 단위 미상"으로 돌린다 — 1 로 메워 원가를 확정하지 않는다
  for (const raw of [undefined, null, "", "0", 0, "abc", "1개", -1, 1.5]) {
    const unit = parseUnit(raw);
    assert.equal(unit, null, `qty.supplyUnit=${JSON.stringify(raw)}`);
    const r = purchaseCost(detail({ supplyUnit: unit }), "supply");
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /^원가 미확인 — 위탁\(도매매\) 구매 단위 미상/);
  }
  assert.match((purchaseCost(detail({ domeUnit: parseUnit(undefined) }), "dome") as { reason: string }).reason, /사입\(도매꾹\) 구매 단위 미상/);
  // 숫자·숫자 문자열 1 은 확정 — 도매꾹이 어느 모양으로 줘도 같은 결론
  assert.equal(parseUnit("1"), 1);
  assert.equal(parseUnit(" 1 "), 1);
  assert.equal(purchaseCost(detail({ supplyUnit: parseUnit(1) }), "supply").ok, true);
  assert.equal(parseUnit("2"), 2, "2 는 값으로 읽고 purchaseCost 가 단위 2 사유로 돌린다(위)");
});

test("minMarginPrice — 원가·셀러 부담 배송비로 최소마진율을 맞추는 1원 단위 문턱, 못 맞추면 null", () => {
  // ⌈5,000 ÷ (1 − 0.1199 − 0.10)⌉
  assert.equal(minMarginPrice(5_000, 0, "C", 0.1), 6_410);
  // 선불 — 역산 ⌈8,000 ÷ 0.7801⌉ = 10,255 이지만 calcMargin(10,255) 마진율 9.997% 라 1원 올린 10,256
  assert.equal(minMarginPrice(5_000, 3_000, "P", 0.1), 10_256, "선불 배송비는 셀러 부담이라 원가에 더한다");
  assert.equal(minMarginPrice(5_000, 3_000, "C", 0.1), 10_256, "공급처 착불도 무료배송 판매자 부담");
  assert.equal(minMarginPrice(5_000, 0, "C", 0.1, 0.05), 5_918, "카테고리 요율을 받으면 그것으로");
  assert.equal(minMarginPrice(5_000, 0, "C", 0.9), null, "수수료 + 최소마진 ≥ 100%");
  // 문턱은 calcMargin 과 같은 결론을 낸다 — 문턱에서 최소마진 이상, 1원 아래에서 미만
  assert.ok(calcMargin({ sellPrice: 6_410, costPrice: 5_000, shippingFee: 0, shippingBearer: "C" }).marginRate >= 0.1);
  assert.ok(calcMargin({ sellPrice: 6_409, costPrice: 5_000, shippingFee: 0, shippingBearer: "C" }).marginRate < 0.1);
});

test("🔴 minMarginPrice — 역산식이 calcMargin 반올림 때문에 목표 아래로 떨어지면 1원씩 올려 확정한다(반례: 원가 1,000·착불·10%)", () => {
  const m = (sellPrice: number) => calcMargin({ sellPrice, costPrice: 1_000, shippingFee: 0, shippingBearer: "C" }).marginRate;
  // ⌈1,000 ÷ 0.7801⌉ = 1,282 인데 calcMargin(1,282) = 128 ÷ 1,282 = 9.984% — 문턱이 1,282 이면 "추천"과 마진율 비교가 갈린다
  assert.ok(m(1_282) < 0.1, `역산가의 실제 마진율 ${m(1_282)}`);
  assert.equal(minMarginPrice(1_000, 0, "C", 0.1), 1_283);
  assert.ok(m(1_283) >= 0.1);
  // judgeSale 판정도 같은 숫자 — 1,282 비추천 · 1,283 추천이고 추천이면 마진율이 최소마진 이상이다
  const base0: SaleInput = { cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, same: null, predicted: null };
  const judge = (price: number) => judgeSale({ ...base0, same: { price, label: "같은 것", reviewCount: 10 } });
  assert.equal(judge(1_282).judgement, "비추천");
  assert.equal(judge(1_283).judgement, "추천");
  // 불변식 — 원가·배송·최소마진을 넓게 훑어도 문턱에서 calcMargin 마진율 ≥ 최소마진, 문턱 1원 아래(역산 이상 구간)에선 추천이 나오지 않는다
  for (const rate of [0.1, 0.15]) {
    for (const [ship, who] of [[0, "C"], [3_000, "P"], [2_500, "C"]] as const) {
      for (let cost = 100; cost <= 30_000; cost += 97) {
        const floor = minMarginPrice(cost, ship, who, rate)!;
        const at = calcMargin({ sellPrice: floor, costPrice: cost, shippingFee: ship, shippingBearer: who }).marginRate;
        assert.ok(at >= rate, `원가 ${cost}·배송 ${ship}/${who}·${rate}: 문턱 ${floor} 마진율 ${at}`);
        assert.equal(judgeSale({ ...base0, cost, shippingFee: ship, shippingBearer: who, minMarginRate: rate, same: { price: floor - 1, label: "x", reviewCount: 10 } }).judgement, "비추천");
      }
    }
  }
});

const base: SaleInput = { cost: 5_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, same: null, predicted: null };

test("쿠팡 계산 내역은 결제수수료를 중복 가산하지 않고 모든 차감과 가정을 노출한다", () => {
  const m = calcMargin({ sellPrice: 20_000, costPrice: 7_000, shippingFee: 3_000, shippingBearer: "P" });
  assert.equal(m.saleFee, 2_180);
  assert.equal(m.paymentFee, 0);
  assert.equal(m.vat, 218);
  assert.equal(m.margin, 7_602); // 20,000 - 7,000 - 3,000 - 2,180 - 218
  const v = saleView(judgeSale({ ...base, cost: 7_000, shippingFee: 3_000, shippingBearer: "P",
    same: { price: 20_000, label: "테스트 오퍼", reviewCount: 5, shippingFee: 0 } }));
  assert.equal(v.calculation?.lines.reduce((sum, x) => sum + x.amount, 0), 7_602);
  assert.match(v.assumptions.join(" "), /실제 거래를 증명하지/);
  assert.match(v.assumptions.join(" "), /공헌이익/);
  assert.equal(priceEvidenceOf(NaN), "unknown");
  assert.equal(priceEvidenceOf(-1), "unknown");
});

test("judgeSale — 판매가 = 최소마진가면 추천, 1원 아래면 비추천(동일상품 · 판매가 예측 둘 다)", () => {
  const same = (price: number) => judgeSale({ ...base, same: { price, label: "네이버 같은 수저통", reviewCount: 10 } });
  const hit = same(6_410);
  assert.equal(hit.judgement, "추천");
  assert.equal(hit.basis, "same");
  assert.equal(hit.price, 6_410);
  assert.equal(hit.minMarginPrice, 6_410);
  assert.equal(hit.reason, "동일상품 최저가 6,410원 ≥ 최소마진가 6,410원(최소마진 10%)");
  assert.equal(hit.basisLabel, "동일상품 최저가 · 네이버 같은 수저통");
  assert.ok(hit.margin && hit.margin.marginRate >= 0.1);
  const miss = same(6_409);
  assert.equal(miss.judgement, "비추천");
  assert.equal(miss.reason, "동일상품 최저가 6,409원 < 최소마진가 6,410원(최소마진 10%)");
  assert.ok(miss.margin, "비추천이어도 마진은 보인다 — 등록은 사람이 할 수 있다");

  const predicted = (price: number) =>
    judgeSale({ ...base, predicted: { price, sampleN: 7, soldN: null, samples: [1, 2, 3, 4].map((i) => ({ title: `비슷한 ${i}`, price })), label: "같은 종류 상품 7건 중앙값" } });
  const p1 = predicted(6_410);
  assert.equal(p1.judgement, "추천");
  assert.equal(p1.basis, "predicted");
  assert.equal(p1.sampleN, 7);
  assert.equal(p1.samples.length, 3, "대표 표본은 3건까지");
  assert.match(p1.reason, /^같은 종류 시세 평균 6,410원 ≥ 최소마진가/);
  // 🔴 같은 종류는 시세 기준일 뿐 — 마진은 실제로 걸 판매가 = 최소마진가(100원 올림 6,500원)로 낸다(대표님 2026-10-18)
  assert.equal(p1.margin?.sellPrice, 6_500);
  assert.match(p1.basisLabel, /시세 기준일 뿐 판매가는 최소마진가/);
  assert.equal(predicted(6_409).judgement, "비추천");
});

test("judgeSale — 동일상품이 예측보다 먼저다. 표본 정보는 예측일 때만 싣는다", () => {
  const d = judgeSale({
    ...base,
    same: { price: 9_000, label: "같은 것", reviewCount: 10 },
    predicted: { price: 20_000, sampleN: 5, soldN: null, samples: [{ title: "x", price: 20_000 }], label: "예측" },
  });
  assert.equal(d.basis, "same");
  assert.equal(d.price, 9_000);
  assert.equal(d.sampleN, null);
  assert.deepEqual(d.samples, []);
});

test("🔴 judgeSale — 판매가 미상·원가 미확인은 판단 보류이고 최소마진가로 판매가를 채우지 않는다", () => {
  const unknown = judgeSale(base);
  assert.equal(unknown.judgement, "판단 보류");
  assert.equal(unknown.basis, "unknown");
  assert.equal(unknown.price, null, "최소마진가로 판매가를 채우지 않는다");
  assert.equal(unknown.minMarginPrice, 6_410, "문턱은 알려 준다");
  assert.equal(unknown.margin, null);
  assert.equal(unknown.reason, "판매가 미상 — 판단 보류(최소마진가 6,410원) · 등록하지 않습니다");

  const noCost = judgeSale({ ...base, cost: null, costNote: "원가 미확인 — 위탁(도매매) 구매 단위가 2개입니다", same: { price: 20_000, label: "같은 것", reviewCount: 10 } });
  assert.equal(noCost.judgement, "판단 보류", "동일상품가가 있어도 원가를 모르면 판정하지 않는다");
  assert.equal(noCost.price, 20_000, "판매가 근거는 그대로 보인다");
  assert.equal(noCost.minMarginPrice, null);
  assert.equal(noCost.margin, null);
  assert.equal(noCost.reason, "원가 미확인 — 위탁(도매매) 구매 단위가 2개입니다");
  assert.match(judgeSale({ ...base, cost: 0 }).reason, /원가 미확인 — 도매꾹 상세로 확인한 원가가 없습니다/);
});

test("🔴 judgeSale — 판매가(동일상품·예측) < 공급사 최소 재판매가면 최소마진을 넘어도 비추천, 같으면 원래 규칙", () => {
  // 재현(결함 1): 위탁 원가 3,000 · 재판매가 12,000 · 예측 중앙 9,900 → 최소마진가(4,010)는 넘지만 규정 위반
  const predicted = (price: number, resaleMinimum: number | null) =>
    judgeSale({ ...base, cost: 3_000, resaleMinimum, predicted: { price, sampleN: 5, soldN: null, samples: [], label: "같은 종류 상품 5건 중앙값" } });
  const low = predicted(9_900, 12_000);
  assert.equal(low.judgement, "비추천");
  assert.equal(low.reason, "같은 종류 시세 평균 9,900원 < 공급사 최소 재판매가 12,000원 — 그 값으로는 공급사 규정 위반입니다");
  assert.equal(low.resaleMinimum, 12_000);
  assert.ok(low.margin && low.minMarginPrice === minMarginPrice(3_000, 0, "C", 0.1), "마진·문턱은 그대로 보인다");
  assert.equal(predicted(12_000, 12_000).judgement, "추천", "재판매가와 같으면 최소마진 규칙으로");
  assert.equal(predicted(9_900, null).judgement, "추천", "재판매가가 없으면 같은 예측가가 추천");
  assert.equal(predicted(9_900, 0).resaleMinimum, null, "0 = 미설정");
  assert.match(judgeSale({ ...base, resaleMinimum: 20_000, same: { price: 19_999, label: "같은 것", reviewCount: 10 } }).reason, /^동일상품 최저가 19,999원 < 공급사 최소 재판매가 20,000원/);
  // 원가를 몰라도 규정 위반은 확정이다 — 판단 보류가 아니라 비추천
  const noCost = judgeSale({ ...base, cost: null, costNote: "원가 미확인", resaleMinimum: 12_000, same: { price: 9_000, label: "같은 것", reviewCount: 10 } });
  assert.equal(noCost.judgement, "비추천");
  assert.equal(noCost.minMarginPrice, null);
  // 판매가 미상이면 재판매가로 판정하지 않는다(판매가를 모른다)
  assert.equal(judgeSale({ ...base, resaleMinimum: 12_000 }).judgement, "판단 보류");
});

test("judgeSale — 수수료와 최소마진을 합쳐 100%를 넘으면 어떤 판매가로도 비추천", () => {
  const d = judgeSale({ ...base, minMarginRate: 0.9, same: { price: 1_000_000, label: "같은 것", reviewCount: 10 } });
  assert.equal(d.judgement, "비추천");
  assert.equal(d.minMarginPrice, null);
  assert.match(d.reason, /100%를 넘어 어떤 판매가로도 맞출 수 없습니다/);
});

test("saleView — 화면 계약(SaleJudgementView) 모양만 옮긴다", () => {
  const d = judgeSale({ ...base, same: { price: 7_000, label: "같은 것", reviewCount: 10 } });
  assert.deepEqual(Object.keys(saleView(d)).sort(), ["assumptions", "basis", "basisLabel", "calculation", "judgement", "minMarginPrice", "price", "reason", "sampleN", "samples"]);
});

test("parseSamples — product_match.predicted_samples 형식이 틀리면 버리지 않고 던진다", () => {
  assert.deepEqual(parseSamples(null), []);
  assert.deepEqual(parseSamples(""), []);
  assert.deepEqual(parseSamples("[]"), []);
  assert.deepEqual(parseSamples('[{"title":"a","price":1000}]'), [{ title: "a", price: 1000 }], "옛 행 — 선택 키가 없다(기록 없음)");
  assert.deepEqual(
    parseSamples('[{"title":"a","price":1000,"mall":"쿠팡","shippingFee":0,"url":"https://www.coupang.com/vp/products/1","linkKind":"product","reviewCount":null}]'),
    [{ title: "a", price: 1000, mall: "쿠팡", shippingFee: 0, url: "https://www.coupang.com/vp/products/1", linkKind: "product", reviewCount: null }],
    "새 행 — null(모름)은 그대로 둔다",
  );
  assert.throws(() => parseSamples('[{"title":"a","price":1000,"shippingFee":"무료"}]'), /항목 모양이 틀립니다/);
  assert.throws(() => parseSamples('[{"title":"a","price":1000,"linkKind":"ad"}]'), /항목 모양이 틀립니다/);
  assert.throws(() => parseSamples('{"title":"a"}'), /배열이 아닙니다/);
  assert.throws(() => parseSamples('[{"title":"a","price":"1000"}]'), /항목 모양이 틀립니다/);
  assert.throws(() => parseSamples('[{"price":1000}]'), /항목 모양이 틀립니다/);
  assert.throws(() => parseSamples("not json"), SyntaxError);
});

test("🔴 judgeSale — 동일상품은 리뷰 수와 무관하게 기준가다(대표님 2026-10-18 · 2026-09-26 '판매 흔적' 규칙 폐기)", () => {
  assert.equal(priceEvidenceOf(3), "sold");
  assert.equal(priceEvidenceOf(0), "listed");
  assert.equal(priceEvidenceOf(null), "unknown");
  // 폐기 사유(2026-10-18 실측): 같은 물건이 더 싸게 걸려 있는데 리뷰 0 이라고 무시하고 시세 가운데에 걸어 주문 0건
  const listedSame = { price: 10_200, label: "네이버 같은 물건", reviewCount: 0 };
  // ① 리뷰 0 동일상품 + 판매 흔적 있는 같은 종류 → 그래도 동일상품이 기준(같은 종류로 내려가지 않는다)
  const same = judgeSale({ ...base, cost: 1_000, same: listedSame, predicted: { price: 2_250, sampleN: 6, soldN: 6, samples: [], label: "같은 종류 상품 6건 평균 2,250원" } });
  assert.equal(same.basis, "same");
  assert.equal(same.price, 10_200);
  assert.equal(same.sampleN, null, "표본 정보는 예측일 때만 싣는다");
  assert.equal(same.judgement, "추천");
  assert.equal(same.basisLabel, "동일상품 최저가 · 네이버 같은 물건 · 리뷰 0건(그래도 같은 물건이 이 값에 걸려 있다)");
  assert.equal(same.margin?.sellPrice, 10_200, "동일상품은 그 최저 합계로 마진을 낸다");
  // ② 같은 종류 표본에 판매 흔적이 없어도, 예측이 없어도 동일상품이 기준이다
  assert.equal(judgeSale({ ...base, cost: 1_000, same: listedSame, predicted: { price: 2_250, sampleN: 6, soldN: 0, samples: [], label: "x" } }).basis, "same");
  assert.equal(judgeSale({ ...base, cost: 1_000, same: listedSame }).judgement, "추천");
  // ③ 리뷰 수를 모르면(다나와·옛 행) 근거 문구에 그렇게 적을 뿐 기준가는 그대로
  const unknown = judgeSale({ ...base, same: { price: 20_000, label: "다나와 같은 것", reviewCount: null } });
  assert.equal(unknown.basis, "same");
  assert.equal(unknown.price, 20_000);
  assert.equal(unknown.basisLabel, "동일상품 최저가 · 다나와 같은 것 · 리뷰 수 모름");
  // ④ 리뷰 0 동일상품이 최소마진가보다 싸면 비추천 — 시세가 높아도 같은 물건이 그 값에 걸려 있다
  const cheapSame = judgeSale({ ...base, cost: 1_000, same: { ...listedSame, price: 1_000 }, predicted: { price: 9_000, sampleN: 6, soldN: 6, samples: [], label: "x" } });
  assert.equal(cheapSame.basis, "same");
  assert.equal(cheapSame.judgement, "비추천");
  // ⑤ 동일상품이 없으면 같은 종류 — 판매 흔적 수를 모르거나 0이어도 시세 기준으로 판정
  assert.equal(judgeSale({ ...base, predicted: { price: 9_000, sampleN: 5, soldN: 0, samples: [], label: "x" } }).basis, "predicted");
});

test("🔴 judgeSale — 같은 종류 기준가는 시세 평균, 판매가(마진)는 최소마진가 · 걸 판매가를 주면 그 값으로 잰다(대표님 2026-10-18)", () => {
  // mean 이 있으면 대표값(price)보다 평균이 기준
  const d = judgeSale({ ...base, predicted: { price: 9_000, mean: 9_500, sampleN: 5, soldN: 5, samples: [], label: "x" } });
  assert.equal(d.basis, "predicted");
  assert.equal(d.price, 9_500);
  assert.equal(d.judgement, "추천");
  assert.equal(d.margin?.sellPrice, 6_500, "마진은 최소마진가 6,410원을 100원 올린 6,500원 기준");
  assert.ok(d.margin && d.margin.marginRate >= 0.1);
  // 최소마진가가 시세 평균보다 비싸면 이길 수 없다 — 비추천
  assert.equal(judgeSale({ ...base, predicted: { price: 9_000, mean: 6_000, sampleN: 5, soldN: 5, samples: [], label: "x" } }).judgement, "비추천");
  // 이미 정한 판매가(초안·등록 준비)가 있으면 그 값으로 마진을 낸다
  assert.equal(judgeSale({ ...base, sellPrice: 8_000, predicted: { price: 9_000, sampleN: 5, soldN: 5, samples: [], label: "x" } }).margin?.sellPrice, 8_000);
  assert.equal(judgeSale({ ...base, sellPrice: 7_000, same: { price: 9_000, label: "같은 것", reviewCount: 3 } }).margin?.sellPrice, 7_000);
});

test("lowestSame — 동일상품 여러 판매처 중 고객 부담 합계(가격+배송비)가 가장 낮은 것(대표님 2026-10-18)", () => {
  const a = { price: 4_010, shippingFee: 3_000, label: "네이버" };
  const b = { price: 6_500, shippingFee: 0, label: "쿠팡" };
  const c = { price: 3_500, shippingFee: null, label: "G마켓" };
  assert.equal(lowestSame([a, b])?.label, "쿠팡", "합계 6,500 < 7,010");
  assert.equal(lowestSame([a, b, c])?.label, "G마켓", "배송비 모름은 상품가 그대로(상한을 낮게 잡는 쪽)");
  assert.equal(lowestSame([null, undefined, { price: 0, label: "0원" }, { price: NaN, label: "NaN" }]), null, "가격이 없으면 고르지 않는다");
  assert.equal(lowestSame([]), null);
});

test("🔴 judgeSale — 우리는 무료배송(판매가에 배송비 포함)이라 시장 판매가는 '가격 + 배송비' 합계다(대표님 2026-10-01 \"(라)\")", () => {
  // 고객이 비교하는 값은 합계 — 시장 6,410원 + 배송비 3,000원 = 9,410원이 무료배송인 우리 판매가와 맞서는 값
  const same = judgeSale({ ...base, same: { price: 6_410, label: "같은 것", reviewCount: 3, shippingFee: 3_000 } });
  assert.equal(same.price, 9_410);
  assert.equal(same.judgement, "추천");
  assert.equal(same.reason, "동일상품 최저가 9,410원 ≥ 최소마진가 6,410원(최소마진 10%) · 시장 6,410원 + 배송비 3,000원 = 고객 부담 합계(무료배송인 우리 판매가와 비교)");
  // 배송비를 모르면 상품가 그대로(배송비 0 으로 본다 — 판매가를 높게 잡지 않는 쪽)
  assert.equal(judgeSale({ ...base, same: { price: 6_410, label: "같은 것", reviewCount: 3, shippingFee: null } }).price, 6_410);
  const shipped = shippedTotalMedian([{ price: 1_000, shippingFee: 3_000 }, { price: 2_000, shippingFee: 0 }, { price: 9_000, shippingFee: null }, { price: 3_000 }]);
  assert.deepEqual(shipped, { n: 2, median: 3_000, mean: 3_000 }, "배송비를 모르는 표본은 합계에서 뺀다");
  assert.deepEqual(shippedTotalMedian([{ price: 1_000, shippingFee: 0 }, { price: 2_000, shippingFee: 0 }, { price: 9_000, shippingFee: 0 }]), { n: 3, median: 2_000, mean: 4_000 });
  assert.equal(shippedTotalMedian([{ price: 1_000, shippingFee: null }]), null);
  // 같은 종류는 배송비를 아는 표본이 절반(최소 3건) 이상일 때만 합계 평균(대표님 2026-10-18) — 2/5건이면 상품가 평균(없으면 대표값) 그대로
  const few = judgeSale({ ...base, predicted: { price: 9_000, sampleN: 5, soldN: 5, samples: [], label: "x", shipped } });
  assert.equal(few.price, 9_000);
  assert.equal(few.reason, "같은 종류 시세 평균 9,000원 ≥ 최소마진가 6,410원(최소마진 10%)");
  assert.equal(judgeSale({ ...base, predicted: { price: 9_000, mean: 9_200, sampleN: 5, soldN: 5, samples: [], label: "x", shipped } }).price, 9_200);
  const enough = judgeSale({ ...base, predicted: { price: 9_000, sampleN: 5, soldN: 5, samples: [], label: "x", shipped: { n: 3, median: 11_500, mean: 12_000 } } });
  assert.equal(enough.price, 12_000, "합계 중앙값이 아니라 합계 평균");
  assert.match(enough.reason, /배송비 포함 합계 평균\(배송비를 아는 표본 3\/5건/);
  // 옛 저장분처럼 합계 평균이 없으면 합계 중앙값으로 대신한다
  assert.equal(judgeSale({ ...base, predicted: { price: 9_000, sampleN: 5, soldN: 5, samples: [], label: "x", shipped: { n: 3, median: 11_500 } } }).price, 11_500);
});


test("무료배송 판매는 공급처 착불 선택 배송비도 판매자 비용에 포함한다", () => {
  const common = { sellPrice: 10_000, costPrice: 5_000, shippingFee: 3_000 };
  assert.equal(calcMargin({ ...common, shippingBearer: "C" }).margin, calcMargin({ ...common, shippingBearer: "P" }).margin);
  assert.equal(calcMargin({ ...common, shippingBearer: "S" }).shippingBorne, 0);
  const d = judgeSale({ ...base, shippingFee: 3_000, same: { price: 7_000, shippingFee: 3_000, reviewCount: 8, label: "판매처" } });
  assert.equal(d.price, 10_000);
  assert.equal(d.margin?.shippingBorne, 3_000);
  assert.ok(d.assumptions?.some((x) => x.includes("선불")));
});
