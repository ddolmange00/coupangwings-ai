import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MultiSourcePayload, SourceItem } from "../lib/multiSource.ts";

test("다중 소스 캐시와 신상품 이력은 재접속 뒤에도 남는다", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-source-cache-"));
  const previous = process.env.KAIBRA_DATA_DIR;
  process.env.KAIBRA_DATA_DIR = temporary;
  try {
    const cache = await import(`../lib/multiSourceCache.ts?test=${Date.now()}`);
    const sourceItem: SourceItem = {
      id: "naver-1",
      platform: "naver",
      title: "무선 이어폰",
      priceMin: 20_000,
      priceMax: null,
      currency: "KRW",
      shippingPrice: 0,
      minOrderQty: 1,
      seller: "테스트몰",
      rating: 4.8,
      reviewCount: 10,
      salesText: "",
      url: "https://example.com/1",
      image: "",
      category: "",
      brand: "",
      maker: "",
      discountText: "",
      collectedAt: "2026-08-13T00:00:00.000Z",
      matchStatus: "matched",
      matchScore: 1,
      matchReason: "검색어 문구 포함",
    };
    const payload: MultiSourcePayload = {
      ok: true,
      keyword: "무선이어폰",
      overseasKeyword: "wireless earphone",
      mode: "quick",
      items: [sourceItem],
      attempts: [],
      summaries: [],
      analytics: {},
      collectedAt: sourceItem.collectedAt,
      cached: false,
      fx: null,
      fxReason: null,
    };
    const key = cache.sourceCacheKey(payload);
    cache.writeSourceCache(key, payload, 60_000);
    cache.recordSourceItems(payload.keyword, payload.items, payload.collectedAt);
    cache.recordSourceItems(payload.keyword, payload.items, "2026-08-13T01:00:00.000Z");

    const restored = cache.readSourceCache(key);
    assert.equal(restored?.cached, true);
    assert.equal(restored?.items[0].priceMin, 20_000);
    const snapshot = cache.sourceProductSnapshot({
      keyword: payload.keyword,
      platform: sourceItem.platform,
      itemId: sourceItem.id,
    });
    assert.equal(snapshot?.item.seller, "테스트몰");
    assert.equal(snapshot?.item.priceMin, 20_000);
    assert.equal(snapshot?.lastSeen, "2026-08-13T01:00:00.000Z");
    const velocity = cache.newProductVelocity(payload.keyword, 30_000);
    assert.equal(velocity.최대_신상품, 1, "같은 상품 재수집은 신상품으로 중복 집계하지 않는다");
  } finally {
    if (previous === undefined) delete process.env.KAIBRA_DATA_DIR;
    else process.env.KAIBRA_DATA_DIR = previous;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
