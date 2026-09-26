import type { DatabaseSync } from "node:sqlite";
import type {
  KeywordDetailRes,
  KeywordExcludedKind,
  KeywordHead,
  KeywordVerdict,
  LegalJudgement,
  Missing,
  WatchStatus,
} from "../../../../ui/src/lib/api/contract/keywordDetail.ts";
import { keywordLineageSql } from "../../../../lib/db.ts";
import { readKeywordLookup, readSearchRowContext, searchTableRow, type StoredKeywordLookup } from "../../../../lib/keywordLookup.ts";
import { resolveKeywords, type KeywordCandidate, type ResolveDeps } from "../../../../lib/keywordResolve.ts";
import { judge, type GateInput } from "../../../../lib/legalGate.ts";
import { LEVEL_NAME, isBlocked, needsAck } from "../../../../lib/legalGateView.ts";
import { lineageLabel } from "../../../../lib/lineageLabel.ts";

/**
 * #12 GET /api/v2/sourcing/keywords/{kw} — 키워드 상세의 모양 변환.
 *
 * 🔴 저장분만 읽는다: 읽기 전용 DB 핸들 + 외부 호출 금지 의존성(NO_EXTERNAL). resolveKeywords 는 list 모드·trends:false 로만
 *    부르는데 이 경로는 의존성을 부르지 않는다(lib/keywordResolve.ts:600-641). 혹시 불리면 사유가 missing 에 그대로 드러난다.
 * 🔴 매입가·마진 숫자는 싣지 않는다(S3 완료 조건 ②) — keywordDetail(lib/db.ts:667)의 supply.min_cost·median_cost,
 *    market_price 분포를 일부러 읽지 않는다. 판매 쪽 시세는 등급 성분(가격대)으로만 들어간다.
 */

type Body<R> = Omit<Extract<R, { ok: true }>, "ok" | "asOf">;
export type KeywordDetailBody = Body<KeywordDetailRes>;

export const NO_EXTERNAL_REASON = "GET 저장분 경로 — 외부 호출을 하지 않습니다(조회는 [조회] 버튼)";

/** 외부 호출 금지 의존성 — 불리면 실패 사유를 돌려준다(조용한 빈 성공 아님) */
export function noExternalResolveDeps(now: Date): ResolveDeps {
  const fail = async () => ({ ok: false as const, reason: NO_EXTERNAL_REASON });
  return {
    keywordTool: fail,
    averagePositionBid: fail,
    keywordFingerprint: fail,
    isAdultKeyword: fail,
    searchSupply: fail,
    fetchTrends: fail,
    categoryRanks: fail,
    now: () => now,
  };
}

