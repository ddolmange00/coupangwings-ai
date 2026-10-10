import { MODE_LABEL, type ModeSummary, type OperationsSummaryRes, type SourcingMode } from "../api/contract/operations.ts";
import type { TodayRow, TodayRowId } from "../api/contract/today";

/**
 * S1 오늘(2026-10-10 개편) — 방식별 운영 줄 + "지금 할 일" 목록을 만드는 순수 함수(시험 대상).
 * 할 일 = 오늘 8행(#7) + 방식별 요약(/api/v2/operations/summary)의 할 일·경고. 한 목록에서 급한 순서로.
 * 🔴 모르는 값은 null + 사유. 요약을 못 읽으면 0 으로 채우지 않고 그 사유를 한 줄로 남긴다.
 */

export const MODES: readonly SourcingMode[] = ["domestic", "overseas_proxy", "overseas_stock"];

/** 방식마다 일하는 곳 — 국내 위탁·구매대행은 주문·발주 화면의 방식 탭, 사입은 재고 화면 */
export const MODE_PLACE: Readonly<Record<SourcingMode, { route: string; query: string; label: string }>> = {
  domestic: { route: "/orders", query: "?mode=domestic", label: "주문·발주" },
  overseas_proxy: { route: "/orders", query: "?mode=overseas_proxy", label: "해외 구매 할 일" },
  overseas_stock: { route: "/stock", query: "", label: "사입 재고" },
};

/** 할 일·경고가 무엇을 세나 — operations.ts ModeSummary 주석 그대로 */
export const MODE_TODO: Readonly<Record<SourcingMode, string>> = {
  domestic: "도매 발주",
  overseas_proxy: "해외 구매 전·구매함",
  overseas_stock: "출고 대기",
};
export const MODE_ALERT: Readonly<Record<SourcingMode, string>> = {
  domestic: "품절·가격 인상",
  overseas_proxy: "출고 기한 임박",
  overseas_stock: "재고 부족·없음",
};

/** 방식 줄 한 칸 — 요약을 읽는 중이면 loading, 못 읽었으면 값 null + reason */
export interface ModeCell extends Omit<ModeSummary, "mode"> {
  mode: SourcingMode;
  label: string;
  loading: boolean;
}

/** summary: null = 아직 읽는 중 · ok=false = 실패(사유) */
export type SummaryState = OperationsSummaryRes | { ok: false; reason: string } | null;

export function modeCells(summary: SummaryState): ModeCell[] {
  return MODES.map((mode) => {
    const blank = { mode, label: MODE_LABEL[mode], listed: 0, orders30d: null, sales30d: null, todo: null, alerts: null };
    if (summary === null) return { ...blank, reason: null, loading: true };
    if (!summary.ok) return { ...blank, reason: summary.reason, loading: false };
    const m = summary.modes.find((x) => x.mode === mode);
    if (!m) return { ...blank, reason: "요약 응답에 이 방식이 없습니다", loading: false };
    return { ...m, label: MODE_LABEL[mode], loading: false };
  });
}

export interface HomeTask {
  id: string;
  label: string;
  note: string;
  /** 모르면 null(reason 에 사유) · 읽는 중이면 null + loading */
  count: number | null;
  reason: string | null;
  loading: boolean;
  oldestAt: string | null;
  /** 앱 안 경로(base 제외, query 포함) — spa=false 면 옛 화면 주소 */
  href: string;
  spa: boolean;
  /** 한 방식의 일이면 그 방식(목록에 작은 꼬리표) */
  mode: SourcingMode | null;
  /** 경고 성격(기한·재고 부족 — 놓치면 손해) */
  warn: boolean;
  /** 급한 순서(작을수록 위) */
  rank: number;
}

/** 오늘 8행의 급한 순서 — 돈이 걸린 주문 처리 → 고객 응대 → 등록 → 상품 손보기 */
const TODAY_RANK: Readonly<Record<TodayRowId, number>> = {
  paid: 10,
  invoice: 30,
  inquiry: 40,
  return: 45,
  review: 50,
  rejected: 55,
  blocked: 60,
  supplier: 70,
  priceCheck: 75,
  floor: 80,
};

