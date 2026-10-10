import assert from "node:assert/strict";
import { isNaverRelayUrl, marketLink, naverSearchUrl, pickMarketLink } from "../lib/marketLinks.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BrightDataPilotBudget,
  CrawlThrottle,
  parseBrightDataResponse,
  parseDanawaCategoryPath,
  parseDanawaHtml,
  parseRobotsPolicy,
  parseSerpApiResponse,
  runMarketProviderWaterfall,
  type ShopItem,
} from "../lib/marketSearch.ts";

function products(count: number, prefix = "상품"): ShopItem[] {
  return Array.from({ length: count }, (_, index) => ({
    title: `${prefix} ${index + 1}`,
    link: `https://example.com/product?productId=${index + 1}`,
    image: "",
    lowestPrice: (index + 1) * 10_000,
    mallName: "테스트몰",
    productId: String(index + 1),
  }));
}

test("가격·배송비 정규화는 조건부 쿠폰/할인율/외화를 확정 원화 가격으로 만들지 않는다", () => {
  const items = parseSerpApiResponse({ shopping_results: [
    { title: "정상", price: "12,900원", coupon_price: "9,900원", shipping: "3,000원", reviews: "1,234" },
    { title: "옵션 가격 범위", price: "12,900원 ~ 18,900원" },
    { title: "쿠폰만 있음", coupon_price: 9_900 },
    { title: "할인율", price: "30% 12,900원" },
    { title: "다른 통화", price: "US$ 9.90" },
    { title: "통화 필드 외화", price: 999, currency: "USD" },
    { title: "할부", price: "12개월 1,290원" },
    { title: "조건부 배송", price: 10_000, shipping: "30,000원 이상 무료배송" },
  ] });
  assert.deepEqual(items.map((x) => x.title), ["정상", "조건부 배송"]);
  assert.equal(items[0].lowestPrice, 12_900);
  assert.equal(items[0].shippingFee, 3_000);
  assert.equal(items[0].reviewCount, 1_234);
  assert.equal(items[1].shippingFee, null, "구매액 조건을 모르면 무료배송이 아니다");
});

test("Bright Data raw 네이버 응답의 INITIAL_STATE를 안전하게 정규화한다", () => {
  const html = `<script>
    naver.search.ext.newshopping["shopping"]._INITIAL_STATE={
      "initProps":{"pagedSlot":[{"slots":[{"data":{
        "productName":"테스트 <mark>무선청소기</mark>",
        "discountedSalePrice":129900,
        "nvMid":123456,
        "productClickUrl":{"pcUrl":"https:\\u002F\\u002Fexample.com\\u002Fproduct?nv_mid=123456"},
        "images":[{"imageUrl":"https:\\u002F\\u002Fexample.com\\u002Fimage.jpg"}],
        "mallName":"공식몰",
        "optional":undefined
      }}]}]}
    };
  </script>`;
  const items = parseBrightDataResponse(html);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    title: "테스트 무선청소기",
    link: "https://example.com/product?nv_mid=123456",
    image: "https://example.com/image.jpg",
    lowestPrice: 129_900,
    mallName: "공식몰",
    productId: "123456",
    categoryPath: null,
    categoryCid: null,
    channel: "naver",
    reviewCount: null,
    rating: null,
    shippingFee: null,
  });
});

test("SerpApi 상품의 리뷰 수를 읽고, 없으면 0이 아니라 모름(NULL)으로 둔다", () => {
  const items = parseSerpApiResponse({
    shopping_results: [
      { title: "리뷰 있는 상품", price: 10_000, reviewCount: 1_234 },
      { title: "리뷰 없는 상품", price: 20_000 },
    ],
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].reviewCount, 1_234);
  assert.equal(items[1].reviewCount, null);
});

