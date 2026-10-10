import assert from "node:assert/strict";
import test from "node:test";

import { altRowOf, overseasFromPath, overseasSkuOf, siteLabel } from "../app/api/v2/_lib/skuCompare.ts";
import type { SourceItem } from "../lib/multiSource.ts";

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

test("해외 SKU — 국내 시세 없어도 방식별 판정은 낸다(시세 분포 0건 · 판매가 근거 없으면 판단 보류), 시세가 있으면 분포 계산", () => {
  const src: SourceItem = { id: "9", platform: "aliexpress", title: "stainless spoon holder", priceMin: 3, priceMax: null, currency: "USD", priceKrw: 4000, fxRate: 1350, shippingPrice: null, minOrderQty: 1, seller: "s", rating: null, reviewCount: null, salesText: "", url: "u", image: "", category: "", brand: "", maker: "", discountText: "", collectedAt: "2026-09-20" };
  const snap = { item: src, firstSeen: "2026-09-20", lastSeen: "2026-09-24" };
  const none = overseasSkuOf("수저통", snap, null);
  // CP-28 2단계 — 판매가 근거는 운영자 국내 동일상품뿐이라 시세 조회 전에도 판정한다(시세는 참고 분포)
  assert.equal(none.opportunity?.marketSampleN, 0);
  assert.equal(none.opportunity?.modes?.overseas_proxy.judge.judgement, "판단 보류");
  assert.equal(none.market, null);
  assert.equal(none.registerHref, null);
  assert.equal(none.registerDisabledReason, null, "법무 차단이 아니면 [초안 만들기]를 막지 않는다");
  const withSame = overseasSkuOf("수저통", snap, null, { same: { url: "https://www.coupang.com/vp/products/1", price: 15000, reviewCount: 12, shippingFee: 0 }, usdKrw: 1350, proxy: { forwarderKrw: 0 } });
  assert.equal(withSame.opportunity?.modes?.overseas_proxy.judge.basis, "same");
  assert.equal(none.platformLabel, "AliExpress");
  const market = { ok: true, keyword: "수저통", overseasKeyword: "수저통", mode: "market" as const, items: [11000, 12000, 13000, 14000, 15000].map((p, i) => ({ ...src, id: `n${i}`, platform: "naver" as const, currency: "KRW", priceMin: p, priceKrw: p, reviewCount: 3 })), attempts: [{ platform: "naver" as const, ok: true, itemCount: 5, reason: "", elapsedMs: 1 }], summaries: [], analytics: {}, collectedAt: "2026-09-24", cached: true, fx: null, fxReason: null };
  const got = overseasSkuOf("수저통", snap, market);
  assert.equal(got.market?.sampleN, 5);
  assert.equal(got.opportunity?.marketMedian, 13000);
  assert.equal(got.opportunity?.shippingMissing, true, "국제배송 미표기 → 원가 하한");
});
