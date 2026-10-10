import assert from "node:assert/strict";
import test from "node:test";
import { shippingFromDeli } from "../lib/domeggook.ts";
import { minMarginPrice } from "../lib/margin.ts";
import { shippingCostForSale, bundleTable, supplySides, type SupplySideDetail, type SupplySideInput } from "../lib/supplyCompare.ts";

/** 상세 한 시장 조회 결과 — 배송 규칙은 실제 파서(shippingFromDeli)로 만든다 */
function side(market: "supply" | "dome", deli: Record<string, unknown>, over: Partial<SupplySideDetail>): SupplySideInput {
  return {
    ok: true,
    detail: {
      priceSupply: 0,
      priceDome: 0,
      priceSupplyTiers: [],
      priceDomeTiers: [],
      domeMoq: 1,
      supplyUnit: 1,
      domeUnit: 1,
      inventory: 100,
      shippingRule: shippingFromDeli(deli, market).rule,
      ...over,
    },
  };
}

// 실측 2026-09-26 도매꾹 24218943 컵홀더 — price {dome:"1860", supply:"1960"} · qty.domeMoq "3" · deli 두 칸 모두 수량별비례 20+3000|20+3000 · pay 선결제
const CUP_DELI = { pay: "선결제", dome: { type: "수량별비례", tbl: "20+3000|20+3000" }, supply: { type: "수량별비례", tbl: "20+3000|20+3000" } };
const cup = supplySides("24218943", {
  supply: side("supply", CUP_DELI, { priceSupply: 1_960, priceDome: 1_860, domeMoq: 3 }),
  dome: side("dome", CUP_DELI, { priceSupply: 1_960, priceDome: 1_860, domeMoq: 3 }),
});

test("매입 방식 두 칸 — 시장별 원문 주소·개당가·최소 주문 수량·배송 규칙(24218943)", () => {
  assert.deepEqual(
    [cup.supply.label, cup.supply.url, cup.supply.available, cup.supply.unitPrice, cup.supply.moq],
    ["위탁(도매매)", "https://domeme.domeggook.com/s/24218943", true, 1_960, 1],
  );
  assert.deepEqual(
    [cup.dome.label, cup.dome.url, cup.dome.available, cup.dome.unitPrice, cup.dome.moq],
    ["사입(도매꾹)", "https://domeggook.com/24218943", true, 1_860, 3],
  );
  assert.equal(cup.dome.shippingRule?.perUnits, 20);
});

test("🔴 위탁 묶음(24218943) — 개당가 × N + 공급사 배송비 한 번(20개까지 3,000원)", () => {
  const rows = bundleTable({ side: cup.supply, outboundShippingFee: 3_000, minMarginRate: 0.1 });
  // 3개 = 1,960 × 3 + 3,000 = 8,880원(요청서의 7,880 은 산술 착오 — 1,960 × 3 = 5,880)
  assert.deepEqual(rows.map((r) => [r.units, r.goodsCost, r.shipping, r.totalCost]), [
    [1, 1_960, 3_000, 4_960],
    [2, 3_920, 3_000, 6_920],
    [3, 5_880, 3_000, 8_880],
    [5, 9_800, 3_000, 12_800],
  ]);
  assert.equal(rows[1].perUnit, 3_460);
  // 배송비를 총원가에 넣었으니 최소마진가는 "셀러 부담 배송비 따로" 계산과 같아야 한다(이중 계산 없음)
  assert.equal(rows[0].minMarginPrice, minMarginPrice(1_960, 3_000, "P", 0.1));
  assert.equal(rows[2].minMarginPrice, minMarginPrice(5_880, 3_000, "P", 0.1));
});

test("🔴 사입 묶음(24218943) — 최소 주문 3개 매입 · 입고 배송비 몫 + 출고 택배비 3,000원", () => {
  const rows = bundleTable({ side: cup.dome, outboundShippingFee: 3_000, minMarginRate: 0.15 });
  assert.deepEqual(rows.map((r) => [r.units, r.buyQty, r.goodsCost, r.shipping, r.totalCost, r.perUnit]), [
    [1, 3, 1_860, 1_000 + 3_000, 5_860, 5_860],
    [2, 3, 3_720, 2_000 + 3_000, 8_720, 4_360],
    [3, 3, 5_580, 3_000 + 3_000, 11_580, 3_860],
    [5, 5, 9_300, 3_000 + 3_000, 15_300, 3_060],
  ]);
  assert.equal(rows[0].minMarginPrice, minMarginPrice(5_860, 0, "C", 0.15));
  // 출고 택배비는 설정값 그대로 들어간다
  const cheap = bundleTable({ side: cup.dome, units: [1], outboundShippingFee: 2_500, minMarginRate: 0.15 });
  assert.equal(cheap[0].totalCost, 5_360);
});

test("고정배송비(49959915 · 도매매 1,500원·최소 1개 / 도매꾹 1,200원·최소 5개) — 수량과 무관하게 한 번", () => {
  const deli = { pay: "선결제", dome: { type: "고정배송비", fee: "3000" }, supply: { type: "고정배송비", fee: "3000" } };
  const clip = supplySides("49959915", {
    supply: side("supply", deli, { priceSupply: 1_500, priceDome: 1_200, domeMoq: 5 }),
    dome: side("dome", deli, { priceSupply: 1_500, priceDome: 1_200, domeMoq: 5 }),
  });
  assert.deepEqual(bundleTable({ side: clip.supply, outboundShippingFee: 3_000, minMarginRate: 0.1 }).map((r) => r.totalCost), [4_500, 6_000, 7_500, 10_500]);
  // 사입 1개 = (1,200 × 5 + 3,000) ÷ 5 = 1,800 + 출고 3,000
  assert.deepEqual(bundleTable({ side: clip.dome, outboundShippingFee: 3_000, minMarginRate: 0.15 }).map((r) => r.totalCost), [4_800, 6_600, 8_400, 12_000]);
});

