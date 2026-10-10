import assert from "node:assert/strict";
import test from "node:test";
import {
  DE_MINIMIS_USD,
  DE_MINIMIS_USD_US,
  landedCost,
  landedCostFor,
  pickDutyRate,
  proxyLandedCost,
  stockLandedCost,
  type FxBasis,
  type ProxyCostInput,
} from "../lib/importCost.ts";

/** CNY 1 = 200원 · USD 1 = 1,400원 → CNY 7 = USD 1 */
const CNY: FxBasis = { currency: "CNY", rate: 200, usdKrw: 1_400, asOf: "2026-10-10" };
const USD: FxBasis = { currency: "USD", rate: 1_400, usdKrw: null };

function proxy(over: Partial<ProxyCostInput> = {}): ProxyCostInput {
  return { unitPrice: 100, fx: CNY, platformShipping: 0, forwarderKrw: null, forwarderNeeded: false, hint: "화분", ...over };
}

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
}

test("관세율표 — 섬유 13% · 나머지 8%(행 구조로 바꿔도 같은 값)", () => {
  assert.deepEqual([pickDutyRate("극세사 이불").rate, pickDutyRate("극세사 이불").textile], [0.13, true]);
  assert.deepEqual([pickDutyRate("플라스틱 화분").rate, pickDutyRate("플라스틱 화분").label], [0.08, "소비재 기본 8%"]);
  // 기존 단품 계산(사입 하위 함수)도 그대로: 10,000 + 2,000 → CIF 12,000 · 관세 960 · 부가세 1,296
  const r = ok(landedCost({ priceKrw: 10_000, shippingKrw: 2_000, hint: "화분" }));
  assert.deepEqual([r.cif, r.duty, r.cost, r.vatPrepay], [12_000, 960, 12_960, 1_296]);
});

test("🔴 구매대행 소액면세 — 주문 1건 상품가 USD 149.99·150.00 면세, 150.01 과세(센트 반올림 비교)", () => {
  // CNY → 원 → USD: 1,049.93위안 = 209,986원 = USD 149.99
  const a = ok(proxyLandedCost(proxy({ unitPrice: 1_049.93 })));
  assert.deepEqual([a.deMinimis.goodsUsd, a.deMinimis.status, a.importTax], [149.99, "exempt", null]);
  const b = ok(proxyLandedCost(proxy({ unitPrice: 1_050 })));
  assert.deepEqual([b.deMinimis.goodsUsd, b.deMinimis.status], [150, "exempt"], "한도 이하는 면세(이하 포함)");
  const c = ok(proxyLandedCost(proxy({ unitPrice: 1_050.07, platformShipping: 10 })));
  assert.equal(c.deMinimis.goodsUsd, 150.01);
  assert.equal(c.deMinimis.status, "taxable");
  // 과세가격 = 상품가 + 운임 전체: 210,014 + 2,000 = 212,014 · 관세 8% 16,961 · 부가세 (212,014 + 16,961) × 10% = 22,898
  assert.deepEqual([c.importTax?.cif, c.importTax?.duty, c.importTax?.vat], [212_014, 16_961, 22_898]);
  assert.equal(c.customerPaysTax, true, "기본은 구매자가 수입자 — 구매자가 통관 때 낸다");
  assert.equal(c.lines.find((l) => l.key === "duty")?.inCost, false, "구매자 부담 세금은 판매자 원가가 아니다");
  assert.match(c.warnings[0]!, /구매자가 통관 때 관·부가세 39,859원/);
});

test("소액면세 판정은 운임을 뺀 상품가로 — 상품 USD 140 + 운임 USD 30 = 170 이어도 면세", () => {
  const r = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 140, platformShipping: 30 })));
  assert.deepEqual([r.deMinimis.goodsUsd, r.deMinimis.status], [140, "exempt"]);
  // 원가 = 196,000 + 42,000 + 매출 부가세 차이(238,000 ÷ 11 = 21,636)
  assert.deepEqual([r.goodsKrw, r.freightKrw, r.inputVatGap, r.cost], [196_000, 42_000, 21_636, 259_636]);
  const agency = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 140, platformShipping: 30, vatBasis: "agency_fee" })));
  assert.deepEqual([agency.inputVatGap, agency.cost], [0, 238_000], "대행수수료 과세가 인정되면 차이 없음");
});

test("미국 출발은 USD 200 — 단 목록통관 배제 품목은 150", () => {
  assert.equal(ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 199, shipFrom: "US" }))).deMinimis.status, "exempt");
  const over = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 201, shipFrom: "US" })));
  assert.deepEqual([over.deMinimis.limitUsd, over.deMinimis.status], [DE_MINIMIS_USD_US, "taxable"]);
  const excluded = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 199, shipFrom: "US", listClearanceExcluded: true })));
  assert.deepEqual([excluded.deMinimis.limitUsd, excluded.deMinimis.status], [DE_MINIMIS_USD, "taxable"], "건기식 등 별표1 배제 — 200 특례 없음");
  assert.equal(ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 199, shipFrom: "CN" }))).deMinimis.status, "taxable", "중국 출발은 150");
});

