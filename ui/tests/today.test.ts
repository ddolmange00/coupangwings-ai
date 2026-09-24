import { test } from "node:test";
import assert from "node:assert/strict";
import { allClear, elapsed, stale } from "../src/lib/today/format.ts";

const now = new Date("2026-09-24T12:00:00Z");

test("경과 — 분·시간·일, 없거나 못 읽으면 —", () => {
  assert.equal(elapsed("2026-09-24T11:59:40Z", now), "방금");
  assert.equal(elapsed("2026-09-24T11:30:00Z", now), "30분 전");
  assert.equal(elapsed("2026-09-24T02:00:00Z", now), "10시간 전");
  assert.equal(elapsed("2026-09-21T12:00:00Z", now), "3일 전");
  assert.equal(elapsed(null, now), "—");
  assert.equal(elapsed("x", now), "—");
  assert.equal(stale("2026-09-23T10:00:00Z", now), true);
  assert.equal(stale("2026-09-24T10:00:00Z", now), false);
});

test("처리할 일 없음 — 실패가 하나라도 있으면 아니다", () => {
  assert.equal(allClear([{ count: 0, reason: null }]), true);
  assert.equal(allClear([{ count: 0, reason: null }, { count: null, reason: "429" }]), false);
  assert.equal(allClear([]), false);
});
