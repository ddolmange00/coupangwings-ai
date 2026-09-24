import assert from "node:assert/strict";
import test from "node:test";

import { cleanMessages, parseNote, roadmapOf } from "../app/api/v2/_lib/partner.ts";
import { ROADMAP } from "../lib/roadmap.ts";

test("로드맵 — 현재 단계 = 필수 항목을 다 못 끝낸 첫 단계, 선택 항목은 세지 않는다", () => {
  const empty = roadmapOf({});
  assert.equal(empty.currentId, ROADMAP[0]?.id);
  assert.equal(empty.stages.length, ROADMAP.length);
  const first = ROADMAP[0]!;
  const allFirst = Object.fromEntries(first.items.filter((i) => !i.optional).map((i) => [i.id, true]));
  const next = roadmapOf(allFirst);
  assert.equal(next.currentId, ROADMAP[1]?.id);
  const s0 = next.stages[0]!;
  assert.equal(s0.done, s0.total);
  assert.ok(s0.items.every((i) => i.checked || i.optional));
});

test("메모 — 빈 내용·긴 내용·모르는 동작·id 없는 수정 거절", () => {
  assert.deepEqual(parseNote({ action: "add", text: "  원가 다시 확인 ", tag: "원가" }), { ok: true, req: { action: "add", text: "원가 다시 확인", tag: "원가" } });
  assert.equal(parseNote({ action: "add", text: "   " }).ok, false);
  assert.equal(parseNote({ action: "add", text: "가".repeat(2001) }).ok, false);
  assert.equal(parseNote({ action: "zap", text: "x" }).ok, false);
  assert.equal(parseNote({ action: "update", text: "x" }).ok, false);
  assert.deepEqual(parseNote({ action: "delete", id: "a" }), { ok: true, req: { action: "delete", id: "a" } });
});

test("대화 — 역할·빈 글 거르고 최근 30개", () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }));
  const out = cleanMessages([{ role: "system", content: "x" }, { role: "user", content: "  " }, ...many]);
  assert.equal(out.length, 30);
  assert.equal(out[0]?.content, "m10");
  assert.deepEqual(cleanMessages("nope"), []);
});
