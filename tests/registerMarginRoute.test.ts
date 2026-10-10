import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import type { RegisterMarginReq } from "../ui/src/lib/api/contract/drafts.ts";

// Node 직접 라우트 시험: 앱 별칭만 해석한다. 이 POST는 순수 계산이며 DB·외부 API 쓰기가 없다.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (specifier.startsWith(".")) return nextResolve(`${specifier}.ts`, context);
      if (specifier === "next/headers") return nextResolve("next/headers.js", context);
      throw error;
    }
  },
});
const { POST } = await import("../app/api/v2/register/margin/route.ts");
const base: RegisterMarginReq = { qty: 1, shippingFee: 0, shippingBearer: "P", minMarginRate: 0.15, lines: [{ unitCost: 1000, sellPrice: 12000 }] };
const call = async (body: RegisterMarginReq) => {
  const response = await POST(new Request("http://localhost/api/v2/register/margin", { method: "POST", body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
};

test("등록 마진 API: 사입 MOQ 입고비와 고객 출고비를 수량별 계산한다", async () => {
  const shippingBasis: NonNullable<RegisterMarginReq["shippingBasis"]> = {
    market: "dome", supplierFee: 3000, supplierBearer: "C", domeMoq: 10, outboundShippingFee: 3000,
    rule: { type: "고정배송비", bearer: "C", fee: 3000, perUnits: null, unknown: null, raw: "착불/선불" },
  };
  const one = await call({ ...base, shippingBasis });
  assert.equal(one.status, 200);
  assert.equal(one.body.lines[0].shippingBorne, 3300);
  const three = await call({ ...base, qty: 3, shippingBasis });
  assert.equal(three.body.lines[0].goodsCost, 3000);
  assert.equal(three.body.lines[0].shippingBorne, 3900, "고객 출고 3,000 + 3개 몫 입고 900");
});

test("등록 마진 API: 수량별 배송비 미확인은 0원 계산 대신 실패", async () => {
  const result = await call({ ...base, qty: 3, shippingBasis: { market: "supply", supplierFee: 3000, supplierBearer: "P", domeMoq: 1, outboundShippingFee: 3000 } });
  assert.equal(result.status, 400);
  assert.match(result.body.reason, /배송비 미확인/);
  assert.equal(result.body.lines, undefined);
});
