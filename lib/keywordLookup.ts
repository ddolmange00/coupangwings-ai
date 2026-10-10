import type { DatabaseSync } from "node:sqlite";
import type { KeywordReason, KeywordRow } from "../ui/src/lib/api/contract/keywords.ts";
import { keywordReasonsOrThrow } from "./db.ts";
import { gradeForPool, gradeKeyword, type Scored } from "./grade.ts";
import type { KeywordCandidate } from "./keywordResolve.ts";
import { gradeSignalsOf, readKeywordSignals, type KeywordSignal } from "./keywordSignals.ts";
import { judge as legalJudge } from "./legalGate.ts";
import { lineageLabel } from "./lineageLabel.ts";
import { judgeCoverage, poolExclusion } from "./sourcingRun.ts";

/**
 * 직접 검색 결과의 저장소 — `keyword_lookup` 표(스키마 lib/sourcingSchema.ts).
 *
 * 🔴 resolveKeywords mode search(lib/keywordResolve.ts)는 조회만 하고 적재하지 않는다. 그래서 검색으로 본 키워드가
 *    S2 검색 범위 표(Rust #10 scope=search)에도, 키워드 상세(#12)의 12개월 추이에도 남지 않았다.
 *    검색이 성공하면 여기 한 줄을 upsert 한다 — 쓰는 곳은 POST /api/v2/sourcing/search 한 곳, 읽는 곳은 #10·#12.
 * 🔴 수집 스냅샷(keyword_daily)에는 쓰지 않는다 — 추천 풀·채점(keyword_score)을 검색이 흔들면 안 된다.
 */

/** 검색 행을 만들 때 DB 에서 읽어 오는 것 — 저장 행(Rust #10)이 보는 표와 같은 것 */
export interface SearchRowContext {
  /** keyword_category 의 상품성 판정. 분류 전이면 null */
  category: { isProduct: number | null; sourcingFit: number | null; productNote: string | null } | null;
  /** watchlist 의 사용자·게이트 판단. 목록에 없으면 null */
  watch: { status: string; gateNote: string | null } | null;
  /** 등급 모집단 — 최신 채점 스냅샷의 추천 풀(법무·범위 제외 뺀 keyword_score) 점수 */
  poolScores: number[];
  /**
   * 키워드 법무 차단(keywordLegalBlock)에 넘길 시드 경로 — 채점(scoreKeywordSnapshot)과 같은 입력:
   * 최신 keyword_daily 행의 발굴 시드 seed_universe.path. 수집된 적 없으면 null(호출부가 소속 경로로 대신한다).
   */
  seedPath: string | null;
  /** 그 시드의 seed_universe.active(true·false). 시드가 없으면(직접 검색·직접 추가·계보 밖) null — poolExclusion scope 규칙 */
  seedActive: boolean | null;
  /**
   * 사유 카드 — 최신 채점 스냅샷의 keyword_score.reasons(lib/db.ts readKeywordReasons). 채점 행이 없거나 옛 행이면 빈 배열.
   * 검색 행의 판정은 이 자리에서 다시 재지만 사유는 다시 만들지 않는다 — 신호(판매 속도·계절성…)는 수집 끝 채점만 계산한다.
   */
  reasons: KeywordReason[];
  /**
   * 최신 채점 스냅샷에 굳힌 이 키워드의 신호(keyword_signal) — 판정을 채점(scoreKeywordSnapshot)과 **같은 입력**으로 다시 재려고 넘긴다
   * (신호 성분이 근거 비율에 들어가므로 빼면 같은 키워드가 검색과 추천에서 다른 판정을 받는다). 추천 풀 밖이라 안 쟀으면 빈 배열 —
   * gradeKeyword 가 "계산 대상 아님"으로 보고 신호 성분을 근거 비율 분모에서 뺀다(lib/grade.ts KeywordGradeInput.signals).
   */
  signals: KeywordSignal[];
}

