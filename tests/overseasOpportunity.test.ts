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

test("🔴 해외 신규상품의 국내 시세는 키워드 표본이다 — 판매가 예측이 아니라 판매가 미상·판단 보류(국내와 같은 규칙)", () => {
  // 규칙 변경(대표님 2026-09-24): 판매가 = 국내 동일상품가 → 같은 종류 상품군(밴드) 중앙값 → 미상.
  //    이 스냅샷(market)은 키워드로 모은 국내 시세라 다른 물건이 섞인다 — 예전에는 그 중앙값을 추천 판매가로 냈다.
  const result = assessOverseasOpportunity(item(), market);
  assert.equal(result.marketSampleN, 8);
  assert.equal(result.soldSampleN, 3);
  assert.ok((result.landedCostKrw ?? 0) > 2_400);
  assert.ok(result.floorPrice != null, "수입원가를 알면 최소마진가(문턱)는 있다");
  assert.equal(result.judge.basis, "unknown");
  assert.equal(result.judge.judgement, "판단 보류");
  assert.equal(result.judge.price, null, "키워드 시세 중앙값·최소마진가로 판매가를 채우지 않는다");
  assert.equal(result.judge.minMarginPrice, result.floorPrice, "화면 문턱과 판정 문턱이 같은 값");
  assert.equal(result.judge.basisLabel, "판매가 미상 — 국내 키워드 시세 8건 중앙값 6,700원(키워드로 모은 표본이라 같은 종류 판매가 예측이 아님)");
  // 국내 시세가 없으면 참고 라벨도 없다
  const bare = assessOverseasOpportunity(item(), []);
  assert.equal(bare.judge.judgement, "판단 보류");
  assert.match(bare.judge.basisLabel, /^판매가 미상 — 국내에 같은 상품도 같은 종류 상품군도 확인하지 못했습니다/);
  // 원화 환산가가 없으면 수입원가 미확인 사유
  const noFx = assessOverseasOpportunity(item({ priceKrw: null, fxRate: null }), market);
  assert.match(noFx.judge.reason, /^수입원가 미확인 — /);
  assert.equal(noFx.floorPrice, null);
});

test("국제배송비가 없으면 원가는 하한으로 계산하고 그렇다고 적는다", () => {
  const result = assessOverseasOpportunity(item({ shippingPrice: null }), market);
  assert.equal(result.shippingMissing, true);
  assert.ok(result.landedCostKrw != null, "배송비 제외 하한 원가는 계산한다");
  assert.match(result.note, /국제배송비 미확정 — 현재 수입원가는 하한입니다/);
});

test("국내 시장 중앙값은 짝수 표본이면 가운데 두 값의 평균이다 — 상품 단계와 같은 잣대", () => {
  // 5,500 · 5,900 · 6,200 · 6,500 · 6,900 · 7,200 · 7,500 · 7,900 → (6,500 + 6,900) ÷ 2
  const result = assessOverseasOpportunity(item(), market);
  assert.equal(result.marketMedian, 6_700);
});

test("해외 최소마진은 정책의 해외 기준(15%) — 판단 보류 사유에 그 문턱을 싣는다", () => {
  const result = assessOverseasOpportunity(item(), market);
  assert.equal(result.minMarginRate, PRODUCT_MARGIN_POLICY.minimumOverseas);
  assert.match(result.judge.reason, /최소마진가 [\d,]+원/, "판단 보류 사유에 해외 기준 문턱을 싣는다");
  assert.equal(result.priceGapWarning, false);
});

test("국내 중앙값 ÷ 수입원가가 비현실적이면 경고하되 후보는 남긴다", () => {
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
  assert.match(result.note, /번역·상품군 불일치 가능 — 사람 확인 필요/);
  assert.equal(result.marketSampleN, 8, "후보에서 지우지 않는다 — 신규 발굴 lane 을 유지한다");
  assert.equal(result.judge.judgement, "판단 보류");
});

// --- CP-28 해외 매입 방식별 판정 ---------------------------------------------------

const FEE = { rate: 0.078, source: "coupang-path" as const, label: "시험용 7.8%" };

