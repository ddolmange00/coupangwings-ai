import type { OpsGroupBy, OpsGroupRow, OpsPeriod } from "../api/contract/results";

/** S12 주소·정렬·표기 — 순수 함수(시험 대상) */

export type ResultsTab = "sales" | "settlement" | "tax";
export type GroupSort = "sales" | "margin" | "returnRate";

export const TABS: readonly { id: ResultsTab; label: string }[] = [
  { id: "sales", label: "판매 기록" },
  { id: "settlement", label: "정산" },
  { id: "tax", label: "부가세" },
];

export const GROUPS: readonly { id: OpsGroupBy; label: string }[] = [
  { id: "top", label: "상위 카테고리" },
  { id: "mid", label: "중위" },
  { id: "keyword", label: "상품군(키워드)" },
  { id: "mode", label: "판매 방식" },
  { id: "product", label: "상품" },
];

export const SORTS: readonly { id: GroupSort; label: string }[] = [
  { id: "sales", label: "순매출" },
  { id: "margin", label: "마진율" },
  { id: "returnRate", label: "반품률" },
];

export interface ResultsQuery {
  tab: ResultsTab;
  period: OpsPeriod;
  group: OpsGroupBy;
  sort: GroupSort;
  at: string | null;
}

export function parseResults(sp: URLSearchParams): ResultsQuery {
  const at = sp.get("at")?.trim() ?? "";
  return {
    tab: TABS.find((t) => t.id === sp.get("tab"))?.id ?? "sales",
    period: sp.get("period") === "month" ? "month" : "week",
    group: GROUPS.find((g) => g.id === sp.get("group"))?.id ?? "top",
    sort: SORTS.find((s) => s.id === sp.get("sort"))?.id ?? "sales",
    at: /^\d{4}-\d{2}(-\d{2})?$/.test(at) ? at : null,
  };
}

export function resultsSearch(q: ResultsQuery): string {
  const sp = new URLSearchParams();
  if (q.tab !== "sales") sp.set("tab", q.tab);
  if (q.period !== "week") sp.set("period", q.period);
  if (q.group !== "top") sp.set("group", q.group);
  if (q.sort !== "sales") sp.set("sort", q.sort);
  if (q.at) sp.set("at", q.at);
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** 묶음 정렬 — 값 큰 순, 모르는 값 뒤, "연결 안 됨"은 늘 맨 뒤 */
export function sortGroups(rows: readonly OpsGroupRow[], sort: GroupSort): OpsGroupRow[] {
  const v = (r: OpsGroupRow) => (sort === "sales" ? r.sales : sort === "margin" ? r.marginRate : r.returnRate) ?? -Infinity;
  return [...rows].sort((a, b) => Number(a.unlinked) - Number(b.unlinked) || v(b) - v(a) || a.label.localeCompare(b.label, "ko"));
}

const num = new Intl.NumberFormat("ko-KR");
export const won = (n: number | null) => (n === null ? "—" : `${num.format(Math.round(n))}원`);
export const pct = (r: number | null, d = 1) => (r === null ? "—" : `${(r * 100).toFixed(d)}%`);
/** 비율 + 분모 한 줄 — "12.5% (2/16)" */
export const ratioWithBase = (r: number | null, top: number, base: number) => (r === null ? `— (분모 ${num.format(base)})` : `${pct(r)} (${num.format(top)}/${num.format(base)})`);

/** 막대 길이 0~100 — 음수는 0 */
export function barPct(value: number | null, max: number): number {
  if (value === null || max <= 0 || value <= 0) return 0;
  return Math.min(100, (value / max) * 100);
}