const tableExists = (db: DatabaseSync, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const columnExists = (db: DatabaseSync, table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as { name: string }[]).some((c) => c.name === column);

/** 검색 행의 문맥을 읽는다 — SELECT 만(읽기 전용 핸들로도 부를 수 있다). 표·열이 없으면 그 칸만 비운다. 사유 기록이 손상됐으면 던진다. */
export function readSearchRowContext(db: DatabaseSync, keyword: string): SearchRowContext {
  let category: SearchRowContext["category"] = null;
  if (tableExists(db, "keyword_category")) {
    const cols = ["is_product", "sourcing_fit", "product_note"].map((c) =>
      columnExists(db, "keyword_category", c) ? c : `NULL AS ${c}`,
    );
    const row = db
      .prepare(`SELECT ${cols.join(", ")} FROM keyword_category WHERE keyword = ?`)
      .get(keyword) as { is_product: number | null; sourcing_fit: number | null; product_note: string | null } | undefined;
    if (row) category = { isProduct: row.is_product, sourcingFit: row.sourcing_fit, productNote: row.product_note };
  }
  let watch: SearchRowContext["watch"] = null;
  if (tableExists(db, "watchlist")) {
    const row = db.prepare("SELECT status, gate_note FROM watchlist WHERE keyword = ?").get(keyword) as
      | { status: string; gate_note: string | null }
      | undefined;
    if (row) watch = { status: row.status, gateNote: row.gate_note };
  }
  let poolScores: number[] = [];
  if (tableExists(db, "keyword_score")) {
    const scope = columnExists(db, "keyword_score", "scope_blocked") ? " AND scope_blocked = 0" : "";
    poolScores = (
      db
        .prepare(
          `SELECT score FROM keyword_score
            WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_score) AND legal_blocked = 0${scope}`,
        )
        .all() as { score: number }[]
    ).map((row) => row.score);
  }
  let seedPath: string | null = null;
  let seedActive: boolean | null = null;
  if (tableExists(db, "keyword_daily") && tableExists(db, "seed_universe")) {
    const row = db
      .prepare(
        `SELECT su.path AS path, su.active AS active FROM keyword_daily d
           JOIN seed_universe su ON su.seed = d.seed
          WHERE d.keyword = ? ORDER BY d.snapshot_date DESC LIMIT 1`,
      )
      .get(keyword) as { path: string | null; active: number } | undefined;
    seedPath = row?.path ?? null;
    seedActive = row ? row.active === 1 : null;
  }
  let signals: KeywordSignal[] = [];
  if (tableExists(db, "keyword_score")) {
    const latest = (db.prepare("SELECT MAX(snapshot_date) AS d FROM keyword_score").get() as { d: string | null }).d;
    if (latest) signals = readKeywordSignals(db, latest, [keyword]).get(keyword) ?? [];
  }
  return { category, watch, poolScores, seedPath, seedActive, reasons: keywordReasonsOrThrow(db, keyword), signals };
}

/** 분류 없음 — 제외가 아니다. 채점은 이 키워드를 풀에 넣지 않고 unclassified 로 센다(lib/sourcingRun.ts scoreKeywordSnapshot) */
export const UNCLASSIFIED_REASON = "분류 대기 — 상품성 분류(비상품·소싱 적합) 전이라 추천 풀에 아직 들어가지 않았습니다";

/** 직접 검색의 표 행과 상세 설명이 같은 입력·같은 성분을 사용한다. */
export function scoreSearchCandidate(candidate: KeywordCandidate, ctx: SearchRowContext): Scored {
  const e = candidate.evidence;
  return gradeKeyword({
    keyword: candidate.keyword,
    monthlyQc: e.monthlyQc ?? 0,
    adDepth: e.adDepth,
    bid: e.bid3 ?? e.bid1,
    supplyCount: e.supplyCount,
    supplyNote: e.supplyNote,
    monthlyClicks: e.monthlyClicks,
    newsShare: e.newsShare,
    adult: e.adult,
    sourcingFit: true,
    reviewMedian: e.reviewMedian,
    marketMedianPrice: e.marketMedianPrice,
    signals: gradeSignalsOf(ctx.signals),
  });
}

/**
 * 검색 결과 → 공용 키워드 표 한 줄(ui/src/lib/api/contract/keywords.ts KeywordRow 그대로 — row_json 이 이것이다).
 *
 * 🔴 S2 완료 조건 ①: 추천·★·카테고리·검색 네 범위가 같은 열·같은 판정어·같은 등급. 채우는 순서:
 *   ① 채점 표의 법무 제외(candidate.exclusion legal) → score·coverage null
 *   ② 채점 표의 범위 제외(scope) → 채점과 같은 입력으로 잰 score·coverage
 *   ③ 추천 풀 진입 조건 poolExclusion(lib/sourcingRun.ts — 채점과 **같은 함수**): scope(꺼진 시드)·outOfRange·nonProduct·legal·noSupply·hardGate
 *      → score·coverage null(채점 풀 밖이라 저장 행에도 점수가 없다)
 *   ④ 분류 없음 → lane null + "분류 대기"(채점도 풀에 넣지 않는다)
 *   ⑤ 그 밖: 판정 = judgeCoverage("screen"). 근거 비율은 candidate.scored 가 아니라 **수집 끝 채점과 같은 입력**
 *      (scoreKeywordSnapshot 의 gradeKeyword — 12개월 추이 없음, sourcingFit true)으로 다시 잰 값이다.
 *      검색은 추이(가중 5)까지 받아 오므로 candidate.scored 를 그대로 쓰면 같은 키워드가 검색과 추천에서 다른 판정을 받는다.
 *   등급 = 제외가 아니고 점수가 있을 때만. 모집단 = 채점 스냅샷의 추천 풀. 20건 이상 gradeByPercentile, 미만 gradeByReference.
 *   소속 말은 현행 검색 화면(app/sourcing/keywords/KeywordWorkbench.tsx:95-110)과 같다.
 */
export function searchTableRow(candidate: KeywordCandidate, ctx: SearchRowContext): KeywordRow {
  const path = candidate.category?.path?.split(" > ").map((part) => part.trim()).filter(Boolean) ?? [];
  const e = candidate.evidence;
  const base = {
    keyword: candidate.keyword,
    top: path[0] ?? null,
    mid: path[1] ?? null,
    categorySource: lineageLabel(candidate.category?.source),
    monthlyQc: e.monthlyQc,
    bid3: e.bid3,
    supplyCount: e.supplyCount,
    reasons: ctx.reasons,
    watch:
      ctx.watch?.status === "starred"
        ? ("starred" as const)
        : ctx.watch?.status === "excluded"
          ? ("excluded" as const)
          : null,
  };
  const excluded = (
    kind: NonNullable<KeywordRow["excludedKind"]>,
    reason: string,
    scored: { score: number; coverage: number } | null,
  ): KeywordRow => ({
    ...base,
    coverage: scored?.coverage ?? null,
    score: scored?.score ?? null,
    grade: null,
    lane: "제외",
    excludedKind: kind,
    reason,
  });

  if (candidate.exclusion?.kind === "legal") return excluded("legal", candidate.exclusion.reason, null);

  // 채점(scoreKeywordSnapshot)과 같은 입력 — 12개월 추이 없음, sourcingFit true
  const graded = scoreSearchCandidate(candidate, ctx);
  const scored = { score: graded.score, coverage: graded.evidence.coverage };
  if (candidate.exclusion?.kind === "scope") return excluded("scope", candidate.exclusion.reason, scored);

  const pool = poolExclusion(
    {
      keyword: candidate.keyword,
      seedActive: ctx.seedActive,
      monthlyQc: e.monthlyQc,
      clicks: e.monthlyClicks,
      isProduct: ctx.category?.isProduct ?? null,
      sourcingFit: ctx.category?.sourcingFit ?? null,
      productNote: ctx.category?.productNote ?? null,
      seedPath: ctx.seedPath ?? candidate.category?.path ?? null,
      supplyCount: e.supplyObservedCount === 0 ? 0 : e.supplyCount,
      hardGate: graded.blocked,
    },
    legalJudge,
  );
  if (pool) return excluded(pool.kind, pool.reason, null);

  if (ctx.category?.isProduct == null || ctx.category?.sourcingFit == null) {
    return { ...base, coverage: null, score: null, grade: null, lane: null, excludedKind: null, reason: UNCLASSIFIED_REASON };
  }

  const unknown = graded.components.filter((c) => c.value === null).map((c) => c.label);
  const judged = judgeCoverage("screen", scored.coverage, unknown);
  const grade = gradeForPool(scored.score, ctx.poolScores);
  return { ...base, ...scored, grade, lane: judged.verdict, excludedKind: null, reason: judged.reason };
}

/**
 * 검색 결과 한 건을 저장한다(키워드당 마지막 1건). 표는 호출자가 ensureSourcingSchema 로 만들어 둔다.
 * 저장한 표 행(row_json)을 돌려준다.
 */
export function saveKeywordLookup(
  db: DatabaseSync,
  candidate: KeywordCandidate,
  lookedUpBy: string | null,
  now = new Date(),
): KeywordRow {
  const row = searchTableRow(candidate, readSearchRowContext(db, candidate.keyword));
  db.prepare(
    `INSERT INTO keyword_lookup(keyword, looked_up_at, looked_up_by, row_json, candidate_json)
     VALUES(?,?,?,?,?)
     ON CONFLICT(keyword) DO UPDATE SET
       looked_up_at=excluded.looked_up_at, looked_up_by=excluded.looked_up_by,
       row_json=excluded.row_json, candidate_json=excluded.candidate_json`,
  ).run(candidate.keyword, now.toISOString(), lookedUpBy, JSON.stringify(row), JSON.stringify(candidate));
  return row;
}

export interface StoredKeywordLookup {
  lookedUpAt: string;
  lookedUpBy: string | null;
  candidate: KeywordCandidate;
}

/**
 * 저장된 검색 결과 — 읽기 전용 핸들로도 부를 수 있다(SELECT 만).
 * 표가 없으면(검색이 한 번도 저장되지 않은 DB) null. 손상된 JSON 은 삼키지 않고 던진다 — 호출자가 사유로 싣는다.
 */
export function readKeywordLookup(db: DatabaseSync, keyword: string): StoredKeywordLookup | null {
  if (!tableExists(db, "keyword_lookup")) return null;
  const row = db
    .prepare("SELECT looked_up_at, looked_up_by, candidate_json FROM keyword_lookup WHERE keyword = ?")
    .get(keyword) as { looked_up_at: string; looked_up_by: string | null; candidate_json: string } | undefined;
  if (!row) return null;
  return {
    lookedUpAt: row.looked_up_at,
    lookedUpBy: row.looked_up_by,
    candidate: JSON.parse(row.candidate_json) as KeywordCandidate,
  };
}
