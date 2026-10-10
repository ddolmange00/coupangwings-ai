import type { Snippet } from "svelte";

/**
 * 공용 표(DataTable)의 열 정의와 순수 계산(정렬·가상 스크롤 창). 그리는 쪽은 DataTable.svelte.
 */

export type CellValue = string | number | null;

export interface Column<T> {
  id: string;
  header: string;
  /** 정렬·기본 표시 값. null = 값 없음 → "—" */
  value: (row: T) => CellValue;
  /** 기본 표시를 바꿀 때(판정 배지 등). 없으면 value 를 글자로 */
  cell?: Snippet<[T]>;
  /** 숫자 — tabular-nums · 오른쪽 정렬 · 천 단위 구분 */
  numeric?: boolean;
  /** 숫자 뒤 단위(원·% 등) — 값 옆에 붙인다 */
  unit?: string;
  /** 정렬 가능(기본 true) */
  sortable?: boolean;
  /** 좁은 화면(<768px)에서도 보이는 핵심 열 — 표마다 3개 이하 */
  core?: boolean;
  /** 행 제목 열(굵기 500, th scope=row) — 표마다 1개 */
  rowHeader?: boolean;
  /** 열 너비(CSS). 없으면 남는 폭을 나눈다 */
  width?: string;
  /** 값이 null 일 때의 사유(툴팁) */
  missing?: (row: T) => string;
  /** 열 머리 설명(툴팁·화면 읽기) — 뜻이 바로 안 보이는 지표에 쓴다 */
  help?: string;
  /** 칸 안 글자가 줄을 바꿀 수 있다(두 줄 칸 — rowHeight 와 함께 쓴다). 기본은 한 줄 말줄임 */
  wrap?: boolean;
}

export type SortDir = "asc" | "desc";
export interface SortState {
  id: string;
  dir: SortDir;
}

/** 정렬 — 안정 정렬, null 은 방향과 무관하게 항상 뒤. 한국어 글자 비교는 ko 규칙. */
export function sortRows<T>(rows: readonly T[], columns: readonly Column<T>[], sort: SortState | null): T[] {
  if (sort === null) return [...rows];
  const col = columns.find((c) => c.id === sort.id);
  if (!col) return [...rows];
  const sign = sort.dir === "asc" ? 1 : -1;
  const collator = new Intl.Collator("ko", { numeric: true });
  return [...rows].sort((a, b) => {
    const va = col.value(a);
    const vb = col.value(b);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * sign;
    return collator.compare(String(va), String(vb)) * sign;
  });
}

export function nextSort(current: SortState | null, id: string, numeric: boolean): SortState {
  // 숫자 열은 큰 값부터(내림차순)가 첫 클릭 — 표에서 찾는 것은 대개 "가장 큰 것"
  if (current?.id !== id) return { id, dir: numeric ? "desc" : "asc" };
  return { id, dir: current.dir === "asc" ? "desc" : "asc" };
}

export interface WindowInput {
  count: number;
  rowH: number;
  /** 스크롤 칸의 scrollTop */
  scrollTop: number;
  /** 스크롤 칸의 보이는 높이 */
  viewportH: number;
  /** sticky 머리 높이 — 보이는 행 영역에서 뺀다 */
  headH: number;
  overscan: number;
  /** 펼친 행 번호(없으면 -1)와 펼침 칸 높이 */
  expandedIndex: number;
  expandedH: number;
}

export interface WindowRange {
  start: number;
  /** 끝(포함하지 않음) */
  end: number;
  padTop: number;
  padBottom: number;
}

/** i 번째 행의 위쪽 위치(본문 기준 px). i = count 이면 전체 높이. */
export function rowOffset(i: number, rowH: number, expandedIndex: number, expandedH: number): number {
  return i * rowH + (expandedIndex >= 0 && i > expandedIndex ? expandedH : 0);
}

/** 본문 y 위치에 걸친 행 번호. */
function indexAt(y: number, rowH: number, expandedIndex: number, expandedH: number): number {
  if (expandedIndex < 0 || y < (expandedIndex + 1) * rowH) return Math.floor(y / rowH);
  const afterExpanded = (expandedIndex + 1) * rowH + expandedH;
  if (y < afterExpanded) return expandedIndex;
  return expandedIndex + 1 + Math.floor((y - afterExpanded) / rowH);
}

/** 가상 스크롤 창 — 보이는 행 + 위아래 여유만 DOM 에 둔다. */
export function windowRange(p: WindowInput): WindowRange {
  const { count, rowH, scrollTop, viewportH, headH, overscan, expandedIndex, expandedH } = p;
  if (count <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const top = Math.max(0, scrollTop);
  const bottom = top + Math.max(0, viewportH - headH);
  const first = indexAt(top, rowH, expandedIndex, expandedH);
  const last = indexAt(bottom, rowH, expandedIndex, expandedH);
  const start = Math.min(count - 1, Math.max(0, first - overscan));
  const end = Math.min(count, Math.max(start + 1, last + 1 + overscan));
  const total = rowOffset(count, rowH, expandedIndex, expandedH);
  return {
    start,
    end,
    padTop: rowOffset(start, rowH, expandedIndex, expandedH),
    padBottom: total - rowOffset(end, rowH, expandedIndex, expandedH),
  };
}

/** 가상화 기준 — 200행 초과(B-9). 그 이하는 일반 DOM. */
export const VIRTUAL_THRESHOLD = 200;

const numberFormat = new Intl.NumberFormat("ko-KR");

export function formatCell(value: CellValue, numeric: boolean | undefined, unit: string | undefined): string {
  if (value === null) return "—";
  const text = typeof value === "number" && numeric ? numberFormat.format(value) : String(value);
  return unit ? `${text}${unit}` : text;
}