test("🔴 모르는 배송 형식 — 배송비·총원가·최소마진가는 null + 사유(0 으로 메우지 않는다)", () => {
  const deli = { pay: "선결제", supply: { type: "금액비노출", tbl: "1+3000|100+3000" }, dome: { type: "금액비노출", tbl: "1+3000|100+3000" } };
  const s = supplySides("1", { supply: side("supply", deli, { priceSupply: 1_000 }), dome: side("dome", deli, { priceDome: 900, domeMoq: 2 }) });
  for (const sd of [s.supply, s.dome]) {
    const rows = bundleTable({ side: sd, outboundShippingFee: 3_000, minMarginRate: 0.1 });
    for (const r of rows) {
      assert.deepEqual([r.shipping, r.totalCost, r.perUnit, r.minMarginPrice], [null, null, null, null]);
      assert.ok(r.goodsCost != null && r.goodsCost > 0, "상품값은 안다");
      assert.match(r.note, /배송비 계산 불가 — 모르는 배송비 형식/);
    }
  }
});

test("못 사는 칸 — 조회 실패·원가 미확인·품절은 이유를 싣고, 원문 주소는 확인용으로 남긴다", () => {
  const deli = { pay: "선결제", supply: { type: "고정배송비", fee: 3000 }, dome: { type: "고정배송비", fee: 3000 } };
  const s = supplySides("7", {
    supply: side("supply", deli, { priceSupply: 1_000, inventory: 0 }),
    dome: { ok: false, reason: "도매꾹에 없는 상품번호입니다" },
  });
  assert.deepEqual([s.supply.available, s.supply.reason], [false, "도매꾹 상세 재고 0 — 품절"]);
  assert.deepEqual([s.dome.available, s.dome.reason, s.dome.url, s.dome.unitPrice], [false, "도매꾹에 없는 상품번호입니다", "https://domeggook.com/7", null]);
  const rows = bundleTable({ side: s.dome, outboundShippingFee: 3_000, minMarginRate: 0.15 });
  assert.deepEqual([rows[0].totalCost, rows[0].note], [null, "도매꾹에 없는 상품번호입니다"]);
  const noPrice = supplySides("8", { supply: side("supply", deli, { priceSupply: 0 }), dome: side("dome", deli, { priceDome: 0 }) });
  assert.equal(noPrice.supply.available, false);
  assert.match(noPrice.supply.reason ?? "", /원가 미확인/);
});

test("위탁도 사입도 무료배송 판매 기준으로 공급처 배송비를 원가에 포함한다", () => {
  const deli = { pay: "구매자(선불,착불)선택", supply: { type: "고정배송비", fee: 3000 }, dome: { type: "고정배송비", fee: 3000 } };
  const s = supplySides("9", { supply: side("supply", deli, { priceSupply: 2_000 }), dome: side("dome", deli, { priceDome: 1_500, domeMoq: 3 }) });
  const [w] = bundleTable({ side: s.supply, units: [1], outboundShippingFee: 3_000, minMarginRate: 0.1 });
  assert.deepEqual([w.shipping, w.totalCost], [3_000, 5_000]);
  const [d] = bundleTable({ side: s.dome, units: [1], outboundShippingFee: 3_000, minMarginRate: 0.15 });
  assert.deepEqual([d.shipping, d.totalCost], [1_000 + 3_000, 5_500]);
});

test("무료배송 판매에서 공급처 착불 규칙을 모르면 비용을 0으로 메우지 않는다", () => {
  const deli = { pay: "구매자(선불,착불)선택", supply: { type: "금액비노출", tbl: "1+3000|100+3000" }, dome: { type: "금액비노출", tbl: "1+3000|100+3000" } };
  const s = supplySides("10", { supply: side("supply", deli, { priceSupply: 2_000 }), dome: side("dome", deli, { priceDome: 1_500, domeMoq: 3 }) });
  for (const sd of [s.supply, s.dome]) {
    const [row] = bundleTable({ side: sd, outboundShippingFee: 3_000, minMarginRate: 0.1 });
    assert.equal(row.totalCost, null);
    assert.match(row.note, /배송비 계산 불가/);
  }
});


test("사입 배송원가가 공급 시장·MOQ·출고 설정에 따라 계산된다", () => {
  const raw = shippingFromDeli({ pay: "선결제", dome: { type: "고정배송비", fee: 4_000 }, supply: { type: "고정배송비", fee: 2_500 } }, "dome");
  const d = { shippingFee: raw.fee!, shippingBearer: raw.bearer, shippingRule: raw.rule, domeMoq: 4 };
  const one = shippingCostForSale(d, "dome", 3_200);
  assert.equal(one.ok, true);
  if (one.ok) assert.deepEqual([one.inbound, one.outbound, one.fee], [1_000, 3_200, 4_200]);
  const two = shippingCostForSale(d, "dome", 3_200, 2);
  if (two.ok) assert.equal(two.fee, 5_200); else assert.fail(two.reason);
  assert.equal(shippingCostForSale({ ...d, shippingRule: undefined }, "dome", 3_200).ok, false);
});
