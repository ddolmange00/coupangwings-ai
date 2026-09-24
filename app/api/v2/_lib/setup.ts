import type { CollectRunRow, CriteriaField, MarketsSaveReq, TrialRes, TrialRow } from "@/ui/src/lib/api/contract/setup";
import { judge, SALES_MODE_LABEL, type SourcingCriteria } from "../../../../lib/criteria.ts";
import type { ProductCandidate } from "../../../../lib/productResolve.ts";

/**
 * S6 #22·#23·#24 모양 — 순수 함수(시험 대상).
 * 조건 시험은 CriteriaWorkbench.tsx(RELAXERS · applyCriteria · gains)를 서버로 옮긴 것이다 — ui 는 루트 lib 를 부르지 않는다.
 */

/** 이 조건만 풀면 — 한 칸씩(나머지 조건은 그대로) */
export const RELAXERS: Readonly<Partial<Record<CriteriaField, (c: SourcingCriteria) => SourcingCriteria>>> = {
  minMarginRate: (c) => ({ ...c, minMarginRate: 0 }),
  minMarginRateDome: (c) => ({ ...c, minMarginRateDome: 0 }),
  cost: (c) => ({ ...c, cost: { min: null, max: null } }),
  evidence: (c) => ({ ...c, evidence: "any" }),
  minGrade: (c) => ({ ...c, minGrade: null }),
  moq: (c) => ({ ...c, maxMoq: null }),
  allow: (c) => ({ ...c, allow: { consign: true, purchase: true, overseas: true } }),
  capital: (c) => ({ ...c, maxInitialCapital: null }),
  risk: (c) => ({ ...c, maxStockRisk: "미확인" }),
};

type TrialBody = Omit<Extract<TrialRes, { ok: true }>, "ok" | "asOf" | "keyword" | "cachedAt">;

export function trialOf(candidates: readonly ProductCandidate[], criteria: SourcingCriteria): TrialBody {
  const blockedBy: Partial<Record<CriteriaField, number>> = {};
  const rows: TrialRow[] = candidates.map((c) => {
    const v = judge(c, criteria);
    for (const f of v.failures) blockedBy[f.field as CriteriaField] = (blockedBy[f.field as CriteriaField] ?? 0) + 1;
    return {
      id: c.id,
      title: c.title,
      mode: SALES_MODE_LABEL[c.origin] ?? c.origin,
      cost: c.supply?.price ?? null,
      moq: c.supply?.moq ?? null,
      marginRate: c.margin?.rate ?? c.suggested?.marginRate ?? null,
      grade: c.grade,
      pass: v.pass,
      failures: v.failures.map((f) => ({ field: f.field as CriteriaField, why: f.why })),
      unknown: v.unknown.map((f) => ({ field: f.field as CriteriaField, why: f.why })),
    };
  });
  const passed = rows.filter((r) => r.pass).length;
  const gains: Partial<Record<CriteriaField, number>> = {};
  for (const [field, relax] of Object.entries(RELAXERS) as [CriteriaField, (c: SourcingCriteria) => SourcingCriteria][]) {
    if (!blockedBy[field]) continue;
    const loosened = relax(criteria);
    gains[field] = candidates.filter((c) => judge(c, loosened).pass).length - passed;
  }
  const rates = rows.filter((r) => r.pass && r.marginRate !== null).map((r) => r.marginRate as number);
  // 통과 먼저, 그다음 마진 높은 순
  rows.sort((a, b) => Number(b.pass) - Number(a.pass) || (b.marginRate ?? -Infinity) - (a.marginRate ?? -Infinity));
  return {
    total: rows.length,
    passed,
    blockedBy,
    gains,
    avgMarginRate: rates.length ? rates.reduce((s, r) => s + r, 0) / rates.length : null,
    rows,
  };
}

/** `criteria=` 쿼리(JSON) — 못 읽으면 null(라우트가 저장값을 쓴다) */
export function criteriaParam(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * 수집 단계 라벨. 🔴 모르는 tier 를 다른 이름으로 떨어뜨리지 않는다 — 원문 그대로(Pipeline.tsx TIER_LABEL 계승).
 */
const TIER_LABEL: Readonly<Record<string, string>> = {
  keywords: "수요",
  watchlist: "후보 선별",
  supply: "공급",
  market: "시장가",
  category: "분류",
  match: "상품매칭",
  signals: "변화 신호",
  sourcing: "매일 소싱",
};

export function collectRunRows(
  rows: readonly { run_id: number; tier: string; snapshot_date: string; seeds_total: number; seeds_ok: number; seeds_failed: number; rows_written: number; finished_at: string | null }[],
): CollectRunRow[] {
  return rows.map((r) => ({
    runId: r.run_id,
    tier: r.tier,
    tierLabel: TIER_LABEL[r.tier] ?? r.tier,
    snapshotDate: r.snapshot_date,
    seedsTotal: r.seeds_total ?? 0,
    seedsOk: r.seeds_ok ?? 0,
    seedsFailed: r.seeds_failed ?? 0,
    rowsWritten: r.rows_written ?? 0,
    finishedAt: r.finished_at,
  }));
}

export const SEEDS_MAX = 20;
export const CLASSIFY_MAX = 1_000;

/**
 * #23 본문 — 셋 중 하나 이상. 모르는 시장 라벨은 저장하지 않고 거절한다(저장했다가 수집이 무시하면 조용한 누락).
 */
export function parseMarketsSave(body: unknown, labels: readonly string[]): { ok: true; req: MarketsSaveReq } | { ok: false; reason: string } {
  if (!body || typeof body !== "object") return { ok: false, reason: "JSON 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  const req: MarketsSaveReq = {};
  if (b.focus !== undefined) {
    if (!Array.isArray(b.focus) || b.focus.some((v) => typeof v !== "string")) return { ok: false, reason: "focus 는 시장 이름 배열이어야 합니다" };
    const focus = [...new Set((b.focus as string[]).map((v) => v.trim()).filter(Boolean))];
    const unknown = focus.filter((v) => !labels.includes(v));
    if (unknown.length) return { ok: false, reason: `알 수 없는 수집 시장입니다 — ${unknown.join(", ")}` };
    req.focus = focus;
  }
  if (b.seeds !== undefined) {
    if (!Array.isArray(b.seeds) || b.seeds.some((v) => typeof v !== "string")) return { ok: false, reason: "seeds 는 글자 배열이어야 합니다" };
    const seeds = [...new Set((b.seeds as string[]).map((v) => v.trim()).filter(Boolean))];
    if (seeds.length > SEEDS_MAX) return { ok: false, reason: `사용자 추가 시드는 최대 ${SEEDS_MAX}개입니다 — 지금 ${seeds.length}개` };
    const long = seeds.find((s) => [...s].length > 30);
    if (long) return { ok: false, reason: `시드는 30자 이하여야 합니다 — ${long.slice(0, 30)}…` };
    req.seeds = seeds;
  }
  if (b.classifyLimit !== undefined) {
    const n = Number(b.classifyLimit);
    if (!Number.isFinite(n) || n < 1 || n > CLASSIFY_MAX) return { ok: false, reason: `한 번에 분류할 키워드 수는 1~${CLASSIFY_MAX.toLocaleString("ko-KR")} 사이여야 합니다` };
    req.classifyLimit = Math.round(n);
  }
  if (req.focus === undefined && req.seeds === undefined && req.classifyLimit === undefined) return { ok: false, reason: "바꿀 값(focus · seeds · classifyLimit)이 없습니다" };
  return { ok: true, req };
}
