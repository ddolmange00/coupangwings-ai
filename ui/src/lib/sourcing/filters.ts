import type { KeywordsRes, Lane, TreeMarket, TreeTop } from "../api/contract/keywords";
import { withScope, type ExploreQuery } from "./query.ts";
import { count } from "./format.ts";

/**
 * S2 필터 칩·요약 줄 — 순수 함수(시험 대상). 칩은 E-1 "켜진 조건"(검정 채움) 하나의 모양만 쓴다.
 * 숫자 필터는 목업(S2)의 기본 문턱을 한 번 눌러 켜는 칩이다. 주소에 다른 값이 들어 있으면 그 값을 칩 글자에 그대로 보인다.
 */

export const PRESET = { minQc: 10_000, minSupply: 10, minCoverage: 60 } as const;
export type NumFilter = keyof typeof PRESET;

export const VERDICT_CHIPS: readonly Lane[] = ["통과", "확인 대기", "제외"];

/** 칩 글자 — 내부 말(공급·근거 ≥) 대신 뜻을 쓴다(대표님 2026-10-10 "뭘 알아볼 수가 없어") */
export function numChipLabel(kind: NumFilter, value: number | null): string {
  const v = value ?? PRESET[kind];
  if (kind === "minQc") return `월 검색 ${count(v)}회 이상`;
  if (kind === "minSupply") return `도매 매물 ${count(v)}개 이상`;
  return `판단 재료 ${v}% 이상`;
}

/** 칩 설명(툴팁) */
export const NUM_CHIP_HELP: Readonly<Record<NumFilter, string>> = {
  minQc: "네이버 월간 검색 수가 이 값 이상인 키워드만",
  minSupply: "도매매·도매꾹에 이 키워드로 올라온 상품이 이 수 이상인 키워드만(매입처를 찾을 수 있는지)",
  minCoverage: "점수 계산 재료를 이 비율 이상 확보한 키워드만(낮으면 점수를 덜 믿습니다)",
};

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

/**
 * 좌측 범위 목록의 시장 한 줄 — 대표님 2026-10-10 "카테고리 목록이 길고 시끄럽다": 시장 이름 + 같은 상위 이름이 두 줄씩 반복됐다
 * (예: "수납/정리" 아래 "생활용품 25/84"). 시장이 상위 하나·중위 하나로 끝나면 그 중위로 가는 **한 줄**, 상위 하나 전체면 그 상위로 가는 한 줄,
 * 상위가 여럿이면 target null(시장 이름 아래 상위 줄들). 순서 = 통과 수 많은 순(모르면 뒤) — 어디에 볼 키워드가 많은지 먼저.
 */
export interface MarketEntry {
  label: string;
  note: string;
  passed: number | null;
  keywords: number | null;
  target: { top: string; mid: string | null; partial: boolean } | null;
  tops: TreeTop[];
}

export function marketEntries(markets: readonly TreeMarket[]): MarketEntry[] {
  const out = markets
    .filter((m) => m.enabled)
    .map((m): MarketEntry => {
      const only = m.tops.length === 1 ? m.tops[0] : undefined;
      const mid = only && only.mids.length === 1 ? only.mids[0] : undefined;
      const target = only ? { top: only.name, mid: mid ? mid.name : null, partial: mid?.partial ?? false } : null;
      return { label: m.label, note: m.note, passed: m.passed, keywords: m.keywords, target, tops: m.tops };
    });
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (b.e.passed ?? -1) - (a.e.passed ?? -1) || a.i - b.i)
    .map((x) => x.e);
}

/** "통과/전체" — 모르면 "—" */
export function ratioText(passed: number | null, total: number | null): string {
  return `${passed === null ? "—" : count(passed)}/${total === null ? "—" : count(total)}`;
}

/**
 * 사람이 접은 상위(화면 안 상태). armed = 접은 상위 주소(중위 없음)에 닿았나 —
 * 중위를 보다가 상위를 눌러 접으면 주소가 아직 중위인 채로 접힘이 먼저 생긴다(이동 중). 그때는 false.
 */
export interface TopFold {
  top: string;
  armed: boolean;
}

/**
 * 좌측 범위 목록의 상위 한 줄 — 펼침은 주소(scope=cat&top)와 화면 안 접힘(fold) 둘로 정한다.
 * 지금 보는 상위라도 사람이 접었으면 중위를 숨긴다. 단 주소에 중위가 있으면 편다(선택된 중위가 숨은 채 aria-current 로 남지 않게).
 */
export function topExpanded(query: ExploreQuery, top: string, fold: TopFold | null): boolean {
  return query.scope === "cat" && query.top === top && !(fold?.top === top && query.mid === null);
}

/**
 * 상위 한 줄을 눌렀을 때 — go = 갈 주소 상태(null 이면 이동하지 않는다) · fold = 누른 뒤의 접힘.
 *   다른 상위 → 그 상위로 가서 펼친다.
 *   펼쳐진 상위 → 접는다. 그 아래 중위를 보던 중이면 상위로 올라간다(숨긴 중위가 선택된 채 남지 않게).
 *   접어 둔 지금 상위(중위 없는 주소) → 이동 없이 다시 편다.
 */
export function topToggle(query: ExploreQuery, top: string, fold: TopFold | null): { go: ExploreQuery | null; fold: TopFold | null } {
  if (!(query.scope === "cat" && query.top === top)) return { go: withScope(query, "cat", { top }), fold: null };
  if (fold?.top === top && query.mid === null) return { go: null, fold: null };
  return query.mid === null ? { go: null, fold: { top, armed: true } } : { go: withScope(query, "cat", { top }), fold: { top, armed: false } };
}

/**
 * 주소가 바뀐 뒤의 접힘 — 다른 상위로 가면 푼다. 접은 상위 주소에 닿으면 armed.
 * armed 뒤에 주소에 다시 중위가 오면(뒤로가기로 top=X&mid=Y · 중위 누름) 푼다. 바뀔 것이 없으면 같은 값을 돌려준다.
 */
export function foldAfter(query: ExploreQuery, fold: TopFold | null): TopFold | null {
  if (fold === null) return null;
  if (!(query.scope === "cat" && query.top === fold.top)) return null;
  if (query.mid === null) return fold.armed ? fold : { top: fold.top, armed: true };
  return fold.armed ? null : fold;
}
