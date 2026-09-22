import assert from "node:assert/strict";
import test from "node:test";
import { assessOverseasOpportunity } from "../lib/overseasOpportunity.ts";
import type { SourceItem } from "../lib/multiSource.ts";
import { IMPLAUSIBLE_RATIO } from "../lib/productResolve.ts";
import { PRODUCT_MARGIN_POLICY } from "../lib/sourcingPolicy.ts";

function item(over: Partial<SourceItem> = {}): SourceItem {
  return {
    id: "1688:1",
    platform: "1688",
    title: "简约塑料花盆",
    priceMin: 12,
    priceMax: null,
    currency: "CNY",
    priceKrw: 2_400,
    fxRate: 200,
    shippingPrice: 3,
    minOrderQty: 2,
    seller: "factory",
    rating: 4.8,
    reviewCount: 30,
    salesText: "1000+ sold",
    url: "https://example.com/p",
    image: "",
    category: "花盆",
    brand: "",
    maker: "",
    discountText: "",
    collectedAt: "2026-09-21T00:00:00.000Z",
    matchStatus: "matched",
    matchScore: 1,
    matchReason: "키워드 상품군 일치",
    ...over,
  };
}

const market = [5_500, 5_900, 6_200, 6_500, 6_900, 7_200, 7_500, 7_900].map(
  (price, index) =>
    item({
      id: `naver:${index}`,
      platform: "naver",
      title: `화분 ${index}`,
      priceMin: price,
      currency: "KRW",
      priceKrw: price,
      fxRate: 1,
      shippingPrice: 0,
      reviewCount: index < 3 ? 10 : 0,
    }),
);

test("해외 신규상품은 키워드 국내 시장과 비교해 strong/viable 사업성을 계산한다", () => {
  const result = assessOverseasOpportunity(item(), market);
  assert.equal(result.marketSampleN, 8);
  assert.equal(result.soldSampleN, 3);
  assert.ok((result.landedCostKrw ?? 0) > 2_400);
  assert.ok(result.floorPrice != null);
  assert.ok(result.suggestedPrice != null);
  assert.ok((result.marginRate ?? 0) >= 0.10);
  assert.ok(["strong", "viable", "watch"].includes(result.viability));
});

test("국제배송비가 없으면 후보는 계산하되 자동등록만 보류한다", () => {
  const result = assessOverseasOpportunity(item({ shippingPrice: null }), market);
  assert.equal(result.shippingMissing, true);
  assert.ok(result.landedCostKrw != null, "배송비 제외 하한 원가는 계산한다");
  assert.equal(result.autoReady, false, "배송비 미확정 상태를 자동 등록으로 넘기지 않는다");
  assert.match(result.note, /국제배송비 미확정/);
});

test("국내 시장 중앙값은 짝수 표본이면 가운데 두 값의 평균이다 — 상품 단계와 같은 잣대", () => {
  // 5,500 · 5,900 · 6,200 · 6,500 · 6,900 · 7,200 · 7,500 · 7,900 → (6,500 + 6,900) ÷ 2
  const result = assessOverseasOpportunity(item(), market);
  assert.equal(result.marketMedian, 6_700);
});

test("해외 최소마진은 정책의 해외 기준(15%)이고 strong·viable 만 자동 등록 준비가 된다", () => {
  const result = assessOverseasOpportunity(item(), market);
  assert.equal(result.minMarginRate, PRODUCT_MARGIN_POLICY.minimumOverseas);
  assert.ok(["strong", "viable"].includes(result.viability), `실제 ${result.viability}`);
  assert.equal(result.priceGapWarning, false);
  assert.equal(result.autoReady, true);

  // 판매흔적이 없으면 watch — 정책상 자동에서 뺀다.
  const unsold = market.map((row) => ({ ...row, reviewCount: 0 }));
  const watch = assessOverseasOpportunity(item(), unsold);
  assert.equal(watch.viability, "watch");
  assert.equal(watch.autoReady, false, "watch 는 자동 등록 준비가 아니다");
});

test("국내 중앙값 ÷ 수입원가가 비현실적이면 경고하고 자동에서 빼되 후보는 남긴다", () => {
  // 🔴 실사고(2026-09-02): "칼꽂이"가 "knife sharpener"로 오역돼 831원 숫돌이 마진 78%로 표시됐다.
  const sharpener = item({ title: "Diamond Sharpening Stone", priceMin: 3, priceKrw: 600, shippingPrice: 0.5 });
  const result = assessOverseasOpportunity(sharpener, market);
  assert.ok(result.landedCostKrw != null);
  assert.ok(
    result.marketMedian! / result.landedCostKrw! > IMPLAUSIBLE_RATIO,
    `중앙값 ${result.marketMedian} ÷ 원가 ${result.landedCostKrw}`,
  );
  assert.equal(result.priceGapWarning, true);
  assert.ok(result.priceGapRatio! > IMPLAUSIBLE_RATIO);
  assert.equal(result.autoReady, false, "사람이 확인하기 전에는 자동으로 넘기지 않는다");
  assert.match(result.note, /번역·상품군 불일치 가능 — 사람 확인 필요/);
  assert.equal(result.marketSampleN, 8, "후보에서 지우지 않는다 — 신규 발굴 lane 을 유지한다");
  assert.ok(result.suggestedPrice != null);
});
