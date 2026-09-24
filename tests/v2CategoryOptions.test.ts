import assert from "node:assert/strict";
import test from "node:test";

import { leavesOf, searchLeaves } from "../app/api/v2/_lib/categorySearch.ts";
import { parseOptions } from "../lib/domeggook.ts";

test("도매꾹 옵션 — 조합 data 맵 · set 하나 · 배열 · 모르는 모양은 null(지어내지 않는다)", () => {
  const data = JSON.stringify({ type: "combination", set: [{ name: "색상", opts: ["블랙", "화이트"] }], data: { "00": { name: "블랙", dom: "0", sup: "0", qty: "12", hid: "0" }, "01": { name: "화이트", dom: "500", sup: "700", qty: "0", hid: "1" } } });
  assert.deepEqual(parseOptions(data), [
    { name: "블랙", domDelta: 0, supDelta: 0, qty: 12, hidden: false },
    { name: "화이트", domDelta: 500, supDelta: 700, qty: 0, hidden: true },
  ]);
  assert.deepEqual(parseOptions({ set: [{ name: "색상", opts: ["레드", "블루"], domPrice: ["0", "300"], supPrice: ["0", "400"] }] }), [
    { name: "레드", domDelta: 0, supDelta: 0, qty: null, hidden: false },
    { name: "블루", domDelta: 300, supDelta: 400, qty: null, hidden: false },
  ]);
  assert.deepEqual(parseOptions([{ name: "S", price: "1,000" }]), [{ name: "S", domDelta: 1000, supDelta: 1000, qty: null, hidden: false }]);
  assert.deepEqual(parseOptions(""), []);
  assert.equal(parseOptions("{broken"), null);
  assert.equal(parseOptions({ weird: { x: 1 } }), null);
});

test("쿠팡 카테고리 찾기 — 말단만, 말단 이름에 든 것 먼저, 비활성 제외", () => {
  const root = {
    displayItemCategoryCode: 0, name: "ROOT", child: [
      { displayItemCategoryCode: 1, name: "반려동물용품", child: [{ displayItemCategoryCode: 11, name: "훈련용품", child: [{ displayItemCategoryCode: 111, name: "클리커" }] }] },
      { displayItemCategoryCode: 2, name: "문구/사무용품", child: [{ displayItemCategoryCode: 21, name: "사무기기", child: [{ displayItemCategoryCode: 211, name: "계수기" }, { displayItemCategoryCode: 212, name: "옛 계수기", status: "INACTIVE" }] }] },
    ],
  };
  const leaves = leavesOf(root);
  assert.deepEqual(leaves.map((l) => l.code), ["111", "211"]);
  assert.deepEqual(searchLeaves(leaves, "계수기").map((l) => l.path.join(">")), ["문구/사무용품>사무기기>계수기"]);
  assert.deepEqual(searchLeaves(leaves, "사무기기").map((l) => l.code), ["211"]);
  assert.deepEqual(searchLeaves(leaves, "  "), []);
});
