import assert from "node:assert/strict";
import test from "node:test";

import { altRowOf, compareRowOf, overseasFromPath, overseasSkuOf, siteLabel, type LegacyItem } from "../app/api/v2/_lib/skuCompare.ts";
import type { SourceItem } from "../lib/multiSource.ts";

const item = (over: Partial<LegacyItem> = {}): LegacyItem => ({
  ok: true, name: "스텐 수저통", cost: 5000, tiers: [{ qty: 10, price: 4500 }], shippingFee: 3000, shippingBearer: "C", inventory: 40,
  domeMoq: 20, initialCapital: 100000, resaleMinimum: 0, returnShippingFee: 3000, country: "중국", optionCount: 1, imageReusable: true,
  model: "", modelUsable: false, certReason: "", categoryPath: [], thumbOriginal: "", breakEven: 7000, difficulty: null, ...over,
});

test("비교표 — 같은 판매가에 비추고, 없는 시장은 사유만", () => {
  const sup = compareRowOf("supply", true, item(), 15000);
  assert.equal(sup.via, "위탁");
  assert.equal(sup.available, true);
  assert.equal(sup.moq, null, "위탁은 MOQ 없음");
  assert.ok(sup.marginRate !== null && sup.marginRate > 0.1);
  assert.equal(sup.pass, true);
  const dome = compareRowOf("dome", false, item({ cost: 12000 }), 15000);
  assert.equal(dome.moq, 20);
  assert.equal(dome.initialCapital, 100000);
  assert.equal(dome.pass, false, "사입 15% 미달");
  const none = compareRowOf("dome", false, { ok: false, reason: "상품이 없습니다" } as LegacyItem, 15000);
  assert.equal(none.available, false);
  assert.equal(none.reason, "상품이 없습니다");
  const noSale = compareRowOf("supply", true, item(), null);
  assert.equal(noSale.marginRate, null);
  assert.equal(noSale.pass, null);
  assert.equal(compareRowOf("supply", true, item({ inventory: 0 }), 15000).reason, "재고 0 — 품절");
});

test("해외 대안 — 수입원가로 해외 최소마진 판정, 원가 모르면 null", () => {
  const base = { name: "spoon holder", priceValue: 2, currency: "USD", url: "https://www.aliexpress.com/item/1", site: null, moq: null, krw: 2700, vatPrepay: 300, dutyLabel: "관세 8%", shippingMissing: true, landedReason: null };
  const r = altRowOf({ ...base, landedKrw: 2900 }, 15000);
  assert.equal(r.site, "AliExpress");
  assert.equal(r.pass, true);
  assert.equal(altRowOf({ ...base, landedKrw: null }, 15000).marginRate, null);
  assert.equal(altRowOf({ ...base, landedKrw: 2900 }, null).pass, null);
  assert.equal(siteLabel({ site: null, url: "https://detail.1688.com/x" }), "1688");
});

test("해외 경로 — 플랫폼 3개만, id 는 디코드", () => {
  assert.deepEqual(overseasFromPath("/api/v2/sourcing/overseas/temu/a%2Fb/market"), { ok: true, platform: "temu", id: "a/b" });
  assert.equal(overseasFromPath("/api/v2/sourcing/overseas/amazon/1").ok, false);
});

test("해외 SKU — 국내 시세 없으면 사업성 null, 있으면 계산", () => {
  const src: SourceItem = { id: "9", platform: "aliexpress", title: "stainless spoon holder", priceMin: 3, priceMax: null, currency: "USD", priceKrw: 4000, fxRate: 1350, shippingPrice: null, minOrderQty: 1, seller: "s", rating: null, reviewCount: null, salesText: "", url: "u", image: "", category: "", brand: "", maker: "", discountText: "", collectedAt: "2026-09-20" };
  const snap = { item: src, firstSeen: "2026-09-20", lastSeen: "2026-09-24" };
  const none = overseasSkuOf("수저통", snap, null);
  assert.equal(none.opportunity, null);
  assert.equal(none.market, null);
  assert.equal(none.platformLabel, "AliExpress");
  const market = { ok: true, keyword: "수저통", overseasKeyword: "수저통", mode: "market" as const, items: [11000, 12000, 13000, 14000, 15000].map((p, i) => ({ ...src, id: `n${i}`, platform: "naver" as const, currency: "KRW", priceMin: p, priceKrw: p, reviewCount: 3 })), attempts: [{ platform: "naver" as const, ok: true, itemCount: 5, reason: "", elapsedMs: 1 }], summaries: [], analytics: {}, collectedAt: "2026-09-24", cached: true, fx: null, fxReason: null };
  const got = overseasSkuOf("수저통", snap, market);
  assert.equal(got.market?.sampleN, 5);
  assert.equal(got.opportunity?.marketMedian, 13000);
  assert.equal(got.opportunity?.shippingMissing, true, "국제배송 미표기 → 원가 하한");
});
