import assert from "node:assert/strict";
import test from "node:test";
import { parsePrice } from "../lib/domeggook.ts";

test("도매꾹 계단가는 숫자를 이어 붙이지 않고 최소 수량 단가를 쓴다", () => {
  const result = parsePrice("1+9700|20+9650|40+9500");
  assert.equal(result.price, 9_700);
  assert.deepEqual(result.tiers, [
    { qty: 1, price: 9_700 },
    { qty: 20, price: 9_650 },
    { qty: 40, price: 9_500 },
  ]);
});
