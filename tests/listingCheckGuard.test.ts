import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

/**
 * 판매가 서버 관문(#39 PATCH → lib/listingCheckStore.ts priceGuard) — 최소마진가 아래 거절 · 원가 모름은 확인했을 때만.
 * 장부 파일을 읽으므로 임시 데이터 폴더를 쓴다(운영 데이터 0). 모듈이 경로를 읽기 전에 KAIBRA_DATA_DIR 을 정한다.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listing-guard-"));
process.env.KAIBRA_DATA_DIR = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

fs.writeFileSync(
  path.join(dir, "listings.json"),
  JSON.stringify([{ coupang_product_id: "900", dome_no: "5001", market: "supply", name: "실리콘 집게", registered_at: "2026-10-10T00:00:00Z", unitsPerSale: 1 }]),
);
fs.writeFileSync(path.join(dir, "costs.json"), JSON.stringify({ "900": { cost: 5_200, shipping: 3_000, updatedAt: "2026-10-10T00:00:00Z" } }));

const { priceGuard } = await import("../lib/listingCheckStore.ts");
const { COST_UNKNOWN_PREFIX } = await import("../ui/src/lib/api/contract/products.ts");
const { calcMargin, MAX_FEE_CHOICE } = await import("../lib/margin.ts");

const detail = (id: string) => ({ ok: true as const, data: { sellerProductId: Number(id), sellerProductName: "실리콘 집게", statusName: "승인완료", items: [{ vendorItemId: 77, itemName: "블랙", salePrice: 12_000 }] } });
const rate = (p: number) => calcMargin({ sellPrice: p, costPrice: 5_200, shippingFee: 3_000, shippingBearer: "P", categoryFeeRate: MAX_FEE_CHOICE.rate }).marginRate;

test("원가를 알면 최소마진가(위탁 10%) 아래 판매가는 거절한다", () => {
  const low = priceGuard({ sellerProductId: "900", vendorItemId: "77", price: 9_000, costUnknownAck: false, detail: detail("900") });
  assert.equal(low.ok, false);
  assert.match(low.ok ? "" : low.reason, /최소마진가 .*원 아래라 바꾸지 않았습니다/);
  assert.equal(low.ok ? null : low.costUnknown, false);
  // 카테고리를 모르면 상한 요율 — 그 요율로 10% 를 넘는 가장 낮은 10원 단위 값은 통과
  let p = 9_000;
  while (rate(p) < 0.1) p += 10;
  assert.equal(priceGuard({ sellerProductId: "900", vendorItemId: "77", price: p, costUnknownAck: false, detail: detail("900") }).ok, true);
  assert.equal(priceGuard({ sellerProductId: "900", vendorItemId: "77", price: p - 10, costUnknownAck: false, detail: detail("900") }).ok, false);
  assert.equal(priceGuard({ sellerProductId: "900", vendorItemId: "77", price: 9_000, costUnknownAck: true, detail: detail("900") }).ok, false, "원가를 알면 확인 표시로도 못 넘는다");
});

test("원가를 모르면 '원가 모름 확인'이 있을 때만 통과 · 상품 조회 실패여도 장부 원가로 본다", () => {
  const unknown = priceGuard({ sellerProductId: "901", vendorItemId: "88", price: 5_000, costUnknownAck: false, detail: detail("901") });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.ok ? "" : unknown.reason.startsWith(COST_UNKNOWN_PREFIX), true);
  assert.equal(unknown.ok ? null : unknown.costUnknown, true);
  const acked = priceGuard({ sellerProductId: "901", vendorItemId: "88", price: 5_000, costUnknownAck: true, detail: detail("901") });
  assert.equal(acked.ok, true);
  const noDetail = priceGuard({ sellerProductId: "900", vendorItemId: "77", price: 9_000, costUnknownAck: false, detail: { ok: false, status: 429, reason: "Too Many Requests" } });
  assert.equal(noDetail.ok, false, "상품 조회를 못 해도 원가 장부로 막는다");
});
