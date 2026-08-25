import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BrightDataPilotBudget,
  CrawlThrottle,
  parseBrightDataResponse,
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
    channel: "naver",
    reviewCount: null,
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

test("가격 범위 문자열은 숫자를 이어 붙이지 않고 첫 표시가를 쓴다", () => {
  const items = parseSerpApiResponse({
    shopping_results: [
      { title: "가격 범위 상품", price: "12,900원 ~ 18,900원", link: "https://example.com/range" },
    ],
  });
  assert.equal(items[0].lowestPrice, 12_900);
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