test("🔴 운영자가 붙인 국내 동일상품(리뷰 ≥ 1)이면 판단 보류가 아니다 — 방식별 원가·카테고리 수수료·추천가", () => {
  const same = { url: "https://www.coupang.com/vp/products/1", price: 15_000, reviewCount: 12, shippingFee: 0, title: "플라스틱 화분" };
  const r = assessOverseasOpportunity(item(), market, { same, fee: FEE, usdKrw: 1_400, proxy: { forwarderKrw: 5_000 } });
  assert.equal(r.same?.url, same.url);
  assert.equal(r.judge.basis, "same");
  assert.notEqual(r.judge.judgement, "판단 보류");
  const p = r.modes.overseas_proxy;
  // 구매대행 1건 = 상품 2,400 + 판매처 배송 600 + 배대지 5,000 + 매출 부가세 차이 8,000 ÷ 11 = 727
  assert.equal(p.costKrw, 8_727);
  assert.equal(p.deMinimis?.status, "exempt");
  assert.equal(p.judge.judgement, "추천");
  assert.equal(p.pricing?.fee.rate, 0.078, "판정·추천가가 카테고리 수수료를 쓴다");
  assert.equal(p.pricing?.salePrice, 14_900, "동일상품 합계 15,000원 바로 아래 100원 단위(lib/pricing.ts)");
  assert.ok(p.breakdown.every((l) => ["확인", "가정", "미확인"].includes(l.tag)));
  assert.ok(p.judge.assumptions.some((a) => a.includes("매출 부가세 차이")));
  // 사입 — MOQ 2개 로트, 견적 미입력은 하한
  const s = r.modes.overseas_stock;
  assert.equal(s.lot?.qty, 2);
  assert.ok(s.warnings.some((w) => w.includes("국내 출고 택배비 미입력")));
});

test("동일상품 리뷰 0 이어도 동일상품 기준(대표님 2026-10-18 — 판매 흔적 규칙 폐기) · 주소가 없거나 이상하면 근거로 쓰지 않는다", () => {
  const listed = assessOverseasOpportunity(item(), market, { same: { url: "https://x.example/p", price: 15_000, reviewCount: 0 }, usdKrw: 1_400 });
  assert.equal(listed.judge.basis, "same");
  assert.notEqual(listed.judge.judgement, "판단 보류");
  assert.match(listed.judge.basisLabel, /리뷰 0건/);
  assert.equal(listed.modes.overseas_proxy.judge.basis, "same");
  assert.equal(listed.modes.overseas_proxy.judge.judgement, "추천");
  const bad = assessOverseasOpportunity(item(), market, { same: { url: "javascript:alert(1)", price: 15_000, reviewCount: 9 } });
  assert.equal(bad.same, null);
  assert.equal(bad.judge.basis, "unknown");
});

test("🔴 구매대행 주문 1건 상품가가 USD 150 을 넘으면 구매자 세금 부담 — 비추천 · 추천가 없음", () => {
  const pricey = item({ platform: "aliexpress", currency: "USD", priceMin: 200, priceKrw: 280_000, fxRate: 1_400, shippingPrice: 0 });
  const r = assessOverseasOpportunity(pricey, market, { same: { url: "https://x.example/p", price: 900_000, reviewCount: 40 } });
  const p = r.modes.overseas_proxy;
  assert.equal(p.customerPaysTax, true);
  assert.equal(p.judge.judgement, "비추천");
  assert.match(p.judge.reason, /USD 200\.00 > 소액면세 한도 USD 150/);
  assert.equal(p.pricing, null);
  // 관부가세 포함 판매로 바꾸면 세금이 원가에 들어가고 다시 판정한다
  const seller = assessOverseasOpportunity(pricey, market, { same: { url: "https://x.example/p", price: 900_000, reviewCount: 40 }, proxy: { taxBearer: "seller" } });
  assert.equal(seller.modes.overseas_proxy.customerPaysTax, false);
  assert.equal(seller.modes.overseas_proxy.judge.judgement, "추천");
  assert.ok(seller.modes.overseas_proxy.costKrw! > p.costKrw!);
});

test("USD 환율이 없으면 구매대행 소액면세 미확인 — 추천을 판단 보류로 낮춘다", () => {
  const r = assessOverseasOpportunity(item(), market, { same: { url: "https://x.example/p", price: 50_000, reviewCount: 3 } });
  assert.equal(r.modes.overseas_proxy.deMinimis?.status, "unknown");
  assert.equal(r.modes.overseas_proxy.judge.judgement, "판단 보류");
  assert.match(r.modes.overseas_proxy.judge.reason, /^소액면세 판정 불가/);
});
