import { test } from "node:test";
import assert from "node:assert/strict";
import type { OpsGroupRow } from "../src/lib/api/contract/results.ts";
import { barPct, parseResults, ratioWithBase, resultsSearch, sortGroups } from "../src/lib/results/labels.ts";

const g = (label: string, sales: number, marginRate: number | null, unlinked = false) => ({ key: label, label, unlinked, sales, marginRate, returnRate: null }) as unknown as OpsGroupRow;

test("주소 ↔ 상태 왕복, 모르는 값은 기본", () => {
  const q = parseResults(new URLSearchParams("tab=sales&period=month&group=mode&sort=margin&at=2026-09"));
  assert.equal(resultsSearch(q), "?period=month&group=mode&sort=margin&at=2026-09");
  assert.deepEqual(parseResults(new URLSearchParams("tab=x&at=bad")), { tab: "sales", period: "week", group: "top", sort: "sales", at: null });
});

test("묶음 정렬 — 연결 안 됨은 맨 뒤, 모르는 값 뒤", () => {
  const rows = sortGroups([g("연결 안 됨", 999, 0.9, true), g("A", 10, null), g("B", 20, 0.1)], "margin");
  assert.deepEqual(rows.map((r) => r.label), ["B", "A", "연결 안 됨"]);
});

test("비율 분모 · 막대", () => {
  assert.equal(ratioWithBase(0.125, 2, 16), "12.5% (2/16)");
  assert.equal(ratioWithBase(null, 0, 0), "— (분모 0)");
  assert.equal(barPct(50, 200), 25);
  assert.equal(barPct(-5, 200), 0);
});
