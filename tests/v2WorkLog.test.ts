import assert from "node:assert/strict";
import test from "node:test";

import { accessRows, approvalRows, filterRows } from "../app/api/v2/_lib/workLog.ts";

test("쿠팡 쓰기 — 시도→결과를 한 줄로, 결과 없는 시도는 따로 남긴다", () => {
  const rows = approvalRows([
    { at: "2026-09-24T01:00:00Z", action: "invoice", worker: "민수", target: 1001, result: "attempt" },
    { at: "2026-09-24T01:00:02Z", action: "invoice", worker: "민수", target: 1001, result: "ok" },
    { at: "2026-09-24T02:00:00Z", action: "item-price", worker: "대표", target: 77, result: "attempt" },
    { at: "2026-09-24T02:00:01Z", action: "item-price", worker: "대표", target: 77, result: "fail", reason: "HTTP 400 — 가격 50% 초과 변경" },
    { at: "2026-09-24T03:00:00Z", action: "prepare", worker: null, target: 5, result: "attempt" },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0]?.action, "송장 등록");
  assert.equal(rows[0]?.result, "ok");
  assert.equal(rows[1]?.action, "판매가 변경 실패");
  assert.match(rows[1]?.detail ?? "", /50%/);
  assert.equal(rows[2]?.result, "attempt");
  assert.equal(rows[2]?.who, "(이름 없음)");
  assert.ok(rows.every((r) => r.kind === "coupang"));
});

test("작업 — 초안 판정은 decision, 등록·이름 게이트는 싣지 않는다(두 번 세지 않게)", () => {
  const rows = accessRows([
    { at: "2026-09-24T01:00:00Z", name: "민수", action: "draft-approve", target: "supply:1@2026-09-24", detail: null },
    { at: "2026-09-24T01:01:00Z", name: "민수", action: "register", target: "supply:1@2026-09-24", detail: "쿠팡 등록" },
    { at: "2026-09-24T01:02:00Z", name: "민수", action: "name-set", target: null, detail: null },
    { at: "2026-09-24T01:03:00Z", name: "대표", action: "criteria-save", target: "auto", detail: "자동 추출 조건" },
    { at: "2026-09-24T01:04:00Z", name: "대표", action: "mystery", target: null, detail: null },
  ]);
  assert.deepEqual(rows.map((r) => [r.kind, r.action]), [["decision", "초안 승인"], ["work", "소싱 조건 저장"], ["work", "mystery"]]);
});

test("걸러 · 최근 순 · 상한", () => {
  const rows = [...accessRows([{ at: "2026-09-24T01:00:00Z", name: "a", action: "draft-reject", target: null, detail: null }]), ...approvalRows([{ at: "2026-09-24T05:00:00Z", action: "invoice", worker: "b", target: 1, result: "ok" }])];
  assert.equal(filterRows(rows, null, null)[0]?.who, "b");
  assert.equal(filterRows(rows, "a", null).length, 1);
  assert.equal(filterRows(rows, null, "coupang").length, 1);
  assert.equal(filterRows(rows, null, null, 1).length, 1);
});
