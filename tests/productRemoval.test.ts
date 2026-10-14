import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isAlreadyStopped, planProductRemoval } from "../lib/productRemoval.ts";
import { registrationDetail, registrationIndex, writesFor } from "../app/api/v2/_lib/products.ts";

/** #42 쿠팡 상품 삭제 — 막는 상태 · 판매중지할 옵션 · 이미 중지 · 장부 삭제 표시(줄은 남김) */

test("승인대기중·임시저장중은 막는다 — 쿠팡이 심사·생성 중인 상품은 삭제·수정을 받지 않는다", () => {
  const pending = planProductRemoval({ statusName: "승인대기중", items: [{ vendorItemId: 1, itemName: "블랙" }] });
  assert.equal(pending.ok, false);
  assert.match(pending.ok ? "" : pending.reason, /승인 심사 중/);
  const saving = planProductRemoval({ statusName: "임시저장중", items: [{ vendorItemId: null, itemName: "블랙" }] });
  assert.equal(saving.ok, false);
  assert.match(saving.ok ? "" : saving.reason, /만드는 중/);
});

test("상태를 모르면 삭제하지 않는다 · 이미 삭제된 상품도", () => {
  assert.equal(planProductRemoval({ statusName: "", items: [] }).ok, false);
  assert.equal(planProductRemoval({ items: [] }).ok, false);
  assert.equal(planProductRemoval({ statusName: "삭제", items: [] }).ok, false);
});

test("승인완료 — 옵션ID 있는 옵션을 모두(겹침 없이) 판매중지한 뒤 삭제", () => {
  const p = planProductRemoval({
    statusName: "승인완료",
    items: [
      { vendorItemId: 96185769278, itemName: "스톤그레이" },
      { vendorItemId: "96185769276", itemName: "클래식블랙" },
      { vendorItemId: 96185769278, itemName: "스톤그레이" },
    ],
  });
  assert.equal(p.ok, true);
  if (!p.ok) return;
  assert.deepEqual(p.stop, ["96185769278", "96185769276"]);
  assert.deepEqual(p.noId, []);
  assert.match(p.summary, /옵션 2개를 판매중지/);
});

test("임시저장 — 옵션ID 가 아직 없으면(null) 판매중지 없이 바로 삭제", () => {
  const p = planProductRemoval({ statusName: "임시저장", items: [{ vendorItemId: null, itemName: "블랙" }, { itemName: "화이트" }] });
  assert.equal(p.ok, true);
  if (!p.ok) return;
  assert.deepEqual(p.stop, []);
  assert.deepEqual(p.noId, ["블랙", "화이트"]);
  assert.match(p.summary, /바로 삭제/);
});

test("승인반려 — 숫자가 아닌 옵션ID 는 판매중지 대상이 아니다(주소에 실릴 값만)", () => {
  const p = planProductRemoval({ statusName: "승인반려", items: [{ vendorItemId: "12a", itemName: "x" }, { vendorItemId: 5, itemName: "y" }] });
  assert.equal(p.ok, true);
  if (!p.ok) return;
  assert.deepEqual(p.stop, ["5"]);
  assert.deepEqual(p.noId, ["x"]);
});

test("이미 판매중지된 옵션의 거절은 실패가 아니다 — 모르는 문구는 실패로 둔다", () => {
  assert.equal(isAlreadyStopped("이미 판매중지된 상품입니다"), true);
  assert.equal(isAlreadyStopped("400 이미 판매 중지 상태입니다"), true);
  assert.equal(isAlreadyStopped("판매중지 상태의 옵션입니다"), true);
  assert.equal(isAlreadyStopped("Item has already been stopped"), true);
  assert.equal(isAlreadyStopped("401 Hmac key is expired."), false);
  assert.equal(isAlreadyStopped("존재하지 않는 옵션입니다"), false);
  assert.equal(isAlreadyStopped(null), false);
});

test("등록 이력·쓰기 기록 — 삭제 표시(deletedAt)와 상품 삭제 기록이 상세 화면에 보인다", () => {
  const log = [
    { at: "2026-10-14T01:00:00Z", action: "product-create", worker: "Claude", target: "5001", result: "ok" as const, before: { market: "supply", title: "수저통", sellPrice: 12000, draftId: "supply:5001@x" }, extra: { sellerProductId: "900" } },
    { at: "2026-10-14T02:00:00Z", action: "item-stop", worker: "Claude", target: "77", result: "attempt" as const, extra: { sellerProductId: "900", why: "product-delete" } },
    { at: "2026-10-14T02:00:01Z", action: "item-stop", worker: "Claude", target: "77", result: "ok" as const, extra: { sellerProductId: "900", why: "product-delete" } },
    { at: "2026-10-14T02:00:02Z", action: "product-delete", worker: "Claude", target: "900", result: "attempt" as const, before: { status: "승인완료" } },
    { at: "2026-10-14T02:00:03Z", action: "product-delete", worker: "Claude", target: "900", result: "ok" as const },
  ];
  const d = registrationDetail("900", registrationIndex(log), [{ coupang_product_id: "900", dome_no: "5001", market: "supply", name: "수저통", registered_at: "2026-10-14", deletedAt: "2026-10-14T02:00:03Z", deletedBy: "Claude" }]);
  assert.equal(d?.deletedAt, "2026-10-14T02:00:03Z");
  const w = writesFor(log, "900", ["77"]);
  assert.deepEqual(w.map((x) => `${x.action}:${x.result}`), ["상품 삭제:ok", "판매중지:ok", "상품 등록:ok"]);
});

test("장부 삭제 표시 — 줄은 남기고(주문 발주 연결) 지금 상품 목록(activeListings)에서만 빠진다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-listings-"));
  const prev = process.env.KAIBRA_DATA_DIR;
  process.env.KAIBRA_DATA_DIR = dir;
  try {
    const { activeListings, addListing, markListingDeleted, readListings } = await import("../lib/listings.ts");
    addListing({ coupang_product_id: "900", dome_no: "5001", market: "supply", name: "수저통", draftId: "supply:5001@x" });
    addListing({ coupang_product_id: "901", dome_no: "5002", market: "supply", name: "컵" });
    const marked = markListingDeleted("900", "Claude", new Date("2026-10-14T02:00:00Z"));
    assert.equal(marked?.deletedAt, "2026-10-14T02:00:00.000Z");
    assert.equal(marked?.deletedBy, "Claude");
    assert.deepEqual(readListings().map((l) => l.coupang_product_id).sort(), ["900", "901"], "줄은 남는다");
    assert.deepEqual(activeListings().map((l) => l.coupang_product_id), ["901"], "지금 상품에서는 빠진다");
    assert.equal(readListings().find((l) => l.coupang_product_id === "900")?.dome_no, "5001", "발주 연결(도매 번호)은 그대로");
    assert.equal(markListingDeleted("999", null), null, "장부에 없는 상품은 null");
  } finally {
    if (prev === undefined) delete process.env.KAIBRA_DATA_DIR;
    else process.env.KAIBRA_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