/**
 * 방식별 할 일 행. 국내 위탁 경고(품절·가격 인상)는 오늘 8행의 "공급사 경보 미해소"와 같은 감시 기록이라 행으로 다시 세우지 않는다
 * (방식 줄의 경고 칸에만 보인다).
 */
const MODE_ROWS: readonly { id: string; mode: SourcingMode; kind: "todo" | "alerts"; label: string; note: string; rank: number; href: string }[] = [
  { id: "proxy-late", mode: "overseas_proxy", kind: "alerts", label: "구매대행 출고 기한 임박", note: "해외에서 아직 안 보낸 주문 · 늦으면 쿠팡 지연 출고", rank: 11, href: "/orders?mode=overseas_proxy" },
  { id: "proxy-todo", mode: "overseas_proxy", kind: "todo", label: "해외 구매 처리", note: "구매 전 + 구매함(배대지 도착 전)", rank: 12, href: "/orders?mode=overseas_proxy" },
  // 도매 발주·사입 출고는 송장 입력 탭에서 한다(위탁 발주 안내 · 지금 재고가 그 탭 행에 붙는다)
  { id: "domestic-todo", mode: "domestic", kind: "todo", label: "도매 발주", note: "쿠팡 주문을 도매꾹·도매매에 발주", rank: 15, href: "/orders?mode=domestic&tab=invoice" },
  { id: "stock-todo", mode: "overseas_stock", kind: "todo", label: "사입 출고 대기", note: "내 재고에서 보낼 주문", rank: 20, href: "/orders?mode=overseas_stock&tab=invoice" },
  { id: "stock-low", mode: "overseas_stock", kind: "alerts", label: "사입 재고 부족", note: "다시 주문할 수량 아래 · 재고 없음", rank: 25, href: "/stock" },
];

export function modeHref(mode: SourcingMode): string {
  const p = MODE_PLACE[mode];
  return `${p.route}${p.query}`;
}

export function buildTasks(rows: readonly TodayRow[], summary: SummaryState): HomeTask[] {
  const out: HomeTask[] = rows.map((r) => ({
    id: r.id,
    label: r.label,
    note: r.note,
    count: r.count,
    reason: r.reason,
    loading: false,
    oldestAt: r.oldestAt,
    href: r.href,
    spa: r.spa,
    mode: null,
    warn: false,
    rank: TODAY_RANK[r.id] ?? 90,
  }));
  if (summary !== null && !summary.ok) {
    out.push({
      id: "modes",
      label: "구매대행·사입·도매 발주 할 일",
      note: "방식별 요약",
      count: null,
      reason: `방식별 요약을 읽지 못했습니다 — ${summary.reason}`,
      loading: false,
      oldestAt: null,
      href: "/orders",
      spa: true,
      mode: null,
      warn: false,
      rank: 13,
    });
    return out;
  }
  const cells = modeCells(summary);
  for (const def of MODE_ROWS) {
    const cell = cells.find((c) => c.mode === def.mode)!;
    const count = def.kind === "todo" ? cell.todo : cell.alerts;
    out.push({
      id: def.id,
      label: def.label,
      note: def.note,
      count,
      reason: !cell.loading && count === null ? (cell.reason ?? "모름 — 요약에 값이 없습니다") : null,
      loading: cell.loading,
      oldestAt: null,
      href: def.href,
      spa: true,
      mode: def.mode,
      warn: def.kind === "alerts",
      rank: def.rank,
    });
  }
  return out;
}

/** 처리할 일이 있는가 — 1건 이상이거나 못 읽은 행(사유를 봐야 한다)이거나 아직 읽는 중 */
export function needsAttention(t: HomeTask): boolean {
  return t.loading || t.reason !== null || (t.count ?? 0) > 0;
}

/** 위: 처리할 일(급한 순서) · 아래: 0건(지우지 않고 흐리게, 같은 순서) */
export function sortTasks(tasks: readonly HomeTask[]): { active: HomeTask[]; zero: HomeTask[] } {
  const byRank = [...tasks].sort((a, b) => a.rank - b.rank);
  return { active: byRank.filter(needsAttention), zero: byRank.filter((t) => !needsAttention(t)) };
}
