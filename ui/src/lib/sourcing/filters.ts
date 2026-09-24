import type { KeywordsRes, Lane, TreeMarket } from "../api/contract/keywords";
import type { ExploreQuery } from "./query";
import { count } from "./format.ts";

/**
 * S2 필터 칩·요약 줄 — 순수 함수(시험 대상). 칩은 E-1 "켜진 조건"(검정 채움) 하나의 모양만 쓴다.
 * 숫자 필터는 목업(S2)의 기본 문턱을 한 번 눌러 켜는 칩이다. 주소에 다른 값이 들어 있으면 그 값을 칩 글자에 그대로 보인다.
 */

export const PRESET = { minQc: 10_000, minSupply: 10, minCoverage: 60 } as const;
export type NumFilter = keyof typeof PRESET;

export const VERDICT_CHIPS: readonly Lane[] = ["통과", "확인 대기", "제외"];

export function numChipLabel(kind: NumFilter, value: number | null): string {
  const v = value ?? PRESET[kind];
  if (kind === "minQc") return `월 검색 ≥ ${count(v)}`;
  if (kind === "minSupply") return `공급 ≥ ${count(v)}`;
  return `근거 ≥ ${v}%`;
}

/** 칩 한 번 누름 — 꺼져 있으면 기본 문턱으로 켜고, 켜져 있으면 끈다 */
export function toggleNum(query: ExploreQuery, kind: NumFilter): ExploreQuery {
  return { ...query, [kind]: query[kind] === null ? PRESET[kind] : null };
}

/** 판정 칩은 하나만 켜진다 — 켜진 것을 다시 누르면 판정 조건을 뺀다 */
export function toggleVerdict(query: ExploreQuery, lane: Lane): ExploreQuery {
  return { ...query, verdict: query.verdict === lane ? null : lane };
}

/** 범위 제목 — 표 위 한 줄과 화면 읽기 글에 쓴다 */
export function scopeTitle(query: ExploreQuery): string {
  if (query.scope === "recommend") return "오늘 추천";
  if (query.scope === "starred") return "★ 확정";
  if (query.scope === "search") return query.q ? `검색 ‘${query.q}’` : "검색";
  return query.mid ? `${query.top} › ${query.mid}` : (query.top ?? "카테고리");
}

type KeywordsOk = Extract<KeywordsRes, { ok: true }>;

/**
 * 표 위 분모 한 줄 — 판정별 행 수와 잘림. 0 과 모름을 구분한다(추천 범위의 풀 밖 제외 수는 세지 않는다 = 모름).
 */
export function countLine(res: KeywordsOk): string {
  const n = { pass: 0, pending: 0, excluded: 0, unclassified: 0 };
  for (const r of res.rows) {
    if (r.lane === "통과") n.pass += 1;
    else if (r.lane === "확인 대기") n.pending += 1;
    else if (r.lane === "제외") n.excluded += 1;
    else n.unclassified += 1;
  }
  const parts = [`통과 ${count(n.pass)}`, `확인 대기 ${count(n.pending)}`];
  if (n.unclassified > 0) parts.push(`분류 대기 ${count(n.unclassified)}`);
  if (n.excluded > 0) parts.push(`제외 ${count(n.excluded)}`);
  const shown = res.truncated ? ` · ${count(res.total)}행 중 ${count(res.rows.length)}행만` : ` · ${count(res.rows.length)}행`;
  return parts.join(" · ") + shown;
}

/** 추천 범위 요약 — 풀 크기와 쿼터 규칙(분모) */
export function recommendLine(res: KeywordsOk): string | null {
  const r = res.recommend;
  if (r === null) return null;
  return `후보 ${count(r.poolSize)}개 중 통과 ${count(r.totals.passed)} · 확인 대기 ${count(r.totals.pending)} — 판정별 상위 ${count(r.limit)}개, 상위›중위당 ${count(r.perMid)}개까지`;
}

/** 켜진 시장만, 상위가 있는 것만 — 좌측 범위 목록에 그릴 것 */
export function enabledMarkets(markets: readonly TreeMarket[]): { on: TreeMarket[]; off: number } {
  const on = markets.filter((m) => m.enabled);
  return { on, off: markets.length - on.length };
}

/** "통과/전체" — 모르면 "—" */
export function ratioText(passed: number | null, total: number | null): string {
  return `${passed === null ? "—" : count(passed)}/${total === null ? "—" : count(total)}`;
}
