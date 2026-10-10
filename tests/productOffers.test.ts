import assert from "node:assert/strict";
import test from "node:test";

import { parseDanawaImage, parseDanawaOffers, MAX_OFFERS } from "../lib/marketSearch.ts";

/**
 * 실측 구조(2026-09-02, pcode=30983516)를 그대로 축약한 것.
 * 🔴 판매처 이름이 두 형태로 온다 — 작은 몰은 <span class="txt_logo">텍스트,
 *    쿠팡·롯데ON 같은 큰 몰은 <img alt="쿠팡"> 로고다. 하나만 읽으면 4곳 중 1곳만 잡힌다.
 */
const HTML = `
<div class="diff_item " data-linkProduct="TT4499_1">
  <div class="d_mall"><a class="link priceCompareBuyLink"><span class="txt_logo">데몬하우스</span></a></div>
  <div class="d_dsc"><div class="prc_line"><a class="priceCompareBuyLink">
    <span class="price lowest"><em class="prc_c">9,900</em>원</span></a>
    <span class="ship">(배송비 3,000원)</span></div>
  <div class="info_line"><a class="link priceCompareBuyLink">모벵스턴 스텐 수저통 키친 커트러리 홀더</a></div></div>
</div>
<div class="diff_item " data-linkProduct="TP40F_2">
  <div class="d_mall"><a class="link priceCompareBuyLink"><img src="//img.danawa.com/x.gif" alt="쿠팡"></a></div>
  <div class="d_dsc"><div class="prc_line"><a class="priceCompareBuyLink">
    <span class="price "><em class="prc_c">11,860</em>원</span></a>
    <span class="ship">(배송비 3,000원)</span></div>
  <div class="info_line"><a class="link priceCompareBuyLink">조리도구통 모벵스턴 스텐레스 수저통</a></div></div>
</div>
<div class="diff_item " data-linkProduct="LOTTE_3">
  <div class="d_mall"><a class="link priceCompareBuyLink"><img src="//img.danawa.com/y.gif" alt="롯데ON"></a></div>
  <div class="d_dsc"><div class="prc_line"><a class="priceCompareBuyLink">
    <span class="price "><em class="prc_c">10,900</em>원</span></a>
    <span class="ship">무료배송</span></div>
  <div class="info_line"><a class="link priceCompareBuyLink">모벵스턴 스텐 수저통</a></div></div>
</div>`;

test("판매처가 로고 이미지로 오든 텍스트로 오든 전부 읽는다", () => {
  const parsed = parseDanawaOffers(HTML, "30983516");
  assert.equal(parsed.sellerCount, 3, "텍스트만 읽으면 1곳만 잡힌다(실사고)");
  assert.deepEqual(
    parsed.offers.map((o) => o.mall),
    ["데몬하우스", "롯데ON", "쿠팡"],
    "가격 오름차순",
  );
});

test("쿠팡 실판매가를 따로 뽑는다 — 우리가 파는 곳이라 진입가의 기준이다", () => {
  const parsed = parseDanawaOffers(HTML, "30983516");
  assert.equal(parsed.coupang?.lowest, 11_860);
  assert.equal(parsed.coupang?.listings, 1);
  // 검색 대표가는 9,900원이지만 우리 기준은 쿠팡의 11,860원이다.
  assert.notEqual(parsed.coupang?.lowest, parsed.offers[0].price);
});

test("무료배송과 배송비 미표기를 구별한다 — 후자를 0으로 적으면 원가가 낮게 보인다", () => {
  const parsed = parseDanawaOffers(HTML, "30983516");
  assert.equal(parsed.offers.find((o) => o.mall === "롯데ON")!.shippingFee, 0, "무료배송은 0");
  assert.equal(parsed.offers.find((o) => o.mall === "데몬하우스")!.shippingFee, 3_000);

  const noShip = parseDanawaOffers(
    `<div class="diff_item "><div class="d_mall"><span class="txt_logo">몰</span></div>
     <div class="prc_line"><em class="prc_c">5,000</em>원</div></div>`,
    "1",
  );
  assert.equal(noShip.offers[0].shippingFee, null, "표기가 없으면 모름이지 0이 아니다");
});

