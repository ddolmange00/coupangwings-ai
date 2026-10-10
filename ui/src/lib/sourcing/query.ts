import type { KeywordRow, KeywordScope, Lane } from "../api/contract/keywords";

/**
 * S2 주소 쿼리 ↔ 화면 상태 — 순수 함수(시험 대상).
 * 범위·필터가 주소에 남아 뒤로가기로 복원된다(S2 완료 조건 ②). 선택(열린 키워드)은 경로 /sourcing/k/:keyword 가 맡는다.
 * 근거(minCoverage)는 화면에서 %(0~100)로 받고, #10 에는 0~1 소수로 보낸다(contract/keywords.ts).
 */

export interface ExploreQuery {
  scope: KeywordScope;
  top: string | null;
  mid: string | null;
  q: string | null;
  verdict: Lane | null;
  minQc: number | null;
  minSupply: number | null;
  /** 화면 % (0~100) */
  minCoverage: number | null;
  /** recommend 판정별 행 수(1~300). null = 서버 기본 12 */
  limit: number | null;
  /** 화면 안 조건 — 후보 상품(대표 후보)이 있는 키워드만. #10 에는 보내지 않는다(#17k 를 화면이 붙인다) */
  cand: boolean;
  /** market 범위의 시장 이름(주소·#10 m) — 시장 앵커 경로 아래 키워드만(contract/keywords.ts market) */
  market: string | null;
  /** market 범위 안 기준 분류 칸의 전체 경로(주소·#10 sub, #9 nodes[].path). null = 시장 전체 */
  sub: string | null;
}

export const DEFAULT_QUERY: ExploreQuery = {
  scope: "recommend",
  top: null,
  mid: null,
  q: null,
  verdict: null,
  minQc: null,
  minSupply: null,
  minCoverage: null,
  limit: null,
  cand: false,
  market: null,
  sub: null,
};

const SCOPES: readonly KeywordScope[] = ["recommend", "starred", "cat", "market", "search"];
const LANES: readonly Lane[] = ["통과", "확인 대기", "제외"];

function text(sp: URLSearchParams, name: string, max = 100): string | null {
  const v = sp.get(name)?.trim();
  return v ? v.slice(0, max) : null;
}

function wholeNumber(
  sp: URLSearchParams,
  name: string,
  label: string,
  min: number,
  max: number,
  problems: string[],
): number | null {
  const raw = sp.get(name)?.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    problems.push(`${label} 값 ‘${raw}’ 을(를) 읽지 못해 조건에서 뺐습니다(${min}~${max.toLocaleString("ko-KR")})`);
    return null;
  }
  return Math.round(n);
}

/**
 * 주소 → 상태. 읽지 못한 값은 조용히 버리지 않고 problems 에 문장으로 남긴다(화면이 알림 줄로 보여준다).
 */
export function parseExplore(sp: URLSearchParams): { query: ExploreQuery; problems: string[] } {
  const problems: string[] = [];
  const rawScope = sp.get("scope")?.trim() ?? "";
  let scope: KeywordScope = "recommend";
  if (rawScope) {
    if ((SCOPES as readonly string[]).includes(rawScope)) scope = rawScope as KeywordScope;
    else problems.push(`모르는 범위 ‘${rawScope}’ — 오늘 추천으로 봅니다`);
  }
  const rawVerdict = sp.get("verdict")?.trim() ?? "";
  let verdict: Lane | null = null;
  if (rawVerdict) {
    if ((LANES as readonly string[]).includes(rawVerdict)) verdict = rawVerdict as Lane;
    else problems.push(`모르는 판정 ‘${rawVerdict}’ — 판정 조건을 뺐습니다`);
  }
  const top = text(sp, "top");
  if (scope === "cat" && top === null) {
    problems.push("카테고리 범위에 상위 분류가 없습니다 — 오늘 추천으로 봅니다");
    scope = "recommend";
  }
  const market = text(sp, "m");
  if (scope === "market" && market === null) {
    problems.push("시장 범위에 시장 이름이 없습니다 — 오늘 추천으로 봅니다");
    scope = "recommend";
  }
  const query: ExploreQuery = {
    scope,
    top,
    mid: top === null ? null : text(sp, "mid"),
    q: text(sp, "q"),
    verdict,
    minQc: wholeNumber(sp, "minQc", "월 검색", 0, 10_000_000, problems),
    minSupply: wholeNumber(sp, "minSupply", "공급 후보", 0, 1_000_000, problems),
    minCoverage: wholeNumber(sp, "minCoverage", "근거 %", 0, 100, problems),
    limit: scope === "recommend" ? wholeNumber(sp, "limit", "행 수", 1, 300, problems) : null,
    cand: sp.get("cand") === "1",
    market: scope === "market" ? market : null,
    // 깊은 분류 경로는 100자를 넘을 수 있다 — 서버가 시장 앵커 안인지 검사한다
    sub: scope === "market" ? text(sp, "sub", 300) : null,
  };
  return { query, problems };
}

