import assert from "node:assert/strict";
import test from "node:test";
import { isDatalabCid, parseDatalabCategoryNode } from "../lib/datalabCategories.ts";

test("네이버 분야 응답의 실제 계보와 하위 카테고리를 보존한다", () => {
  const node = parseDatalabCategoryNode({
    cid: 50000148,
    pid: 50000006,
    name: "음료",
    fullPath: "식품 > 음료",
    level: 2,
    leaf: false,
    sblogUse: true,
    parents: [
      { cid: 0, name: "전체" },
      { cid: 50000006, name: "식품" },
    ],
    childList: [
      {
        cid: 50001082,
        pid: 50000148,
        name: "차류",
        fullPath: "식품 > 음료 > 차류",
        level: 3,
        leaf: false,
        svcUse: true,
        sblogUse: true,
      },
      {
        cid: 999,
        pid: 50000148,
        name: "삭제 분야",
        level: 3,
        deleted: true,
      },
    ],
  });

  assert.equal(node.cid, "50000148");
  assert.deepEqual(node.parents.map((row) => row.name), ["전체", "식품"]);
  assert.deepEqual(node.children.map((row) => [row.cid, row.name, row.fullPath]), [
    ["50001082", "차류", "식품 > 음료 > 차류"],
  ]);
});

test("카테고리 API에는 숫자 cid만 허용한다", () => {
  assert.equal(isDatalabCid("50001082"), true);
  assert.equal(isDatalabCid("0"), true);
  assert.equal(isDatalabCid("50001082&next=1"), false);
  assert.equal(isDatalabCid("차류"), false);
});

test("필수 식별자나 이름이 없는 분야 응답은 거부한다", () => {
  assert.throws(() => parseDatalabCategoryNode({ cid: "abc", pid: 0, name: "식품" }), /cid/);
  assert.throws(() => parseDatalabCategoryNode({ cid: 1, pid: 0, name: "" }), /이름/);
});
