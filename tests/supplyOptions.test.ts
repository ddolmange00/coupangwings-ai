import assert from "node:assert/strict";
import test from "node:test";

import {
  compareSupply,
  describeQuality,
  domesticOption,
  isOverseasProductUrl,
  keepOverseasProducts,
  overseasOption,
  parseMoq,
  qualityScore,
  toSupplySource,
  type SupplyOption,
} from "../lib/supplyOptions.ts";

const loose = { maxMoq: null, maxInitialCapital: null, allow: { consign: true, purchase: true, overseas: true } };

test("실질 원가로 줄 세운다 — 표시가로 세우면 틀린다", () => {
  // 해외는 관세·부가세가 붙고, 국내는 셀러가 배송비를 문다. 표시가만 보면 순서가 뒤집힌다.
  const options: SupplyOption[] = [
    domesticOption({ source: "도매매", title: "국내", url: "u", price: 5_900, shipFee: 3_000, shipBearer: "P", moq: 1 }),
    overseasOption({ title: "1688", site: "1688", url: "https://1688.com/x", priceKrw: 985, landedKrw: 1_180, shippingMissing: true })!,
  ];
  // 표시가는 985 < 5,900 이고 실질도 1,180 < 8,900 이다 — 다만 비교는 실질로 한다.
  assert.equal(options[0].landedCost, 8_900, "국내는 매입가 + 셀러 부담 배송비");
  assert.equal(options[1].landedCost, 1_180, "해외는 관세 반영 원가");

  const { best, bestReason } = compareSupply(options, loose);
  assert.equal(best?.source, "1688");
  assert.match(bestReason ?? "", /2위\(도매매/, "2등과 얼마 차이인지까지 말한다");
  assert.match(bestReason ?? "", /하한/, "국제배송비가 빠진 값이라는 것을 숨기지 않는다");
});

test("🔴 '가장 싼 것'이 아니라 '살 수 있는 것 중 가장 싼 것'이다", () => {
  // 1688 은 1000件 단위가 흔하다 — 못 사는 가격은 최선이 될 수 없다.
  const options: SupplyOption[] = [
    { source: "1688", title: "공장가", url: "u", price: 985, landedCost: 1_180, costIsFloor: true, moq: 1_000, initialCapital: 1_180_000, rating: null, reviewCount: null, notes: [] },
    domesticOption({ source: "도매매", title: "국내", url: "u", price: 5_900, shipFee: 0, shipBearer: "C", moq: 1 }),
  ];
  const { best, excluded } = compareSupply(options, { ...loose, maxMoq: 10 });
  assert.equal(best?.source, "도매매", "못 사는 것이 최선이 될 수 없다");
  assert.equal(excluded.length, 1);
  assert.match(excluded[0].why, /최소주문 1,000개/, "왜 뺐는지를 숫자로 말한다");
});

test("초기 발주금 상한도 건다 — 싸도 돈이 묶이면 못 산다", () => {
  const options: SupplyOption[] = [
    { source: "1688", title: "싼데 많이 사야 함", url: "u", price: 500, landedCost: 600, costIsFloor: false, moq: 500, initialCapital: 300_000, rating: null, reviewCount: null, notes: [] },
    domesticOption({ source: "도매꾹", title: "국내", url: "u", price: 3_000, shipFee: 0, shipBearer: "C", moq: 2 }),
  ];
  const { best, excluded } = compareSupply(options, { ...loose, maxInitialCapital: 100_000 });
  assert.equal(best?.source, "도매꾹");
  assert.match(excluded[0].why, /초기 발주금 300,000원/);
});

test("위탁은 초기 발주금이 0이다 — 사입과 부담이 다르다", () => {
  const 위탁 = domesticOption({ source: "도매매", title: "x", url: "u", price: 5_000, shipFee: 0, shipBearer: "C", moq: 3 });
  const 사입 = domesticOption({ source: "도매꾹", title: "x", url: "u", price: 5_000, shipFee: 0, shipBearer: "C", moq: 3 });
  assert.equal(위탁.initialCapital, 0, "위탁은 재고를 안 갖는다");
  assert.equal(사입.initialCapital, 15_000, "매입가 × 최소주문");
});

test("착불 배송비는 우리 원가가 아니다", () => {
  const 선불 = domesticOption({ source: "도매매", title: "x", url: "u", price: 5_000, shipFee: 3_000, shipBearer: "P", moq: 1 });
  const 착불 = domesticOption({ source: "도매매", title: "x", url: "u", price: 5_000, shipFee: 3_000, shipBearer: "C", moq: 1 });
  assert.equal(선불.landedCost, 8_000);
  assert.equal(착불.landedCost, 5_000, "착불은 구매자가 낸다");
});

test("배송비를 모르면 원가가 하한이라고 표시한다 — 0으로 두고 확정하지 않는다", () => {
  const o = domesticOption({ source: "도매매", title: "x", url: "u", price: 5_000, shipFee: null, shipBearer: "P", moq: 1 });
  assert.equal(o.costIsFloor, true);
  assert.match(o.notes.join(" "), /배송비가 매물에 없어/);
});

test("사이트를 우리 어휘로 판별한다 — 모르는 곳은 억지로 끼워 넣지 않는다", () => {
  assert.equal(toSupplySource("1688", "https://detail.1688.com/x"), "1688");
  assert.equal(toSupplySource(null, "https://www.aliexpress.com/item/1"), "알리익스프레스");
  assert.equal(toSupplySource("Temu", "https://temu.com/x"), "테무");
  assert.equal(toSupplySource(null, "https://alibaba.com/p"), "알리바바");
  assert.equal(toSupplySource("타오바오", "https://item.taobao.com/x"), "타오바오");
  assert.equal(toSupplySource("듣보사이트", "https://unknown.example/x"), null, "모르면 null — 추측해서 넣지 않는다");
});

test("원가를 못 세운 후보는 최선이 될 수 없다 — 0원이 최저가로 뽑히면 안 된다", () => {
  const options: SupplyOption[] = [
    overseasOption({ title: "가격 미확인", site: "temu", url: "https://temu.com/x", priceKrw: null, landedKrw: null, shippingMissing: true })!,
    domesticOption({ source: "도매매", title: "국내", url: "u", price: 5_000, shipFee: 0, shipBearer: "C", moq: 1 }),
  ];
  const { best, excluded } = compareSupply(options, loose);
  assert.equal(best?.source, "도매매");
  assert.match(excluded[0].why, /원가를 계산하지 못했습니다/);
});

test("도매매를 논외로 치지 않는다 — 후보로 두되 최선일 때만 뽑힌다", () => {
  // 대표님 지침: "도매매도 논외로 치기보다는 후보로 두긴 두되, 가장 좋은거를 강조."
  const options: SupplyOption[] = [
    domesticOption({ source: "도매매", title: "국내 싼 것", url: "u", price: 800, shipFee: 0, shipBearer: "C", moq: 1 }),
    overseasOption({ title: "1688", site: "1688", url: "https://1688.com/x", priceKrw: 985, landedKrw: 1_180, shippingMissing: true })!,
  ];
  const { best, options: sorted } = compareSupply(options, loose);
  assert.equal(best?.source, "도매매", "국내가 더 싸면 국내가 최선이다");
  assert.equal(sorted.length, 2, "진 쪽도 목록에 남는다 — 비교를 볼 수 있어야 한다");
});

test("🔴 값이 비슷하면 품질이 이긴다 — 싸다고 샀다가 개판이면 반품이다", () => {
  // 대표님 지침(2026-09-03): "무조건 싸다고 좋은게 아니라 후기나 품질도 봐야해."
  // 반품 한 건은 그 상품 여러 개의 마진을 지운다.
  const cheapBad: SupplyOption = {
    source: "테무", title: "싼데 별점 낮음", url: "u", price: 1_000, landedCost: 1_200,
    costIsFloor: false, moq: null, initialCapital: null, rating: 3.2, reviewCount: 500, notes: [],
  };
  const pricierGood: SupplyOption = {
    source: "알리익스프레스", title: "조금 비싼데 별점 높음", url: "u", price: 1_200, landedCost: 1_400,
    costIsFloor: false, moq: null, initialCapital: null, rating: 4.8, reviewCount: 2_000, notes: [],
  };
  const { best, bestReason } = compareSupply([cheapBad, pricierGood], loose);
  assert.equal(best?.source, "알리익스프레스", "17% 비싸지만 별점이 훨씬 낫다");
  assert.match(bestReason ?? "", /최저가\(테무/, "최저가를 제친 이유를 반드시 말한다");
  assert.match(bestReason ?? "", /4\.8/, "무엇이 나은지 숫자로 말한다");
});

test("값 차이가 크면 품질이 좋아도 최저가가 이긴다 — 품질이 가격을 무한정 이기지 않는다", () => {
  const muchCheaper: SupplyOption = {
    source: "1688", title: "훨씬 쌈", url: "u", price: 1_000, landedCost: 1_200,
    costIsFloor: false, moq: null, initialCapital: null, rating: 4.0, reviewCount: 100, notes: [],
  };
  const wayPricier: SupplyOption = {
    source: "알리익스프레스", title: "별점 최고인데 3배", url: "u", price: 3_000, landedCost: 3_600,
    costIsFloor: false, moq: null, initialCapital: null, rating: 5.0, reviewCount: 5_000, notes: [],
  };
  const { best } = compareSupply([muchCheaper, wayPricier], loose);
  assert.equal(best?.source, "1688", "25% 폭 밖이면 값이 이긴다");
});

test("리뷰가 적으면 별점을 그대로 믿지 않는다 — 5.0 인데 2건이면 그건 평점이 아니다", () => {
  const thin: SupplyOption = {
    source: "테무", title: "별점 5.0 리뷰 2건", url: "u", price: 1_000, landedCost: 1_200,
    costIsFloor: false, moq: null, initialCapital: null, rating: 5.0, reviewCount: 2, notes: [],
  };
  const solid: SupplyOption = {
    source: "알리익스프레스", title: "별점 4.5 리뷰 3000건", url: "u", price: 1_000, landedCost: 1_300,
    costIsFloor: false, moq: null, initialCapital: null, rating: 4.5, reviewCount: 3_000, notes: [],
  };
  assert.ok(qualityScore(solid) > qualityScore(thin), "표본이 두꺼운 4.5 가 얇은 5.0 을 이긴다");
  assert.match(describeQuality(thin), /표본이 적어 믿기 어렵습니다/);
});

test("🔴 품질을 모르는 것은 '나쁨'이 아니라 '중립'이다 — 국내 도매가 통째로 밀리면 안 된다", () => {
  // 도매꾹·도매매는 상품 평점을 주지 않는다. 0 점으로 두면 별점 3.1 짜리 해외보다 밀린다.
  const 국내 = domesticOption({ source: "도매매", title: "평점 없음", url: "u", price: 1_000, shipFee: 0, shipBearer: "C", moq: 1 });
  const 나쁜해외: SupplyOption = {
    source: "테무", title: "별점 3.1", url: "u", price: 1_000, landedCost: 1_100,
    costIsFloor: false, moq: null, initialCapital: null, rating: 3.1, reviewCount: 1_000, notes: [],
  };
  assert.equal(국내.rating, null, "없는 것을 0 으로 꾸미지 않는다");
  assert.ok(qualityScore(국내) > qualityScore(나쁜해외), "모르는 것이 측정된 나쁨보다는 낫다");
  assert.equal(describeQuality(국내), "미확인");
});

test("별점 하한은 측정된 것만 뺀다 — 평점 없는 국내를 같이 빼면 매입처가 사라진다", () => {
  const 국내 = domesticOption({ source: "도매매", title: "평점 없음", url: "u", price: 5_000, shipFee: 0, shipBearer: "C", moq: 1 });
  const 나쁜해외: SupplyOption = {
    source: "테무", title: "별점 3.0", url: "u", price: 1_000, landedCost: 1_100,
    costIsFloor: false, moq: null, initialCapital: null, rating: 3.0, reviewCount: 500, notes: [],
  };
  const { best, excluded } = compareSupply([국내, 나쁜해외], { ...loose, minRating: 4.0 });
  assert.equal(best?.source, "도매매", "평점을 모르는 것은 남는다");
  assert.equal(excluded.length, 1);
  assert.match(excluded[0].why, /별점 3\.0 — 하한 4\.0 미만/);
});

test("리뷰 하한도 측정된 것만 건다", () => {
  const thin: SupplyOption = {
    source: "테무", title: "리뷰 3건", url: "u", price: 1_000, landedCost: 1_100,
    costIsFloor: false, moq: null, initialCapital: null, rating: 4.9, reviewCount: 3, notes: [],
  };
  const { excluded } = compareSupply([thin], { ...loose, minReviews: 50 });
  assert.equal(excluded.length, 1);
  assert.match(excluded[0].why, /리뷰 3건 — 하한 50건 미만이라 별점을 믿기 어렵습니다/);
});

test("🔴 해외 주소 — 상품 상세만 통과, 카테고리·검색 페이지는 버린다(초안 alternatives 실측 모양)", () => {
  // 상품 상세 — 주소에 상품 번호가 박혀 있다
  for (const url of [
    "https://www.aliexpress.com/item/1005009554283085.html",
    "https://he.aliexpress.com/item/3256812392860619.html",
    "https://www.alibaba.com/product-detail/Wholesale-Direct-Sales-Marble-Glaze-Ceramic_1600441630540.html",
    "https://germany.alibaba.com/product-detail/Factory-Direct-Supply-Custom-Golf-Shoes_1601774024561.html",
    "https://www.alibaba.com/product-introduction/Narrow-Slim-Floor-Storage-Cabinet-Two_1601177679922.html",
    "https://www.temu.com/ae/adorable-small--pouch-featuring-a-keychain-and-card-holder-g-601100267732951.html",
    "https://detail.1688.com/offer/672013495316.html",
    "https://item.taobao.com/item.htm?id=123456789",
    "https://pcdetail.taobao.com/a291QUlVYjRrL1NwRnhVSmV3dXlRQT09.html",
  ]) assert.equal(isOverseasProductUrl(url), true, url);
  // 카테고리·검색·키워드 모음 — 목록 한 칸의 값이라 그 상품을 그 값에 산다는 근거가 아니다
  for (const url of [
    "https://www.alibaba.com/wholesale/knife-block.html",
    "https://www.alibaba.com/countrysearch/CN/knife-block.html",
    "https://www.alibaba.com/discover/knife-block",
    "https://electronics.alibaba.com/product/cheap-cell-phone-stand",
    "https://wiki.1688.com/en/knife-block.html",
    "https://s.1688.com/kq/-B3F6BFDAD7D4B6AFD5CAC5F1.html",
    "https://www.1688.com/market/-B1A3CEC2B4FC.html",
    "https://air.1688.com/app/1688-global/dpa-page/dpa.html?offerId=672013495316",
    "https://www.taobao.com/list/product/%E5%BC%80%E4%B8%9A%E8%8A%B1%E7%9B%86.htm",
    "https://world.taobao.com/product/%E6%8B%BC%E8%A3%85.htm",
    "https://www.aliexpress.com/w/wholesale-tin-foil.html",
    "https://www.aliexpress.com/store/1103620871",
    "https://www.temu.com/cervical-neck-pillow-ergonomic-contour-neck-pillows",
    "https://seller.alibaba.com/blogs/x",
    "",
    "not a url",
  ]) assert.equal(isOverseasProductUrl(url), false, url);
});

test("해외 검색 결과 거르기 — 버린 수를 매입처별 사유로 남긴다", () => {
  const { kept, dropped, note } = keepOverseasProducts([
    { url: "https://www.aliexpress.com/item/1.html", site: "AliExpress" },
    { url: "https://www.alibaba.com/wholesale/x.html", site: "Alibaba" },
    { url: "https://www.alibaba.com/countrysearch/CN/x.html", site: "Alibaba" },
    { url: "https://wiki.1688.com/en/x.html", site: "1688" },
    { url: null, site: null },
  ]);
  assert.deepEqual(kept.map((x) => x.url), ["https://www.aliexpress.com/item/1.html"]);
  assert.equal(dropped, 4);
  assert.equal(note, "상품 상세가 아닌 주소(카테고리·검색 페이지) 4건 제외 — 알리바바 2 · 1688 1 · 주소 없음 1");
  assert.equal(keepOverseasProducts([{ url: "https://detail.1688.com/offer/9.html", site: "1688" }]).note, null, "버린 것이 없으면 사유도 없다");
});

test("해외 MOQ 표기에서 수를 읽는다 — 없으면 모름(null)", () => {
  assert.equal(parseMoq("1000件"), 1000);
  assert.equal(parseMoq("MOQ: 1,000 pieces"), 1000);
  assert.equal(parseMoq("2 pieces"), 2);
  assert.equal(parseMoq("Min. order"), null);
  assert.equal(parseMoq("0件"), null);
  assert.equal(parseMoq(null), null);
});