test("관부가세 포함 판매(taxBearer seller)면 세금이 원가에 들어간다", () => {
  // USD 200 · 운임 0 · 중국 출발: CIF 280,000 · 관세 22,400 · 부가세 30,240
  const r = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 200, taxBearer: "seller", vatBasis: "agency_fee" })));
  assert.deepEqual([r.importTax?.duty, r.importTax?.vat, r.cost, r.customerPaysTax], [22_400, 30_240, 332_640, false]);
  const customer = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 200, vatBasis: "agency_fee" })));
  assert.deepEqual([customer.cost, customer.customerPaysTax], [280_000, true]);
});

test("USD 환율이 없으면 소액면세 미확인 — 과세로 보고 세금 숫자를 보인다 · 한 주문 최대 개수", () => {
  const r = ok(proxyLandedCost(proxy({ fx: { ...CNY, usdKrw: null }, unitPrice: 100 })));
  assert.equal(r.deMinimis.status, "unknown");
  assert.equal(r.deMinimis.goodsUsd, null);
  assert.ok(r.importTax && r.importTax.duty > 0);
  assert.equal(r.lines.find((l) => l.key === "deMinimis")?.tag, "미확인");
  // USD 40 짜리는 한 주문 3개(120)까지 한도 안
  const m = ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 40 })));
  assert.equal(m.deMinimis.maxUnitsWithinLimit, 3);
  assert.ok(m.warnings.some((w) => w.includes("한 주문 3개까지")));
  // 묶음 2개 = 80 → 면세, 묶음 4개 = 160 → 과세
  assert.equal(ok(proxyLandedCost(proxy({ fx: USD, unitPrice: 40, unitsPerOrder: 4 }))).deMinimis.status, "taxable");
});

test("배대지가 필요한데 요금이 없으면 미확인(0 · 하한) — 있으면 가정", () => {
  const missing = ok(proxyLandedCost(proxy({ forwarderNeeded: true, forwarderKrw: null })));
  assert.equal(missing.shippingMissing, true);
  assert.equal(missing.lines.find((l) => l.key === "forwarder")?.tag, "미확인");
  const given = ok(proxyLandedCost(proxy({ forwarderNeeded: true, forwarderKrw: 7_300, vatBasis: "agency_fee" })));
  assert.deepEqual([given.freightKrw, given.cost, given.lines.find((l) => l.key === "forwarder")?.tag], [7_300, 27_300, "가정"]);
  assert.equal(given.lines.find((l) => l.key === "fx")?.tag, "확인");
  assert.match(given.lines.find((l) => l.key === "fx")!.note, /open\.er-api\.com/);
});

test("🔴 사입 — MOQ 로 올린 로트 원가 ÷ 수량 · 수입부가세는 운전자본 · 소액면세 없음", () => {
  // 10위안 × 100개(발주 50 → MOQ 100) = 200,000원(≈ USD 143 — 한도 아래여도 판매용 수입이라 과세)
  const r = ok(
    stockLandedCost({ unitPrice: 10, fx: CNY, moq: 100, orderQty: 50, platformShipping: 50, freightKrw: 100_000, customsFeeKrw: 30_000, inboundKrw: 20_000, hint: "화분" }),
  );
  assert.deepEqual([r.qty, r.moq, r.raisedToMoq], [100, 100, true]);
  // CIF 200,000 + 10,000 + 100,000 = 310,000 · 관세 24,800 · 부가세 33,480
  assert.deepEqual([r.goodsKrw, r.cif, r.duty, r.vatPrepay], [200_000, 310_000, 24_800, 33_480]);
  // 단가 = (310,000 + 24,800 + 30,000 + 20,000) ÷ 100 = 3,848 · 운전자본 = 384,800 + 33,480
  assert.deepEqual([r.cost, r.workingCapital], [3_848, 418_280]);
  assert.equal(r.lines.find((l) => l.key === "importVat")?.inCost, false);
  assert.ok(!("deMinimis" in r), "사입에는 소액면세 분기가 없다");
  assert.match(r.warnings[0]!, /50개가 최소 주문 수량보다 적어 100개로/);
});

test("사입 견적이 없으면 미확인 목록과 하한 표시", () => {
  const r = ok(stockLandedCost({ unitPrice: 10, fx: CNY, moq: null, freightKrw: null, customsFeeKrw: null, inboundKrw: null }));
  assert.equal(r.qty, 1);
  assert.deepEqual(r.missing, ["판매처 배송비", "국제 운임", "통관수수료", "국내 입고 운송"]);
  assert.equal(r.shippingMissing, true);
  assert.equal(r.cost, 2_000 + Math.round(2_000 * 0.08));
});

test("landedCostFor 는 모드로 가른다 · 상품가·환율이 없으면 계산하지 않는다", () => {
  assert.equal(landedCostFor("overseas_proxy", proxy()).mode, "overseas_proxy");
  assert.equal(landedCostFor("overseas_stock", { unitPrice: 1, fx: CNY, moq: 1, freightKrw: 0, customsFeeKrw: 0, inboundKrw: 0 }).mode, "overseas_stock");
  assert.equal(proxyLandedCost(proxy({ unitPrice: 0 })).ok, false);
  assert.equal(stockLandedCost({ unitPrice: 1, fx: { ...CNY, rate: 0 }, moq: 1, freightKrw: 0, customsFeeKrw: 0, inboundKrw: 0 }).ok, false);
});