test("SerpApi shopping_results를 가격 상품 계약으로 정규화한다", () => {
  const items = parseSerpApiResponse({
    shopping_results: [
      {
        title: "<b>로봇청소기</b> A",
        link: "https://cr3.shopping.naver.com/bridge?nv_mid=9988",
        thumbnail: "https://example.com/a.jpg",
        price: "89,100원",
        stores: "판매처 12",
      },
      { title: "가격 없음", price: 0 },
    ],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "로봇청소기 A");
  assert.equal(items[0].lowestPrice, 89_100);
  assert.equal(items[0].productId, "9988");
});

test("가격 범위 문자열을 선택 SKU의 단일 판매가로 축소하지 않는다", () => {
  const items = parseSerpApiResponse({
    shopping_results: [
      { title: "가격 범위 상품", price: "12,900원 ~ 18,900원", link: "https://example.com/range" },
    ],
  });
  assert.deepEqual(items, []);
});

test("다나와 productItem 블록에서 상품명·최저가·링크를 읽는다", () => {
  const html = `
    <li id="productItem101" class="prod_item">
      <input type="hidden" id="min_price_101" value="710000" />
      <img data-original="https://example.com/101.jpg" />
      <p class="prod_name"><a href="https://prod.danawa.com/info/?pcode=101"><b>LG</b> 청소기</a></p>
      <p class="price_sect"><a><strong>710,000</strong>원</a></p>
    </li>
    <li id="productItem202" class="prod_item">
      <input type="hidden" id="min_price_202" value="349,000" />
      <p class="prod_name"><a href="https://prod.danawa.com/info/?pcode=202">삼성 청소기</a></p>
      <p class="price_sect"><a><strong>349,000</strong>원</a></p>
    </li>`;
  const items = parseDanawaHtml(html);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "LG 청소기");
  assert.equal(items[0].lowestPrice, 710_000);
  assert.equal(items[1].productId, "202");
});

test("표본 부족·오류를 기록하고 다음 공급자로 순서대로 폴백한다", async () => {
  const calls: string[] = [];
  const result = await runMarketProviderWaterfall([
    {
      source: "brightdata_naver",
      configured: true,
      run: async () => {
        calls.push("bright");
        return { ok: true, data: { total: 1, items: products(1) } };
      },
    },
    {
      source: "serpapi_naver",
      configured: true,
      run: async () => {
        calls.push("serp");
        return { ok: false, status: 503, reason: "temporary" };
      },
    },
    {
      source: "danawa_live",
      configured: true,
      run: async () => {
        calls.push("danawa");
        return { ok: true, data: { total: 3, items: products(3, "다나와") } };
      },
    },
  ]);
  assert.deepEqual(calls, ["bright", "serp", "danawa"]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.source, "danawa_live");
  assert.deepEqual(result.data.attempts.map((attempt) => attempt.outcome), ["failed", "failed", "success"]);
});

test("다나와 robots 정책의 허용 경로와 10초 crawl-delay를 적용한다", () => {
  const robots = `User-agent: *\nDisallow: /api_ui/\nCrawl-delay: 10\n`;
  assert.deepEqual(parseRobotsPolicy(robots, "/dsearch.php"), { allowed: true, crawlDelayMs: 10_000 });
  assert.equal(parseRobotsPolicy(robots, "/api_ui/private").allowed, false);
});

test("다나와 요청 시작 사이를 직렬화해 최소 간격을 보장한다", async () => {
  let now = 0;
  const waits: number[] = [];
  const starts: number[] = [];
  const throttle = new CrawlThrottle(
    10_000,
    () => now,
    async (milliseconds) => {
      waits.push(milliseconds);
      now += milliseconds;
    },
  );
  await Promise.all([
    throttle.schedule(async () => starts.push(now)),
    throttle.schedule(async () => starts.push(now)),
    throttle.schedule(async () => starts.push(now)),
  ]);
  assert.deepEqual(starts, [0, 10_000, 20_000]);
  assert.deepEqual(waits, [10_000, 10_000]);
});

