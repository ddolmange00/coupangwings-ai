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

/** 분류 경로의 끝 마디 — "문구/오피스 > 문구/학용품 > 포장/파티용품" → "포장/파티용품" */
export function lastSegment(path: string): string {
  const parts = path.split(">").map((x) => x.trim()).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** 범위 제목 — 표 위 한 줄과 화면 읽기 글에 쓴다 */
export function scopeTitle(query: ExploreQuery): string {
  if (query.scope === "recommend") return "오늘 추천";
  if (query.scope === "starred") return "★ 확정";
  if (query.scope === "search") return query.q ? `검색 ‘${query.q}’` : "검색";
  if (query.scope === "market") return query.sub ? `${query.market ?? "시장"} › ${lastSegment(query.sub)}` : (query.market ?? "시장");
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
 * 시장은 늘 한 줄(이름 = 시장 이름)이고, 누르면 #10 market 범위로 간다 — 시장 기준 분류(앵커) 경로 아래 키워드만, 수동 제외는 빼고
 * (대표님 2026-10-11 "상위 목록 밑에 하위목록을 세팅해 두고 제한"). 그래서 좌측 수 = 표 행 수다(예전 cat 범위는 중위 전체를 보여
 * 파티/이벤트가 문구/학용품 전체 558개로 보였다).
 *   parts — 첫 칸 = 전체(시장 전체), 그 뒤 #9 nodes(앵커가 하나면 그 바로 아래 분류, 여럿이면 앵커마다). 표 위 칩으로 고른다.
 * 순서 = 통과 수 많은 순(모르면 뒤) — 어디에 볼 키워드가 많은지 먼저.
 */
export interface MarketPart {
  /** 이 칸이 속한 시장 이름 */
  market: string;
  /** 기준 분류 전체 경로(#10 sub) — null = 시장 전체 */
  path: string | null;
  /** 칩 글자 — "전체" · 경로 끝 마디 */
  label: string;
  passed: number | null;
  keywords: number | null;
}

export interface MarketEntry {
  label: string;
  note: string;
  passed: number | null;
  keywords: number | null;
  /** 첫 칸은 늘 전체 */
  parts: [MarketPart, ...MarketPart[]];
}

function partsOf(m: TreeMarket): [MarketPart, ...MarketPart[]] {
  return [
    { market: m.label, path: null, label: "전체", passed: m.passed, keywords: m.keywords },
    ...m.nodes.map((n) => ({ market: m.label, path: n.path, label: n.label, passed: n.passed, keywords: n.keywords })),
  ];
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
  return query.scope === "market" && query.market === part.market && (query.sub ?? null) === part.path;
}

/** 지금 주소가 어느 시장인가 — market 범위의 시장 이름(m). 다른 범위(같은 중위 보기 cat 포함)는 시장 선택 없음 */
export function marketOf(entries: readonly MarketEntry[], query: ExploreQuery): MarketEntry | null {
  if (query.scope !== "market" || query.market === null) return null;
  return entries.find((e) => e.label === query.market) ?? null;
}

/** 시장(또는 그 안 칩)으로 가는 주소 상태 — 공통 필터는 남긴다 */
export function partQuery(query: ExploreQuery, market: MarketEntry, part: MarketPart): ExploreQuery {
  return withScope(query, "market", { market: market.label, sub: part.path });
}

/** "통과/전체" — 모르면 "—" */
export function ratioText(passed: number | null, total: number | null): string {
  return `${passed === null ? "—" : count(passed)}/${total === null ? "—" : count(total)}`;
}
