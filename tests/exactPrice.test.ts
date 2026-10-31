import assert from "node:assert/strict";
import test from "node:test";
import { minimumMarginPrice, parseExactOffers, repriceFromOffers, type ExactOffer } from "../lib/exactPrice.ts";

const now = new Date("2026-10-31T10:00:00.000Z");

function offer(patch: Partial<ExactOffer> = {}): ExactOffer {
  return {
    url: "https://prod.danawa.com/info/?pcode=1",
    seller: "판매자 A",
    price: 12_900,
    shipping: 0,
    source: "다나와",
    confidence: "confirmed",
    matched: { model: "TG-3", quantity: "3개" },
    checkedAt: "2026-10-31T09:00:00.000Z",
    ...patch,
  };
}

const base = {
  supplyCost: 5_200,
  supplierShip: 3_000,
  customerShip: 0,
  minProfitWon: 1_000,
  feeRate: 0.108,
  undercutWon: 100,
  freshHours: 24,
  now,
};

test("최소마진가 = (공급가+공급처배송+고객배송부담+최소이익) / (1-수수료율), 1원 올림", () => {
  assert.equal(minimumMarginPrice(base), Math.ceil((5_200 + 3_000 + 0 + 1_000) / (1 - 0.108)));
  assert.equal(minimumMarginPrice({ ...base, feeRate: 1 }), null);
});

test("동일상품 최저가에서 내리는 폭을 빼고, 그 값이 최소마진 이상이면 동일상품 실판매가", () => {
  const r = repriceFromOffers({ ...base, offers: [offer(), offer({ url: "https://smartstore.naver.com/a", price: 10_900, shipping: 3_000, seller: "주방", confidence: "photo_spec" })] });
  assert.equal(r.basis, "exact");
  assert.equal(r.autoDrop, false);
  assert.equal(r.lowestExact, 12_900);
  assert.equal(r.salePrice, 12_800);
  assert.equal(r.usedExact, 2);
});

test("동일상품 최저가로 최소이익을 못 맞추면 판매가를 내리지 않고 탈락", () => {
  const r = repriceFromOffers({ ...base, offers: [offer({ price: 9_000 })] });
  assert.equal(r.autoDrop, true);
  assert.equal(r.salePrice, null);
  assert.equal(r.basis, "exact");
  assert.match(r.reason, /탈락/);
});

test("오래됐거나 품절·해외·제외 오퍼는 동일상품이 아니다. 없으면 중앙값, 그것도 없으면 최소마진가", () => {
  const stale = repriceFromOffers({
    ...base,
    offers: [offer({ checkedAt: "2026-10-29T00:00:00.000Z", confidence: "confirmed" }), offer({ confidence: "similar", price: 20_000, url: "https://example.test/s" })],
    medianSamples: [22_000],
  });
  assert.equal(stale.basis, "median");
  assert.equal(stale.staleSkipped, 1);
  assert.ok((stale.salePrice ?? 0) >= (stale.minMarginPrice ?? 0));

  const floor = repriceFromOffers({ ...base, offers: [offer({ confidence: "excluded", excludeReason: "2개입" })] });
  assert.equal(floor.basis, "minmargin");
  assert.equal(floor.autoDrop, false);
  assert.equal(floor.salePrice, Math.ceil((floor.minMarginPrice ?? 0) / 10) * 10);
});

test("offers 본문 검증 — 주소·신뢰도·제외 사유", () => {
  assert.equal(parseExactOffers({ offers: [{ ...offer(), url: "notaurl" }] }).ok, false);
  assert.equal(parseExactOffers({ offers: [{ ...offer(), confidence: "excluded" }] }).ok, false);
  const ok = parseExactOffers({ offers: [offer()] });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.offers[0]?.confidence, "confirmed");
});
