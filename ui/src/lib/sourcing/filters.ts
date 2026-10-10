import type { KeywordsRes, Lane, TreeMarket } from "../api/contract/keywords";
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
  if (query.market) return query.mid && query.mid !== query.market ? `${query.market} › ${query.mid}` : query.market;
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
 * 좌측 범위 목록 = 켜진 시장 **한 줄씩**(대표님 2026-10-10 "중복되는 게 있고 펼쳐지는 게 부자연스럽다").
 * 예전에는 상위가 여럿인 시장(파티/이벤트 = 문구/오피스›문구/학용품 일부 + 가구/홈데코›원예/가드닝 일부)이 그 상위 이름 줄을 따로 그려
 * "문구/오피스"가 두 번, "가구/홈데코 33/318"이 "원예 33/318"과 같은 줄로 보였고, 상위를 누르면 목록 안에서 중위가 밀려 내려왔다.
 * 이제 시장은 늘 한 줄(이름 = 시장 이름)이고, 그 시장 안 세부 분류(parts)는 표 위 칩으로 고른다(목록이 움직이지 않는다).
 *   parts — 시장이 상위 하나 전체면 [전체(상위) · 중위들], 아니면 덮는 (상위, 중위)마다 하나. 첫 칸 = 시장을 누르면 가는 곳.
 *   🔴 키워드 표(#10 cat)는 상위·중위 두 단계로만 거른다 — 시장 기준이 중위보다 깊으면(partial) 그 중위 전체가 보인다(칩 제목에 적는다).
 * 순서 = 통과 수 많은 순(모르면 뒤) — 어디에 볼 키워드가 많은지 먼저.
 */
export interface MarketPart {
  top: string;
  mid: string | null;
  /** 칩 글자 — "전체" · 중위 이름(일부면 " ·일부") */
  label: string;
  partial: boolean;
  passed: number | null;
  keywords: number | null;
}

export interface MarketEntry {
  label: string;
  note: string;
  passed: number | null;
  keywords: number | null;
  /** 비었으면 요약 준비 전(갈 곳 없음) */
  parts: MarketPart[];
}

function partsOf(m: TreeMarket): MarketPart[] {
  const wholeTop = m.tops.length === 1 && m.anchors.some((a) => !a.includes(">") && a.trim() === m.tops[0]?.name);
  const out: MarketPart[] = [];
  for (const t of m.tops) {
    if (wholeTop) out.push({ top: t.name, mid: null, label: "전체", partial: false, passed: t.passed, keywords: t.keywords });
    for (const mid of t.mids) {
      out.push({ top: t.name, mid: mid.name, label: `${mid.name}${mid.partial ? " ·일부" : ""}`, partial: mid.partial, passed: mid.passed, keywords: mid.keywords });
    }
    // 중위 요약이 없는 상위(드묾) — 상위로 간다
    if (!wholeTop && t.mids.length === 0) out.push({ top: t.name, mid: null, label: t.name, partial: false, passed: t.passed, keywords: t.keywords });
  }
  return out;
}

export function marketEntries(markets: readonly TreeMarket[]): MarketEntry[] {
  return markets
    .filter((m) => m.enabled)
    .map((m, i) => ({ e: { label: m.label, note: m.note, passed: m.passed, keywords: m.keywords, parts: partsOf(m) } satisfies MarketEntry, i }))
    .sort((a, b) => (b.e.passed ?? -1) - (a.e.passed ?? -1) || a.i - b.i)
    .map((x) => x.e);
}

/** 이 칩이 지금 주소인가 */
export function partOn(part: MarketPart, query: ExploreQuery): boolean {
  return query.scope === "cat" && query.top === part.top && (query.mid ?? null) === part.mid;
}

/**
 * 지금 주소가 어느 시장인가 — 주소에 시장 이름(m)이 있고 그 시장이 이 칸을 덮으면 그것, 없으면 이 칸을 덮는 첫 시장(통과 많은 순).
 * 같은 중위를 두 시장이 덮을 수 있다(원예 · 파티/이벤트) — 그래서 누른 시장 이름을 주소에 싣는다.
 */
export function marketOf(entries: readonly MarketEntry[], query: ExploreQuery): MarketEntry | null {
  if (query.scope !== "cat") return null;
  const covers = (e: MarketEntry) => e.parts.some((p) => partOn(p, query));
  const named = query.market === null ? undefined : entries.find((e) => e.label === query.market);
  if (named && covers(named)) return named;
  return entries.find(covers) ?? null;
}

/** 시장(또는 그 안 칩)으로 가는 주소 상태 — 공통 필터는 남긴다 */
export function partQuery(query: ExploreQuery, market: MarketEntry, part: MarketPart): ExploreQuery {
  return withScope(query, "cat", { top: part.top, mid: part.mid, market: market.label });
}

/** "통과/전체" — 모르면 "—" */
export function ratioText(passed: number | null, total: number | null): string {
  return `${passed === null ? "—" : count(passed)}/${total === null ? "—" : count(total)}`;
}