const tableExists = (db: DatabaseSync, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const columnExists = (db: DatabaseSync, table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as { name: string }[]).some((c) => c.name === column);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 법무 판정 + 판정 헬퍼 + 한 줄 요약 — 키워드·SKU 가 같이 쓴다 */
export function legalJudgement(input: GateInput): LegalJudgement {
  const verdict = judge(input);
  const summary = verdict.reason
    ? verdict.reason
    : verdict.hits.length
      ? verdict.hits.map((h) => `${LEVEL_NAME[h.level]} · ${h.label} (${h.matchedOn}) — ${h.action}`).join(" / ")
      : "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)";
  return { ...verdict, blocked: isBlocked(verdict), needsAck: needsAck(verdict), summary };
}

interface ScoreRow {
  snapshot_date: string;
  score: number;
  coverage: number;
  verdict_screen: string | null;
  reason_screen: string | null;
  legal_blocked: number;
  blocked_reason: string | null;
  scope_blocked: number;
  scope_reason: string | null;
  scored_at: string;
}

/** 채점 스냅샷(keyword_score 최신 날짜 — S2 표 #10 과 같은 스냅샷)의 이 키워드 행 */
function readScoreRow(db: DatabaseSync, keyword: string): ScoreRow | null {
  if (!tableExists(db, "keyword_score")) return null;
  const scope = columnExists(db, "keyword_score", "scope_blocked")
    ? "scope_blocked, scope_reason"
    : "0 AS scope_blocked, NULL AS scope_reason";
  const row = db
    .prepare(
      `SELECT snapshot_date, score, coverage, verdict_screen, reason_screen, legal_blocked, blocked_reason, ${scope}, scored_at
         FROM keyword_score
        WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_score) AND keyword = ?`,
    )
    .get(keyword) as ScoreRow | undefined;
  return row ?? null;
}

const WATCH: readonly string[] = ["candidate", "confirmed", "rejected", "starred", "excluded"];

type HeadVerdict = {
  verdict: KeywordVerdict | null;
  excludedKind: KeywordExcludedKind | null;
  reason: string | null;
  score: number | null;
  coverage: number | null;
};

/** 자동 게이트·사용자 상태(watchlist.status) → 판정 — Rust status_lane(rust/server/src/keywords.rs)·CategoryKeywords.tsx STATUS_LANE 과 같다 */
function statusLane(status: string | undefined): { verdict: KeywordVerdict | null; excludedKind: KeywordExcludedKind | null } {
  if (status === "confirmed" || status === "starred") return { verdict: "통과", excludedKind: null };
  if (status === "candidate") return { verdict: "확인 대기", excludedKind: null };
  if (status === "rejected" || status === "hidden") return { verdict: "제외", excludedKind: "rejected" };
  return { verdict: null, excludedKind: null };
}

/**
 * 머리 판정 — S2 공용 표 행(ui/src/lib/api/contract/keywords.ts KeywordRow 머리말의 채우는 규칙, Rust assemble)과 **같은 순서**:
 *   채점 행이 있으면 ① 법무 ② 범위 ③ 지금 분류가 비상품 ④ 화면 레인(verdict_screen)
 *   채점 행이 없고 수집 스냅샷에 있으면 추천 풀 진입 조건(poolExclusion — 검색 행 searchTableRow 와 같은 함수) → 분류 대기
 *   채점 행도 스냅샷도 없으면 ③ 비상품만
 *   그 밖 watchlist(confirmed·starred 통과 · candidate 확인 대기 · rejected·hidden 제외·rejected)
 *   사유가 비면 gate_note → "동일상품 확인 SKU N개"
 * 검색 저장분(keyword_lookup)이 채점보다 늦으면 그 행이 이긴다 — #10 scope=search 의 선택 규칙과 같다.
 */
function headVerdict(
  score: ScoreRow | null,
  ctx: ReturnType<typeof readSearchRowContext>,
  lookup: StoredKeywordLookup | null,
  snapshotCandidate: KeywordCandidate | null,
  matchN: number,
): HeadVerdict {
  if (lookup && (!score || lookup.lookedUpAt > score.scored_at)) {
    const row = searchTableRow(lookup.candidate, ctx);
    return { verdict: row.lane, excludedKind: row.excludedKind, reason: row.reason, score: row.score, coverage: row.coverage };
  }
  const note = ctx.category?.productNote ? ` — ${ctx.category.productNote}` : "";
  const nonProduct = ctx.category?.isProduct === 0 || ctx.category?.sourcingFit === 0;
  const nonProductReason = `${ctx.category?.isProduct === 0 ? "비상품 판정" : "소싱 부적합 판정"}${note}`;
  let primary: HeadVerdict | null = null;
  if (score) {
    const stored = { score: score.score, coverage: score.coverage };
    if (score.legal_blocked === 1) {
      primary = { verdict: "제외", excludedKind: "legal", reason: score.blocked_reason ?? "법무 차단(사유 미기록)", score: null, coverage: null };
    } else if (score.scope_blocked === 1) {
      primary = { verdict: "제외", excludedKind: "scope", reason: score.scope_reason ?? "범위 제외(사유 미기록)", ...stored };
    } else if (nonProduct) {
      primary = { verdict: "제외", excludedKind: "nonProduct", reason: nonProductReason, ...stored };
    } else if (score.verdict_screen === "통과" || score.verdict_screen === "확인 대기") {
      primary = { verdict: score.verdict_screen, excludedKind: null, reason: score.reason_screen, ...stored };
    }
  } else if (snapshotCandidate) {
    // 채점 풀 밖 — 왜 밖인지는 검색 행과 같은 함수가 말한다(채점 표의 제외는 채점 행이 있을 때만 본다 → exclusion 비움)
    const row = searchTableRow({ ...snapshotCandidate, exclusion: null }, ctx);
    if (row.lane === "제외" || row.lane === null) {
      primary = { verdict: row.lane, excludedKind: row.excludedKind, reason: row.reason, score: null, coverage: null };
    }
  } else if (nonProduct) {
    primary = { verdict: "제외", excludedKind: "nonProduct", reason: nonProductReason, score: null, coverage: null };
  }
  const head: HeadVerdict = primary ?? { ...statusLane(ctx.watch?.status), reason: null, score: null, coverage: null };
  const reason = head.reason ?? ctx.watch?.gateNote ?? (matchN > 0 ? `동일상품 확인 SKU ${matchN.toLocaleString("ko-KR")}개` : null);
  return { ...head, reason };
}

export async function buildKeywordDetail(
  db: DatabaseSync,
  keyword: string,
  now: Date,
): Promise<{ asOf: string; body: KeywordDetailBody }> {
  const missing: Missing[] = [];

  const history = tableExists(db, "keyword_daily")
    ? (
        db
          .prepare("SELECT snapshot_date, total_qc FROM keyword_daily WHERE keyword = ? ORDER BY snapshot_date")
          .all(keyword) as { snapshot_date: string; total_qc: number }[]
      ).map((row) => ({ snapshotDate: row.snapshot_date, monthlyQc: row.total_qc }))
    : [];
  const snapshotDate = history.at(-1)?.snapshotDate ?? null;
  const collected = snapshotDate !== null;

  let lookup: StoredKeywordLookup | null = null;
  try {
    lookup = readKeywordLookup(db, keyword);
  } catch (error) {
    missing.push({ field: "lookup", reason: `직접 검색 저장분을 읽지 못했습니다 — ${message(error)}` });
  }

  // 소속 — keywordLineageSql(① 쿠팡 판정 ② 수집 계보). 수집 전이면 검색 저장분의 소속.
  let lineage: { top: string | null; mid: string | null; path: string | null; source: "coupang-predict" | "seed" | null } = {
    top: null,
    mid: null,
    path: null,
    source: null,
  };
  if (collected) {
    const sql = keywordLineageSql(db, "k");
    const row = db
      .prepare(
        `SELECT ${sql.top} AS top, ${sql.mid} AS mid, ${sql.path} AS path, ${sql.source} AS source
           FROM keyword_daily k ${sql.joins} WHERE k.snapshot_date = ? AND k.keyword = ?`,
      )
      .get(snapshotDate, keyword) as typeof lineage | undefined;
    if (row) lineage = row;
  } else if (lookup?.candidate.category && lookup.candidate.category.source !== "datalab") {
    const parts = lookup.candidate.category.path?.split(" > ").map((p) => p.trim()).filter(Boolean) ?? [];
    lineage = { top: parts[0] ?? null, mid: parts[1] ?? null, path: lookup.candidate.category.path, source: lookup.candidate.category.source };
  }
  if (!lineage.source) missing.push({ field: "category", reason: "소속 미확인 — 쿠팡 카테고리 판정도 수집 계보(큐레이션 시드)도 없습니다" });

  let candidate: KeywordCandidate | null = null;
  if (collected) {
    const resolved = await resolveKeywords(
      db,
      { mode: "list", snapshotDate, keywords: [keyword], trends: false },
      noExternalResolveDeps(now),
    );
    if (!resolved.ok) missing.push({ field: "candidate", reason: resolved.reason });
    else candidate = resolved.data[0] ?? null;
  } else if (lookup) {
    candidate = lookup.candidate;
  }

  const score = readScoreRow(db, keyword);
  const ctx = readSearchRowContext(db, keyword);
  const matchN = tableExists(db, "product_match")
    ? Number(
        (db.prepare("SELECT COUNT(*) AS n FROM product_match WHERE keyword = ? AND verdict = 'matched'").get(keyword) as { n: number }).n,
      )
    : 0;
  const verdict = headVerdict(score, ctx, lookup, collected ? candidate : null, matchN);
  if (verdict.verdict === null) {
    missing.push({
      field: "verdict",
      reason: !collected && !lookup
        ? "수집된 적 없는 키워드입니다 — [조회]로 그 자리에서 조회합니다"
        : (verdict.reason ?? "채점 표에 없고 자동 선별 판단도 없습니다 — 다음 수집 채점 때 판정됩니다"),
    });
  }

  const series = lookup?.candidate.evidence.trendSeries ?? null;
  if (!series) {
    missing.push({
      field: "trendSeries",
      reason: lookup
        ? (lookup.candidate.missing.find((m) => m.field === "trendRatio")?.reason ?? "조회 때 12개월 추이를 받지 못했습니다")
        : "12개월 추이 저장분이 없습니다 — [조회](직접 검색)를 하면 받아서 저장합니다",
    });
  }

  // 법무 — 옛 상세 화면과 같은 입력(app/sourcing/[keyword]/page.tsx:140-142: 키워드 + keyword_category cat1·cat2)
  let categoryPath: string[] = [];
  if (tableExists(db, "keyword_category")) {
    const row = db.prepare("SELECT cat1, cat2 FROM keyword_category WHERE keyword = ?").get(keyword) as
      | { cat1: string | null; cat2: string | null }
      | undefined;
    categoryPath = [row?.cat1 ?? "", row?.cat2 ?? ""].filter(Boolean);
  }
  const legal = legalJudgement({ keyword, categoryPath });

  const watchStatus = ctx.watch && WATCH.includes(ctx.watch.status) ? (ctx.watch.status as WatchStatus) : null;
  const head: KeywordHead = {
    keyword,
    top: lineage.top,
    mid: lineage.mid,
    path: lineage.path,
    lineageSource: lineage.source,
    lineageLabel: lineageLabel(lineage.source),
    verdict: verdict.verdict,
    excludedKind: verdict.excludedKind,
    verdictReason: verdict.reason,
    recommendScore: verdict.score,
    coverage: verdict.coverage,
    snapshotDate,
    scoredAt: score?.scored_at ?? null,
    watchStatus,
    // 표 행(Rust #10·검색 행)과 같은 읽기 — readSearchRowContext 가 lib/db.ts readKeywordReasons 로 읽었다(손상이면 거기서 던진다)
    reasons: ctx.reasons,
  };

  const stamps = [score?.scored_at, lookup?.lookedUpAt].filter((s): s is string => Boolean(s)).sort();
  const asOf = stamps.at(-1) ?? snapshotDate ?? now.toISOString();
  return {
    asOf,
    body: {
      keyword,
      collected,
      head,
      candidate,
      trend: { series, estimated: true, history },
      legal,
      missing,
    },
  };
}
