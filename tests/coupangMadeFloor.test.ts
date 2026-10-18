import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// approvals.log 를 시험 폴더에 쓴다(운영 장부를 건드리지 않는다)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-floor-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

const { calcMargin } = await import("../lib/margin.ts");
const { suggestPrice } = await import("../lib/listingCheck.ts");
const { assembleCheck, coupangBundleOf, itemCostOf } = await import("../lib/listingCheckStore.ts");
const { enforcePriceFloor, floorTargets } = await import("../lib/coupangMadeFloor.ts");
type Listing = import("../lib/listings.ts").Listing;
type CheckInputs = import("../lib/listingCheckStore.ts").CheckInputs;
type StoredCheck = import("../lib/listingCheckStore.ts").StoredCheck;

const NOW = new Date("2026-10-19T03:00:00Z");

const listing: Listing = {
  coupang_product_id: "900",
  dome_no: "5001",
  market: "supply",
  name: "캐리어 네임텍",
  supplyPrice: 1_000,
  supplyPriceBasis: "purchaseCost",
  options: [
    { key: "00", label: "핑크", itemName: "네임텍-핑크", addPrice: 0 },
    { key: "01", label: "골드", itemName: "네임텍-골드", addPrice: 500 },
  ],
  draftId: "supply:5001@x",
  registered_at: "2026-10-10T00:00:00Z",
};
const create = { categoryCode: 69835, draftId: "supply:5001@x", worker: "민수", at: "x", optionItems: [{ key: "00", label: "핑크", units: 1 }, { key: "01", label: "골드", units: 1 }] };
const ledger = { cost: 1_500, shipping: 3_000, updatedAt: "2026-10-10T00:00:00Z" };

test("쿠팡 자동생성 옵션 판정 — 우리가 보낸 개수와 다를 때만(이름만 다른 옵션은 손대지 않는다)", () => {
  const of = coupangBundleOf(listing, create);
  assert.equal(of("네임텍-핑크", 1), null, "우리 옵션");
  assert.equal(of("네임텍-핑크 2개", 2), 2, "우리가 보낸 적 없는 개수 → 쿠팡 묶음");
  assert.equal(of("네임텍-골드", 3), 3, "이름은 우리 것인데 개수가 다르다");
  assert.equal(of("핑크(이름 바뀜)", 1), null, "이름만 다르면 사람이 고쳤을 수 있다");
  assert.equal(of("네임텍-핑크 2개", null), null, "개수를 모르면 판정하지 않는다");
  assert.equal(coupangBundleOf(listing, undefined)("x 2개", 2), null, "이 앱 등록 기록이 없으면(밖에서 등록) 판정하지 않는다");
});

test("자동생성 묶음 원가 — 개당 원가(가장 비싼 옵션) × 개수 · 배송은 한 번", () => {
  const per = itemCostOf(listing, create, ledger);
  const two = per("네임텍-핑크 2개", 2);
  assert.equal(two.cost, 3_000);
  assert.equal(two.shipping, 3_000);
  assert.match(two.note, /쿠팡 자동생성 2개 묶음/);
  assert.equal(per("네임텍-핑크").cost, 1_000, "우리 옵션은 그대로 옵션별 원가");
});

test("최소마진가에 개당 순이익 1,000원 하한 — 마진율이 맞아도 한 건 이익이 개수 × 1,000원보다 적으면 그 값까지", () => {
  const p = { vendorItemId: "77", itemName: "x", salePrice: 3_000, cost: 500, shipping: 0, costNote: "장부", feeRate: 0.108, minMarginRate: 0.1, minLabel: "국내 위탁 최소 10%", market: null, costAlert: null };
  const at = (sell: number) => calcMargin({ sellPrice: sell, costPrice: 500, shippingFee: 0, shippingBearer: "C", categoryFeeRate: 0.108 });
  const one = suggestPrice({ ...p, units: 1 });
  assert.ok(one.minPrice !== null && at(one.minPrice).margin >= 1_000 && at(one.minPrice - 10).margin < 1_000, `1개 — ${one.minPrice}`);
  const two = suggestPrice({ ...p, cost: 1_000, units: 2 });
  const at2 = (sell: number) => calcMargin({ sellPrice: sell, costPrice: 1_000, shippingFee: 0, shippingBearer: "C", categoryFeeRate: 0.108 });
  assert.ok(two.minPrice !== null && at2(two.minPrice).margin >= 2_000 && at2(two.minPrice - 10).margin < 2_000, `2개 — ${two.minPrice}`);
  assert.equal(two.action, "raise");
  assert.ok(two.reasons.some((r) => /개당 순이익 하한/.test(r)));
});

