import test from "node:test";
import assert from "node:assert/strict";
import { assessItemMatch, summarizeSourceItems, type SourceItem } from "../lib/multiSource.ts";
import { validateCrawlerPayload } from "../lib/crawlerBridge.ts";
import { normalizeProductInterpretation } from "../lib/productInterpretation.ts";
import { searchCoupangIndexFallback } from "../lib/coupangIndexFallback.ts";

function item(overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    id: "item-1",
    platform: "naver",
    title: "무선 이어폰",
    priceMin: 20_000,
    priceMax: null,
    currency: "KRW",
    shippingPrice: 0,
    minOrderQty: 1,
    seller: "판매자",
    rating: 4.8,
    reviewCount: 100,
    salesText: "",
    url: "https://example.com/item",
    image: "",
    category: "디지털",
    brand: "",
    maker: "",
    discountText: "",
    collectedAt: "2026-08-13T00:00:00.000Z",
    matchStatus: "matched",
    matchScore: 1,
    matchReason: "검색어 문구 포함",
    ...overrides,
  };
}

test("검색어에 없는 액세서리는 가격 통계에서 제외한다", () => {
  const result = assessItemMatch("무선 이어폰 보호 케이스", "무선 이어폰");
  assert.equal(result.status, "excluded");
  assert.match(result.reason, /케이스/);
});

test("표기 언어가 다른 해외 상품은 오탐 제거하지 않고 보류한다", () => {
  const result = assessItemMatch("蓝牙无线耳机工厂批发", "wireless earphone");
  assert.equal(result.status, "weak");
  assert.match(result.reason, /언어/);
});

test("붙여 쓴 한국어 검색어는 상품명의 떨어진 핵심 어절과 대조한다", () => {
  const result = assessItemMatch("오픈형 무선 블루투스 이어폰", "무선이어폰");
  assert.equal(result.status, "matched");
  assert.ok(result.score >= 0.67);
});

test("플랫폼과 통화가 다른 값은 하나의 요약으로 합치지 않는다", () => {
  const rows = summarizeSourceItems([
    item({ id: "n1", priceMin: 10_000 }),
    item({ id: "n2", priceMin: 30_000 }),
    item({ id: "a1", platform: "aliexpress", currency: "USD", priceMin: 8 }),
    item({ id: "a2", platform: "aliexpress", currency: "USD", priceMin: 12 }),
    item({ id: "case", priceMin: 500, matchStatus: "excluded" }),
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => [row.platform, row.currency, row.min, row.max, row.median]),
    [
      ["naver", "KRW", 10_000, 30_000, 20_000],
      ["aliexpress", "USD", 8, 12, 10],
    ],
  );
  assert.equal(rows[0].excludedCount, 1);
});

test("수집기 응답 검증은 잘못된 가격과 미지원 플랫폼을 제거한다", () => {
  const result = validateCrawlerPayload({
    ok: true,
    keyword: "이어폰",
    overseasKeyword: "earphone",
    items: [
      item(),
      item({ id: "bad-price", priceMin: 0 }),
      { ...item({ id: "bad-platform" }), platform: "unknown" },
    ],
    attempts: [],
    analytics: {},
    collectedAt: "2026-08-13T00:00:00.000Z",
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, "item-1");
});

test("LLM 상품 유형 해석은 입력에 없던 상품 ID와 중복 배정을 제거한다", () => {
  const result = normalizeProductInterpretation(
    {
      summary: "바닥 청소솔 유형",
      groups: [
        { label: "일반형", itemIds: ["n1", "hallucinated"], modifiers: ["30cm", "30cm"] },
        { label: "세트형", itemIds: ["n1", "n2"], modifiers: ["2단"] },
      ],
    },
    new Set(["n1", "n2"]),
  );
  assert.deepEqual(result.groups, [
    { label: "일반형", itemIds: ["n1"], modifiers: ["30cm"] },
    { label: "세트형", itemIds: ["n2"], modifiers: ["2단"] },
  ]);
});

test("쿠팡 직접 검색 차단 시 검색 인덱스 상품을 출처·신선도 경고와 함께 정규화한다", async () => {
  const result = await searchCoupangIndexFallback(
    "팁런에기",
    async () => ({
      ok: true as const,
      data: [
        { name: "팁런에기 3호", priceKrw: 7_900, url: "https://www.coupang.com/vp/products/1" },
        { name: "팁런에기 3호", priceKrw: 7_900, url: "https://www.coupang.com/vp/products/1" },
        { name: "가격 미확인", priceKrw: null, url: null },
      ],
    }),
    () => new Date("2026-08-28T00:00:00.000Z"),
  );

  assert.equal(result.attempt.platform, "coupang_index");
  assert.equal(result.attempt.ok, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].platform, "coupang");
  assert.equal(result.items[0].priceMin, 7_900);
  assert.equal(result.items[0].retrievalLabel, "쿠팡 검색 인덱스");
  assert.match(result.items[0].freshnessNote ?? "", /수집시점 미확인/);
});

test("쿠팡 검색 인덱스 실패를 빈 성공으로 바꾸지 않는다", async () => {
  const result = await searchCoupangIndexFallback("팁런에기", async () => ({
    ok: false as const,
    reason: "Exa 429",
  }));
  assert.equal(result.items.length, 0);
  assert.equal(result.attempt.ok, false);
  assert.match(result.attempt.reason, /429/);
});
