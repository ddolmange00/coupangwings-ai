import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCell, nextSort, rowOffset, sortRows, windowRange, type Column } from "../src/lib/ui/dataTable.ts";

type R = { k: string; n: number | null };
const cols: Column<R>[] = [
  { id: "k", header: "키", value: (r) => r.k },
  { id: "n", header: "수", value: (r) => r.n, numeric: true },
];
const rows: R[] = [
  { k: "나", n: 3 },
  { k: "가10", n: null },
  { k: "가2", n: 10 },
  { k: "다", n: 3 },
];

test("정렬 — 숫자·한국어(숫자 인식) · null 은 방향과 무관하게 뒤 · 안정 정렬", () => {
  assert.deepEqual(sortRows(rows, cols, { id: "n", dir: "desc" }).map((r) => r.k), ["가2", "나", "다", "가10"]);
  assert.deepEqual(sortRows(rows, cols, { id: "n", dir: "asc" }).map((r) => r.k), ["나", "다", "가2", "가10"]);
  assert.deepEqual(sortRows(rows, cols, { id: "k", dir: "asc" }).map((r) => r.k), ["가2", "가10", "나", "다"]);
  assert.deepEqual(sortRows(rows, cols, null).map((r) => r.k), ["나", "가10", "가2", "다"]);
});

test("정렬 전환 — 숫자 열 첫 클릭은 내림차순, 같은 열은 뒤집기", () => {
  assert.deepEqual(nextSort(null, "n", true), { id: "n", dir: "desc" });
  assert.deepEqual(nextSort(null, "k", false), { id: "k", dir: "asc" });
  assert.deepEqual(nextSort({ id: "n", dir: "desc" }, "n", true), { id: "n", dir: "asc" });
});

const base = { count: 1000, rowH: 40, viewportH: 440, headH: 40, overscan: 5, expandedIndex: -1, expandedH: 0 };

test("가상 창 — 맨 위 · 가운데 · 맨 아래에서 보이는 행 + 여유만, 위아래 여백 합 = 전체 높이", () => {
  const top = windowRange({ ...base, scrollTop: 0 });
  assert.deepEqual(top, { start: 0, end: 16, padTop: 0, padBottom: (1000 - 16) * 40 });
  const mid = windowRange({ ...base, scrollTop: 20_000 });
  assert.equal(mid.start, 495);
  assert.equal(mid.end, 516);
  assert.equal(mid.padTop + (mid.end - mid.start) * 40 + mid.padBottom, 40_000);
  const bottom = windowRange({ ...base, scrollTop: 40_000 - 400 });
  assert.equal(bottom.end, 1000);
  assert.equal(bottom.padBottom, 0);
});

test("가상 창 — 펼친 행 높이를 뒤 행 위치에 더한다", () => {
  assert.equal(rowOffset(10, 40, 5, 120), 520);
  assert.equal(rowOffset(5, 40, 5, 120), 200);
  const r = windowRange({ ...base, scrollTop: 400, expandedIndex: 5, expandedH: 120, overscan: 0 });
  // y=400 은 펼침 칸(240~360) 뒤 → 행 6 은 360~400, 행 7 이 400 에서 시작
  assert.equal(r.start, 7);
  assert.equal(r.padTop, rowOffset(7, 40, 5, 120));
  assert.equal(r.padTop + (r.end - r.start) * 40 + r.padBottom, 1000 * 40 + 120);
});

test("가상 창 — 0행 · 스크롤이 음수여도 안전", () => {
  assert.deepEqual(windowRange({ ...base, count: 0, scrollTop: 0 }), { start: 0, end: 0, padTop: 0, padBottom: 0 });
  assert.equal(windowRange({ ...base, scrollTop: -50 }).start, 0);
});

test("셀 글자 — null 은 —, 숫자는 천 단위 + 단위", () => {
  assert.equal(formatCell(null, true, "원"), "—");
  assert.equal(formatCell(12345, true, "원"), "12,345원");
  assert.equal(formatCell(87, true, "%"), "87%");
  assert.equal(formatCell("캠핑 의자", false, undefined), "캠핑 의자");
});