test("조건부 무료의 최소 주문액·추가 지역비를 판매처 배송비로 읽지 않는다", () => {
  for (const shipping of ["30,000원 이상 무료배송", "배송비 3,000원 / 30,000원 이상 무료", "조건부 무료배송", "도서산간 3,000원 추가", "착불 협의"]) {
    const html = `<div class="diff_item"><span class="txt_logo">몰</span><em class="prc_c">9,900</em><span class="ship">${shipping}</span></div>`;
    const parsed = parseDanawaOffers(html, "1");
    assert.equal(parsed.offers[0].shippingFee, null, shipping);
    assert.equal(parsed.lowestTotal, null, shipping);
  }
});

test("실부담 최저가는 배송비를 더해서 고른다", () => {
  const parsed = parseDanawaOffers(HTML, "30983516");
  // 데몬하우스 9,900+3,000=12,900 · 롯데ON 10,900+0=10,900 · 쿠팡 11,860+3,000=14,860
  assert.equal(parsed.lowestTotal, 10_900, "표시가 최저(9,900)가 아니라 실부담 최저다");
});

test("배송비 미상은 실부담 최저가 통계에 무료로 포함하지 않는다", () => {
  const html = `<div class="diff_item"><span class="txt_logo">미확인몰</span><em class="prc_c">1,000</em></div>`;
  assert.equal(parseDanawaOffers(html, "1").lowestTotal, null);
  assert.equal(parseDanawaOffers(html + HTML, "1").lowestTotal, 10_900);
});

test("판매처 수는 자르기 전 개수를 유지한다 — 경쟁 강도를 축소하지 않는다", () => {
  const many = Array.from({ length: 120 }, (_, i) =>
    `<div class="diff_item "><div class="d_mall"><span class="txt_logo">몰${i}</span></div>
     <div class="prc_line"><em class="prc_c">${1_000 + i}</em>원</div></div>`,
  ).join("");
  const parsed = parseDanawaOffers(many, "1");
  assert.equal(parsed.sellerCount, 120, "실측에서 한 상품에 1,000곳까지 붙었다");
  assert.equal(parsed.offers.length, MAX_OFFERS, "표시는 상한까지만");
});

test("상품명은 판매처 링크가 아니라 info_line 에서 읽는다", () => {
  const parsed = parseDanawaOffers(HTML, "30983516");
  assert.match(parsed.offers.find((o) => o.mall === "쿠팡")!.title ?? "", /수저통/);
});

test("상품 사진은 상품 페이지에서만 나온다 — 검색·판매처목록에는 없다", () => {
  // 🔴 실측(2026-09-02): 검색 결과는 noImg_160.gif 자리표시자, 판매처 목록 AJAX 는
  //    판매처 로고(cmpny_info/images/*_logo.gif)만 준다. 실사진은 상품 페이지의 og:image 다.
  const page = `<meta property="og:image" content="https://img.danuri.io/catalog-image/516/983/030/x.jpg?shrink=160:160&_v=1">`;
  assert.equal(
    parseDanawaImage(page),
    "https://img.danuri.io/catalog-image/516/983/030/x.jpg?shrink=500:*&_v=1",
    "160px 로는 눈으로 대조가 안 된다 — 더 큰 판으로 바꿔 받는다",
  );

  const offersHtml = `<img src="//img.danawa.com/cmpny_info/images/TP40F_logo.gif" alt="쿠팡">`;
  assert.equal(parseDanawaImage(offersHtml), null, "판매처 로고를 상품 사진으로 착각하면 안 된다");
});

test("og:image 가 없으면 카탈로그 이미지에서 줍되 배너·아이콘은 거른다", () => {
  const html = `
    <img src="//img.danawa.com/img/prod/ajungdang_banner/blog_top.jpg">
    <img src="//img.danuri.io/catalog-image/1/2/3/real.jpg?shrink=80:80&_v=9">`;
  assert.equal(parseDanawaImage(html), "https://img.danuri.io/catalog-image/1/2/3/real.jpg?shrink=500:*&_v=9");
});

test("사진이 없어도 판매처 목록은 살아 있어야 한다", () => {
  const parsed = parseDanawaOffers(HTML, "30983516");
  assert.equal(parsed.image, null, "이 조각에는 og:image 가 없다");
  assert.equal(parsed.sellerCount, 3, "그래도 판매처는 다 읽힌다");
});