/** 상태 → 주소 쿼리(기본값은 싣지 않는다 — 같은 상태는 늘 같은 주소). */
export function toSearchParams(query: ExploreQuery): URLSearchParams {
  const sp = new URLSearchParams();
  if (query.scope !== "recommend") sp.set("scope", query.scope);
  if (query.top) sp.set("top", query.top);
  if (query.top && query.mid) sp.set("mid", query.mid);
  if (query.q) sp.set("q", query.q);
  if (query.verdict) sp.set("verdict", query.verdict);
  if (query.minQc !== null) sp.set("minQc", String(query.minQc));
  if (query.minSupply !== null) sp.set("minSupply", String(query.minSupply));
  if (query.minCoverage !== null) sp.set("minCoverage", String(query.minCoverage));
  if (query.scope === "recommend" && query.limit !== null) sp.set("limit", String(query.limit));
  if (query.cand) sp.set("cand", "1");
  if (query.scope === "market" && query.market) sp.set("m", query.market);
  if (query.scope === "market" && query.market && query.sub) sp.set("sub", query.sub);
  return sp;
}

/** #10 요청 쿼리 — scope 는 늘 싣고, 근거는 0~1 소수로. 이 문자열이 목록 캐시 열쇠다. */
export function apiParams(query: ExploreQuery): string {
  const sp = new URLSearchParams();
  sp.set("scope", query.scope);
  if (query.top) sp.set("top", query.top);
  if (query.top && query.mid) sp.set("mid", query.mid);
  if (query.q) sp.set("q", query.q);
  if (query.verdict) sp.set("verdict", query.verdict);
  if (query.minQc !== null) sp.set("minQc", String(query.minQc));
  if (query.minSupply !== null) sp.set("minSupply", String(query.minSupply));
  if (query.minCoverage !== null) sp.set("minCoverage", String(query.minCoverage / 100));
  if (query.scope === "recommend" && query.limit !== null) sp.set("limit", String(query.limit));
  if (query.scope === "market" && query.market) sp.set("m", query.market);
  if (query.scope === "market" && query.market && query.sub) sp.set("sub", query.sub);
  return sp.toString();
}

/** 범위를 바꾼다 — 범위에 딸린 것(상위·중위·검색어·행 수·시장·칸)은 비우고 공통 필터는 남긴다(A-4 규칙 5). */
export function withScope(
  query: ExploreQuery,
  scope: KeywordScope,
  extra: { top?: string | null; mid?: string | null; q?: string | null; market?: string | null; sub?: string | null } = {},
): ExploreQuery {
  const market = scope === "market" ? (extra.market ?? null) : null;
  return { ...query, scope, top: extra.top ?? null, mid: extra.mid ?? null, q: extra.q ?? null, limit: null, market, sub: market === null ? null : (extra.sub ?? null) };
}

export function filtersActive(query: ExploreQuery): boolean {
  return query.verdict !== null || query.minQc !== null || query.minSupply !== null || query.minCoverage !== null || query.cand;
}

export function clearFilters(query: ExploreQuery): ExploreQuery {
  return { ...query, verdict: null, minQc: null, minSupply: null, minCoverage: null, cand: false };
}

/** 표 묶음 — 통과가 기본 표, 확인 대기·분류 대기·제외는 접힌 묶음(A-3 4단계). 행은 서버가 만든 그대로(순서 유지). */
export interface RowGroups {
  pass: KeywordRow[];
  pending: KeywordRow[];
  unclassified: KeywordRow[];
  excluded: KeywordRow[];
}

export function groupRows(rows: readonly KeywordRow[]): RowGroups {
  const groups: RowGroups = { pass: [], pending: [], unclassified: [], excluded: [] };
  for (const row of rows) {
    if (row.lane === "통과") groups.pass.push(row);
    else if (row.lane === "확인 대기") groups.pending.push(row);
    else if (row.lane === "제외") groups.excluded.push(row);
    else groups.unclassified.push(row);
  }
  return groups;
}