test("Bright Data 파일럿 사용량을 월별로 저장하고 상한 뒤 차단한다", () => {
  const directory = mkdtempSync(join(tmpdir(), "kaibra-brightdata-budget-"));
  const filename = join(directory, "usage.json");
  try {
    const budget = new BrightDataPilotBudget(filename, 2, () => new Date("2026-08-09T00:00:00.000Z"));
    assert.deepEqual(budget.reserve(), { ok: true, used: 1, remaining: 1 });
    assert.deepEqual(budget.reserve(), { ok: true, used: 2, remaining: 0 });
    assert.equal(budget.reserve().ok, false);
    const stored = JSON.parse(readFileSync(filename, "utf-8")) as { brightDataRequests: Record<string, number> };
    assert.equal(stored.brightDataRequests["2026-08"], 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("상품 제목 → 검색어 사다리: 괄호·홍보 토큰을 걷어내고 전체→핵심 순서를 만든다", async () => {
  const { productSearchQueries } = await import("../lib/marketSearch.ts");
  const queries = productSearchQueries(
    "[무료배송] 1+1 특가 휴대용 미니 무선 선풍기 탁상용 캠핑 USB 충전식 대용량",
  );
  assert.ok(queries.length >= 1);
  // 홍보 토큰·괄호가 검색어에 남으면 안 된다 (다나와 0건 실측 원인)
  for (const q of queries) {
    assert.doesNotMatch(q, /무료배송|특가|\[|\]|\+/);
  }
  // 첫 시도는 정제한 전체(최대 6토큰), 이후 3→2→1토큰까지 내려간다
  // (실측: 도매꾹 제목은 동의어 나열이라 3토큰 AND 도 과제약이 잦다)
  assert.equal(queries[0], "휴대용 미니 무선 선풍기 탁상용 캠핑");
  assert.deepEqual(queries.slice(1), ["휴대용 미니 무선", "휴대용 미니", "휴대용"]);
});

test("shopItemsForProduct: 첫 검색어가 0건이면 짧은 검색어로 내려가고, terminal 이면 멈춘다", async () => {
  const { shopItemsForProduct } = await import("../lib/marketSearch.ts");
  const tried: string[] = [];
  const ladder = await shopItemsForProduct("특가 무선 선풍기 20인치 대형", 10, async (query) => {
    tried.push(query);
    if (tried.length === 1) {
      return { ok: false as const, status: null, reason: "가격 표본 0건" };
    }
    return {
      ok: true as const,
      data: { total: 5, platformTotal: null, items: products(5), source: "danawa_live" as const, attempts: [] },
    };
  });
  assert.equal(ladder.ok, true);
  assert.equal(tried.length, 2, "첫 실패 후 짧은 검색어로 재시도한다");
  assert.notEqual(tried[0], tried[1]);

  const terminalTried: string[] = [];
  const stopped = await shopItemsForProduct("특가 무선 선풍기 20인치 대형", 10, async (query) => {
    terminalTried.push(query);
    return { ok: false as const, status: null, terminal: true, reason: "robots 차단" };
  });
  assert.equal(stopped.ok, false);
  assert.equal(terminalTried.length, 1, "terminal 실패는 재시도해도 같으므로 사다리를 멈춘다");
});

test("🔴 SerpApi 실제 응답 형태 그대로 — rating·reviews·shipping·coupon_price 를 버리지 않는다", () => {
  // 1차 문서(serpapi.com/naver-shopping-results)의 예시 페이로드 그대로다.
  // 🔴 SerpApi 는 리뷰 수를 `reviews` 라 부르는데 파서가 reviewCount 계열만 봐서 통째로 버리고 있었다.
  //    rating 은 받을 자리조차 없었다 — 이번 세션에서 "어느 소스에서도 못 구한다"고 실측한
  //    바로 그 품질 신호다(다나와 별점 마크업 없음 · Exa 칼꽂이 11건 중 0건).
  const items = parseSerpApiResponse({
    shopping_results: [
      {
        position: 1,
        title: "네스카페 돌체구스토 캡슐커피 아메리카노 12개입 외 5종",
        link: "https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=88048418020",
        thumbnail: "https://shopping-phinf.pstatic.net/x.jpg",
        old_price: 8_490,
        price: 7_990,
        shipping: 3_000,
        rating: 4.86,
        reviews: 9_112,
        stores: "네슬레공식몰",
      },
      {
        position: 2,
        title: "스타벅스 네스프레소 캡슐 대표5종2세트",
        price: 69_900,
        coupon_price: 68_900,
        free_shipping: true,
        rating: 4.92,
        reviews: 50_000,
        stores: "네슬레공식몰",
      },
      { position: 3, title: "달구네커피 오달구 블렌드 1Kg", price: 22_000, shipping: 3_000, stores: "달구네커피" },
    ],
  });
  assert.equal(items.length, 3);

  assert.equal(items[0].rating, 4.86);
  assert.equal(items[0].reviewCount, 9_112);
  assert.equal(items[0].shippingFee, 3_000);
  assert.equal(items[0].mallName, "네슬레공식몰");

  // 🔴 쿠폰가가 실제 지불가다. 안 보면 경쟁 가격을 실제보다 높게 잡는다.
  assert.equal(items[1].lowestPrice, 69_900, "쿠폰 대상·조건 미확인인 경우 일반 판매가를 쓴다");
  assert.equal(items[1].shippingFee, 0, "free_shipping 은 0원이다");

  // 별점·리뷰가 없는 상품은 0이 아니라 모름이다 — 신규 상품(리뷰 0)과 구별해야 한다.
  assert.equal(items[2].rating, null);
  assert.equal(items[2].reviewCount, null);
  assert.equal(items[2].shippingFee, 3_000);
});

test("5점 척도 밖의 별점은 버린다 — 다른 척도를 5점처럼 쓰지 않는다", () => {
  const items = parseSerpApiResponse({
    shopping_results: [
      { title: "100점 척도", price: 1_000, rating: 92 },
      { title: "정상", price: 1_000, rating: 4.3 },
      { title: "0점", price: 1_000, rating: 0 },
    ],
  });
  assert.equal(items[0].rating, null, "92 를 별점 5점 만점으로 읽으면 안 된다");
  assert.equal(items[1].rating, 4.3);
  assert.equal(items[2].rating, null, "0 은 '별점 없음'이지 최악이 아니다");
});

test("🔴 판매처명을 읽는다 — 빈 문자열이 nullish 체인을 끊고 있었다", () => {
  // nestedString 은 못 찾으면 "" 를 주는데 그건 nullish 가 아니라서 `??` 가 거기서 멈췄다.
  // 그래서 SerpApi 의 `stores` 가 한 번도 안 읽혔다(mallName 이 항상 "").
  const [item] = parseSerpApiResponse({
    shopping_results: [{ title: "상품", price: 1_000, stores: "네슬레공식몰" }],
  });
  assert.equal(item.mallName, "네슬레공식몰");

  // mallName 이 있으면 그쪽이 우선이다.
  const [naver] = parseSerpApiResponse({
    shopping_results: [{ title: "상품", price: 1_000, mallName: "공식몰", stores: "무시됨" }],
  });
  assert.equal(naver.mallName, "공식몰");
});

test("🔴 네이버 내부 JSON(Bright Data 경로)의 별점 필드는 `score` 다", () => {
  // SerpApi 는 `rating`, 네이버 내부 shoppingResult.products 는 `score` 를 쓴다.
  // 근거: rust/crawler/src/naver.rs:91(옛 Python naver_shop.py:74)이 같은 구조에서 score 를 읽는다.
  // 🔴 두 공급자가 이름이 달라서, 한쪽만 보면 다른 쪽 별점이 통째로 사라진다.
  const html = `<script>
    naver.search.ext.newshopping["shopping"]._INITIAL_STATE={
      "initProps":{"pagedSlot":[{"slots":[{"data":{
        "productName":"스텐 수저통 3구",
        "discountedSalePrice":12900,
        "nvMid":777,
        "mallName":"생활공작소",
        "score":4.7,
        "reviewCount":1204,
        "deliveryFee":3000
      }}]}]}
    };
  </script>`;
  const [item] = parseBrightDataResponse(html);
  assert.equal(item.rating, 4.7, "score 를 읽어야 한다");
  assert.equal(item.reviewCount, 1_204);
  assert.equal(item.shippingFee, 3_000, "deliveryFee 는 네이버 내부 이름이다");
  assert.equal(item.mallName, "생활공작소");
});

test("🔴 peek 은 무료 크레딧을 소모하지 않는다 — 보기만 해도 깎이면 안 된다", () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-"));
  const file = join(dir, "usage.json");
  const at = () => new Date("2026-09-03T00:00:00.000Z");
  const budget = new BrightDataPilotBudget(file, 5_000, at);

  assert.deepEqual(budget.peek(), { used: 0, remaining: 5_000, limit: 5_000 });
  budget.peek();
  budget.peek();
  assert.equal(budget.peek().used, 0, "세 번 봐도 0 이어야 한다");

  budget.reserve();
  assert.deepEqual(budget.peek(), { used: 1, remaining: 4_999, limit: 5_000 });

  // 달이 바뀌면 무료 크레딧이 갱신된다 — Bright Data 도 매월 1일 갱신이다.
  const next = new BrightDataPilotBudget(file, 5_000, () => new Date("2026-10-01T00:00:00.000Z"));
  assert.equal(next.peek().used, 0, "달이 바뀌면 장부도 새로 센다");
  rmSync(dir, { recursive: true, force: true });
});

test("🔴 실호출 확정 — 네이버 검색 HTML 의 실제 형태를 읽는다", () => {
  // 2026-09-03 Bright Data 첫 실호출에서 그대로 가져온 구조다. 세 가지가 한꺼번에 걸려 있었다.
  //  ① `new Date(...)` 때문에 JSON.parse 가 통째로 실패 → 네이버 공급자가 아예 무용지물
  //  ② `_INITIAL_STATE` 가 두 번 나오는데 첫 것만 읽음 → 별점이 있는 nstore 블록을 통째로 놓침
  //  ③ 별점은 `averageReviewScore`, 배송비는 `productDeliveryInfo.deliveryFee` 로 중첩
  const html = `<script>
    naver.search.ext.newshopping["shopping"]._INITIAL_STATE={
      "initProps":{"pagedSlot":[{"slots":[{"data":{
        "cardType":"AD_CARD",
        "productName":"델리팬 올 \u003Cmark\u003E스텐 수저통\u003C\u002Fmark\u003E DEL-DSC304",
        "discountedSalePrice":26000,
        "nvMid":91242519659,
        "mallName":"델리팬공인몰",
        "mallDescription":undefined,
        "totalReviewCount":0,
        "regDate":new Date("2026-08-01T00:00:00.000Z")
      }}]}]}
    };
    naver.search.ext.newshopping["nstore"]._INITIAL_STATE={
      "initProps":{"products":[{
        "nStoreExtraInfo":{"totalReviewCount6Month":11,"averageReviewScore6Month":4.55},
        "productName":"스테인레스 물빠짐 수저통 수저 조리도구 꽂이 거치대",
        "salePrice":16500,
        "discountedSalePrice":16500,
        "nvMid":89456537166,
        "mallName":"맬브라운",
        "averageReviewScore":4.55,
        "totalReviewCount":11,
        "productDeliveryInfo":{"deliveryFee":3500,"deliveryFeeTypes":["PAID"]},
        "shippedAt":new Date("2026-09-01T09:00:00.000Z")
      }]}
    };
  </script>`;
  const items = parseBrightDataResponse(html);

  // ①②: 두 블록 모두 읽혀야 2건이다. new Date 를 못 넘기면 0건이 된다.
  assert.equal(items.length, 2, `두 _INITIAL_STATE 블록을 다 읽어야 한다 — 실제 ${items.length}건`);

  const ad = items.find((x) => x.title.startsWith("델리팬"))!;
  assert.equal(ad.lowestPrice, 26_000);
  assert.equal(ad.reviewCount, 0, "리뷰 0건은 '모름'이 아니라 진짜 0이다");
  assert.equal(ad.rating, null, "리뷰가 없으면 별점도 없다");

  const store = items.find((x) => x.title.startsWith("스테인레스"))!;
  assert.equal(store.rating, 4.55, "별점은 averageReviewScore 다 — score 가 아니다");
  assert.equal(store.reviewCount, 11);
  assert.equal(store.shippingFee, 3_500, "배송비는 productDeliveryInfo 안에 중첩돼 있다");
  assert.equal(store.mallName, "맬브라운");
  assert.equal(store.productId, "89456537166");
});

test("무료배송은 deliveryFeeTypes 로 판정한다 — 금액이 없을 수 있다", () => {
  const html = `<script>x._INITIAL_STATE={"initProps":{"products":[{
    "productName":"무료배송 상품","discountedSalePrice":9900,
    "productDeliveryInfo":{"deliveryFeeTypes":["FREE"]}
  }]}};</script>`;
  assert.equal(parseBrightDataResponse(html)[0].shippingFee, 0);
});

test("JS 전용 리터럴이 JSON 파싱을 죽이지 않는다", () => {
  // undefined·new Date 와 같은 클래스다. 실측에선 0회였지만 함께 막는다.
  const html = `<script>x._INITIAL_STATE={"initProps":{"products":[{
    "productName":"상품","discountedSalePrice":1000,
    "a":NaN,"b":Infinity,"c":-Infinity,"d":undefined,"e":new Date(),
    "f":"문자열 안의 new Date(1) 과 undefined 는 건드리지 않는다"
  }]}};</script>`;
  const [item] = parseBrightDataResponse(html);
  assert.equal(item.title, "상품");
  assert.match(item.title, /상품/);
  assert.equal(parseBrightDataResponse(html).length, 1);
});

test("네이버 상품이 실제로 준 category1~4를 categoryPath로 보존한다",()=>{const items=parseSerpApiResponse({shopping_results:[{title:"수납 선반",price:12900,category1Name:"생활/건강",category2Name:"생활용품",category3Name:"수납/정리용품"}]});assert.equal(items[0].categoryPath,"생활/건강 / 생활용품 / 수납/정리용품");});
test("네이버 상품 링크의 cat_id를 categoryCid로 보존한다",()=>{const items=parseSerpApiResponse({shopping_results:[{title:"세탁기",price:10000,link:"https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=1&cat_id=50002344&query=x"}]});assert.equal(items[0].categoryCid,"50002344");});
test("다나와 상품 상세 meta Description에서 실제 카테고리 경로를 읽는다",()=>{const html='<meta name="Description" content="생활/주방/건강,냄비/팬/조리도구,도마,도마세트, 상품명, 요약정보 : 주방용품 / 칼/도마 / 도마" />';assert.equal(parseDanawaCategoryPath(html),"주방용품 / 칼 / 도마 / 도마");});
test("다나와 검색결과 한 번에서 category·rating·review를 같이 읽는다",()=>{const html=`<li id="productItem303" class="prod_item"><input id="productItem_categoryInfo_303" value="생활/주방_냄비/프라이팬/조리도구"><input id="min_price_303" value="12900"><p class="prod_name"><a href="https://prod.danawa.com/info/?pcode=303&cate=1">테스트 도마</a></p><span class="text__score">4.8</span><span class="text__number">123</span><dl class="prod_category_location"><dd><a><span>냄비/팬/조리도구</span> &gt; <span>도마</span></a></dd></dl></li>`;const [x]=parseDanawaHtml(html);assert.equal(x.categoryPath,"생활/주방 / 냄비/프라이팬/조리도구 / 냄비/팬/조리도구 / 도마");assert.equal(x.rating,4.8);assert.equal(x.reviewCount,123);});

test("🔴 네이버 링크 — 판매몰 상품 주소가 먼저, 광고(ader)·중계(cr3) 주소는 버리고 없으면 상품명 검색 주소", () => {
  // 실측(2026-09-26): market_item 네이버 표본 10,528건 중 74%가 ader·cr3 — 광고 클릭은 1회용, 중계 주소는 HTTP 400
  const html = `<script>x._INITIAL_STATE={"initProps":{"products":[
    {"productName":"몰 주소 있는 상품","discountedSalePrice":9900,"nvMid":1,
     "productClickUrl":{"pcUrl":"https://ader.naver.com/v1/abc?c=naver.search.pc.npla"},
     "productUrl":{"pcUrl":"https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=1&cat_id=50000123"},
     "mallProductUrl":"https://smartstore.naver.com/main/products/111"},
    {"productName":"광고 주소뿐인 상품 A/B","discountedSalePrice":5000,"nvMid":2,
     "productClickUrl":{"pcUrl":"https://ader.naver.com/v1/def"}},
    {"productName":"중계 주소뿐인 상품","discountedSalePrice":7000,
     "productUrl":{"pcUrl":"https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=333&cat_id=50000456"}}
  ]}};</script>`;
  const items = parseBrightDataResponse(html);
  const byTitle = new Map(items.map((x) => [x.title, x]));
  const mall = byTitle.get("몰 주소 있는 상품")!;
  assert.equal(mall.link, "https://smartstore.naver.com/main/products/111", "판매몰 실제 상품 주소 우선");
  assert.equal(mall.categoryCid, "50000123", "cid 는 응답 원래 주소(중계)에서 계속 읽는다");
  const ad = byTitle.get("광고 주소뿐인 상품 A/B")!;
  assert.equal(ad.link, `https://search.shopping.naver.com/search/all?query=${encodeURIComponent("광고 주소뿐인 상품 A/B")}`);
  const relay = byTitle.get("중계 주소뿐인 상품")!;
  assert.ok(relay.link.startsWith("https://search.shopping.naver.com/search/all?query="));
  assert.equal(relay.productId, "333", "상품번호는 중계 주소의 nv_mid 에서 읽는다");
  assert.equal(relay.categoryCid, "50000456");
  for (const x of items) assert.ok(!isNaverRelayUrl(x.link), x.link);
});

test("시장 링크 규칙 함수 — 저장된 옛 링크도 같은 규칙으로 읽는다", () => {
  assert.equal(isNaverRelayUrl("https://ader.naver.com/v1/x"), true);
  assert.equal(isNaverRelayUrl("https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=1"), true);
  assert.equal(isNaverRelayUrl("https://cr.shopping.naver.com/bridge"), true);
  assert.equal(isNaverRelayUrl("https://smartstore.naver.com/main/products/1"), false);
  assert.equal(isNaverRelayUrl("not a url"), false);
  assert.deepEqual(marketLink("https://smartstore.naver.com/main/products/1", "상품"), { url: "https://smartstore.naver.com/main/products/1", linkKind: "product" });
  assert.deepEqual(marketLink("https://prod.danawa.com/info/?pcode=1", "상품"), { url: "https://prod.danawa.com/info/?pcode=1", linkKind: "product" });
  assert.deepEqual(marketLink("https://ader.naver.com/v1/x", " 스텐 수저통 "), { url: naverSearchUrl("스텐 수저통"), linkKind: "search" });
  assert.deepEqual(marketLink(null, "스텐 수저통"), { url: "https://search.shopping.naver.com/search/all?query=%EC%8A%A4%ED%85%90%20%EC%88%98%EC%A0%80%ED%86%B5", linkKind: "search" });
  assert.deepEqual(marketLink("/relative/path", "수저통"), { url: naverSearchUrl("수저통"), linkKind: "search" }, "절대 주소가 아니면 열 수 없다");
  assert.deepEqual(marketLink(naverSearchUrl("수저통"), "다른 이름"), { url: naverSearchUrl("수저통"), linkKind: "search" }, "이미 검색 주소면 종류를 search 로 안다");
  assert.equal(marketLink("", "  "), null, "상품명도 없으면 열 곳이 없다");
  assert.deepEqual(pickMarketLink(["https://cr3.shopping.naver.com/x", "", "https://m.smartstore.naver.com/a/products/2"], "상품"), { url: "https://m.smartstore.naver.com/a/products/2", linkKind: "product" });
  // 광고 클릭(adcr·m.ader)·이동(gate) 주소도 버린다 — Rust 수집기(naver.rs is_relay_link)와 같은 규칙
  for (const relay of ["https://adcr.naver.com/adcr?x=1", "https://m.ader.naver.com/v1/abc", "https://search.shopping.naver.com/gate.nhn?id=1", "https://search.shopping.naver.com/gate?id=1"]) {
    assert.equal(isNaverRelayUrl(relay), true, relay);
    assert.deepEqual(marketLink(relay, "수저통"), { url: naverSearchUrl("수저통"), linkKind: "search" }, relay);
  }
  // 공급자가 준 catalog(가격비교) 주소는 두되 판매몰 상품 페이지가 아니라 search 종류 — 열리는지 검증 못 했다
  assert.equal(isNaverRelayUrl("https://search.shopping.naver.com/catalog/1234"), false);
  assert.deepEqual(marketLink("https://search.shopping.naver.com/catalog/1234", "수저통"), { url: "https://search.shopping.naver.com/catalog/1234", linkKind: "search" });
});

test("🔴 링크의 잘못된 % 인코딩은 그 후보만 원문으로 읽는다 — 목록 전체가 URIError 로 죽지 않는다", () => {
  const items = parseSerpApiResponse({ shopping_results: [
    { title: "세탁기 A", price: 10000, link: "https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=1&cat_id=50002344&query=%E0%A4%A" },
    { title: "세탁기 B", price: 12000, link: "https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=2&cat_id=50002345&query=%EC%84%B8" },
  ] });
  assert.deepEqual(items.map((x) => x.categoryCid), ["50002344", "50002345"]);
});