function inputs(stored: StoredCheck): CheckInputs {
  return {
    listings: [listing],
    creates: new Map([["900", create]]),
    costs: { "900": ledger },
    costAlerts: [],
    stored: new Map([["900", stored]]),
    evidence: () => ({ refs: [], band: null, issue: null }),
    categoryPath: () => ["생활용품", "수납/정리"],
    now: NOW,
  };
}
const stored = (items: StoredCheck["items"]): StoredCheck => ({
  sellerProductId: "900", statusName: "승인완료", statusAt: null, rejectReason: null, rejectAt: null, history: [], items, categoryCode: "69835",
  checkedAt: NOW.toISOString(), error: null, errorAt: null, approvalRequestedAt: null, approvalRequestedBy: null,
});

test("점검 — 쿠팡 묶음이 최소마진가 아래면 표시·경고, 관문 대상이 된다(우리 옵션·판매중지·원가 모름은 아님)", () => {
  const c = assembleCheck(listing, inputs(stored([
    { vendorItemId: "1", itemName: "네임텍-핑크", salePrice: 9_900, unitCount: 1, onSale: true },
    { vendorItemId: "2", itemName: "네임텍-핑크 2개", salePrice: 5_000, unitCount: 2, onSale: true },
    { vendorItemId: "3", itemName: "네임텍-핑크 3개", salePrice: 5_000, unitCount: 3, onSale: false },
  ])));
  const made = c.price.items.filter((x) => x.coupangMade);
  assert.deepEqual(made.map((x) => x.vendorItemId), ["2", "3"]);
  assert.equal(made[0]?.cost, 3_000);
  assert.equal(made[0]?.action, "raise");
  assert.match(c.price.warnings[0] ?? "", /쿠팡 자동생성 옵션 2개 — 2개가 최소마진가 아래/);
  const t = floorTargets([c]);
  assert.deepEqual(t.map((x) => [x.vendorItemId, x.to]), [["2", made[0]!.minPrice]], "판매중지(3)는 건너뛴다");
  const noCost = assembleCheck(listing, { ...inputs(stored([{ vendorItemId: "2", itemName: "네임텍-핑크 2개", salePrice: 5_000, unitCount: 2, onSale: true }])), costs: {} });
  assert.deepEqual(floorTargets([noCost]), [], "원가를 모르면 손대지 않는다");
});

test("관문 실행 — 올리고, 쿠팡이 거절하면 그 옵션만 판매중지 · 장부에 남긴다", async () => {
  const c = assembleCheck(listing, inputs(stored([
    { vendorItemId: "2", itemName: "네임텍-핑크 2개", salePrice: 5_000, unitCount: 2, onSale: true },
    { vendorItemId: "4", itemName: "네임텍-골드 2개", salePrice: 4_000, unitCount: 2, onSale: true },
  ])));
  const calls: string[] = [];
  const acts = await enforcePriceFloor([c], {
    changePrice: async (vid, price, force) => (calls.push(`price ${vid} ${price} ${force}`), vid === "4" ? { ok: false, status: 400, reason: "가격 변경 불가" } : { ok: true, data: {} }),
    stopSale: async (vid) => (calls.push(`stop ${vid}`), { ok: true, data: {} }),
    gapMs: 0,
  });
  assert.deepEqual(acts.map((a) => [a.vendorItemId, a.done]), [["2", "raised"], ["4", "stopped"]]);
  assert.match(calls[0]!, /^price 2 \d+ true$/, "50% 넘게 오르면 강제 표시로 보낸다");
  assert.equal(calls.at(-1), "stop 4");
  assert.match(acts[1]!.reason ?? "", /가격 올리기 거절 — 가격 변경 불가/);
  const log = fs.readFileSync(path.join(dir, "approvals.log"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(log.every((r) => r.worker === "자동 최소마진 관문"));
  assert.deepEqual(log.map((r) => `${r.action}:${r.result}`), ["item-price:attempt", "item-price:ok", "item-price:attempt", "item-price:fail", "item-stop:attempt", "item-stop:ok"]);
});
