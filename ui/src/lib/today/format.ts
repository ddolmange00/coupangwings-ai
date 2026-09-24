/**
 * S1 표기 — 순수 함수(시험 대상).
 */

/** 가장 오래된 건의 경과 — "12분 전" · "5시간 전" · "3일 전". 없으면 "—" */
export function elapsed(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const min = Math.max(0, Math.floor((now.getTime() - t) / 60_000));
  if (min < 1) return "방금";
  if (min < 60) return `${min}분 전`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

/** 24시간 넘게 기다린 건 — 경과를 경고 글씨로 */
export function stale(iso: string | null, now: Date = new Date(), hours = 24): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return !Number.isNaN(t) && now.getTime() - t > hours * 3_600_000;
}

const num = new Intl.NumberFormat("ko-KR");
export const won = (n: number | null) => (n === null ? "—" : `${num.format(Math.round(n))}원`);

/** 모든 행이 건수 0(실패 없음) — "처리할 일이 없습니다" */
export function allClear(rows: readonly { count: number | null; reason: string | null }[]): boolean {
  return rows.length > 0 && rows.every((r) => r.reason === null && r.count === 0);
}
