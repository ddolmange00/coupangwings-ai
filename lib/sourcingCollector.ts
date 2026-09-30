import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DB_PATH,
  SCREEN_SUMMARY_KEYS,
  computeActiveSeedTree,
  computeCategoryReport,
  computeDbStatus,
  keywordLineageSql,
  type ScreenSummaryKey,
} from "./db.ts";
import { judge } from "./legalGate.ts";
import { classifyKeywords, llmStatus } from "./llm.ts";
import { keywordTool, toInt, type KeywordRow } from "./naver.ts";
import { readSettings, DEFAULT_LLM_CLASSIFY_LIMIT } from "./settings.ts";
import type { CoupangResult } from "./coupang.ts";
import type { CategoryPrediction } from "./coupangOps.ts";
import { loadCoupangCategoryTree } from "./sourcingCategoryTree.ts";
import { KEYWORD_POLICY } from "./sourcingPolicy.ts";
import {
  assignTopicSeed,
  prepareTopicIndex,
  buildCuratedTree,
  categoryScopeBlock,
  indexCategoryPaths,
  mergeCustomSeeds,
  resolveFocusMarkets,
  type CoupangCategoryNode,
  type CuratedMarket,
  type CuratedTreeExclusion,
  type SourcingSeed,
} from "./sourcingSeeds.ts";
import { poolKeywords, scoreKeywordSnapshot } from "./sourcingRun.ts";
import {
  collectKeywordTrends,
  computeKeywordSignals,
  failedSignals,
  SIGNAL_ORDER,
  storeKeywordSignals,
  type KeywordSignal,
  type SignalStoreResult,
} from "./keywordSignals.ts";
import { closeInterruptedRuns, ensureSourcingSchema, RUN_INTERRUPTED_MARK } from "./sourcingSchema.ts";
import { runListingWatch } from "./watch.ts";
import {
  runSourcingPipeline,
  type DownstreamPhase,
  type StageProgress,
} from "./sourcingPipeline.ts";

const THROTTLE_MS = 1_200;
const MAX_ATTEMPTS = 3;
const MAX_FAILURE_NOTES = 20;
const STALE_RUN_HOURS = 12;
const SCHEMA_STATE_KEY = Symbol.for("kaibra.sourcingSchemaReady");
const schemaState = globalThis as unknown as Record<symbol, string | undefined>;

const ymd = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export interface CollectionResult {
  snapshotDate: string;
  seedsTotal: number;
  seedsOk: number;
  seedsFailed: number;
  rowsWritten: number;
  classified: number;
  downstreamFailed: number;
  notes: string[];
}

export interface CollectionProgress {
  /** categoryPredict = 채점 뒤 쿠팡 카테고리 추천으로 실제 카테고리를 묻는 단계 */
  phase: "keywords" | "category" | "bids" | "categoryPredict" | DownstreamPhase;
  /** 지금 처리 중인 시드/키워드 — 작업 현황 시각화용 */
  currentItem?: string;
  seedsTotal: number;
  seedsOk: number;
  seedsFailed: number;
  unitsTotal: number;
  unitsDone: number;
  unitsFailed: number;
  rowsWritten: number;
  classified: number;
  classificationTotal: number;
  startedAt: string;
}

type ProgressListener = (progress: CollectionProgress) => void;

export function ensureSourcingDb(): void {
  if (schemaState[SCHEMA_STATE_KEY] === DB_PATH && fs.existsSync(DB_PATH)) return;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS keyword_daily (
        snapshot_date TEXT NOT NULL,
        keyword TEXT NOT NULL,
        pc_qc INTEGER NOT NULL DEFAULT 0,
        mobile_qc INTEGER NOT NULL DEFAULT 0,
        total_qc INTEGER NOT NULL DEFAULT 0,
        comp_idx TEXT NOT NULL DEFAULT '',
        pl_avg_depth REAL NOT NULL DEFAULT 0,
        mobile_clk REAL NOT NULL DEFAULT 0,
        pc_clk REAL NOT NULL DEFAULT 0,
        mobile_ctr REAL NOT NULL DEFAULT 0,
        pc_ctr REAL NOT NULL DEFAULT 0,
        seed TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (snapshot_date, keyword)
      );
      CREATE INDEX IF NOT EXISTS idx_keyword_daily_date_qc
        ON keyword_daily(snapshot_date, total_qc DESC);
      -- 키워드 선두 색인(idx_keyword_daily_keyword)은 여기서 만들지 않는다 — ensureKeywordDailyKeywordIndex 머리말
      CREATE TABLE IF NOT EXISTS keyword_category (
        keyword TEXT PRIMARY KEY,
        cat1 TEXT NOT NULL DEFAULT '',
        cat2 TEXT,
        cat_path TEXT,
        source TEXT,
        confidence REAL,
        is_product INTEGER,
        sourcing_fit INTEGER,
        topic_seed TEXT,
        product_note TEXT,
        classified_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS seed_universe (
        seed TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        path TEXT NOT NULL DEFAULT '',
        cat1 TEXT,
        cat2 TEXT,
        first_seen TEXT NOT NULL,
        last_tried TEXT,
        last_yield INTEGER,
        tries INTEGER NOT NULL DEFAULT 0,
        productive INTEGER NOT NULL DEFAULT 1,
        active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS collect_run (
        run_id INTEGER PRIMARY KEY AUTOINCREMENT,
        tier TEXT NOT NULL,
        snapshot_date TEXT NOT NULL,
        seeds_total INTEGER NOT NULL DEFAULT 0,
        seeds_ok INTEGER NOT NULL DEFAULT 0,
        seeds_failed INTEGER NOT NULL DEFAULT 0,
        rows_written INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error_text TEXT
      );
      CREATE TABLE IF NOT EXISTS collect_error (
        run_id INTEGER NOT NULL,
        target TEXT NOT NULL,
        reason TEXT NOT NULL,
        at TEXT NOT NULL
      );
    `);
    ensureKeywordScoreTables(db);
    ensureCategoryPredictTable(db);
    const addColumn = (table: string, name: string, declaration: string) =>
      addColumnIfMissing(db, table, name, declaration);
    addColumn("keyword_category", "product_note", "TEXT");
    addColumn("keyword_category", "sourcing_fit", "INTEGER");
    addColumn("keyword_category", "topic_seed", "TEXT");
    addColumn("keyword_category", "classified_at", "TEXT NOT NULL DEFAULT ''");
    // 비상품 1차 선별(검색 지문) — LLM 앞에 서는 싼 필터. 값 뜻은 screenKeywords 참조.
    addColumn("keyword_category", "news_share", "REAL");
    addColumn("keyword_category", "adult", "INTEGER");
    addColumn("keyword_category", "screened_at", "TEXT");
    // 순위별 예상 입찰가 — 등급 산식의 경쟁·수익성 축. 스냅샷 단위 값이라 여기에 둔다.
    addColumn("keyword_daily", "bid1", "INTEGER");
    addColumn("keyword_daily", "bid3", "INTEGER");
    addColumn("keyword_daily", "bid_at", "TEXT");
    addColumn("seed_universe", "cat1", "TEXT");
    addColumn("seed_universe", "cat2", "TEXT");
    addColumn("seed_universe", "active", "INTEGER NOT NULL DEFAULT 1");
    addColumn("collect_run", "error_text", "TEXT");
    ensureSourcingSchema(db);
    // 중단 표지(RUN_INTERRUPTED_MARK)를 맨 앞에 — 읽는 쪽(ranToday·상태)은 글자 부분 일치가 아니라 이 접두만 본다
    db.prepare(
      `UPDATE collect_run
       SET finished_at=?,
           error_text=? || CASE WHEN error_text IS NULL OR error_text='' THEN '' ELSE error_text || ' | ' END
                        || '앱 종료 등으로 중단된 수집을 정리했습니다'
       WHERE finished_at IS NULL
         AND datetime(started_at) < datetime('now', ?)`,
    ).run(new Date().toISOString(), RUN_INTERRUPTED_MARK, `-${STALE_RUN_HOURS} hours`);
  } finally {
    db.close();
  }
  schemaState[SCHEMA_STATE_KEY] = DB_PATH;
}

/**
 * 🔴 키워드 선두 색인 keyword_daily(keyword, snapshot_date) — **수집 시작(runSourcingCollection — keyword_daily 의 유일한 쓰기 주체)에서만** 만든다.
 *
 * 왜 필요한가: PK(snapshot_date, keyword)만으로는 "WHERE keyword = ?"(persistSignals 의 수요 변화 · lib/keywordLookup.ts 검색 행의 시드 경로)가
 *   PK 색인 전체 스캔이다(EXPLAIN: SCAN keyword_daily USING INDEX sqlite_autoindex_keyword_daily_1, 실측 2026-09-26 키워드 1건 83ms ×
 *   신호 단계 대상 7,396건 ≈ 10분 — collect_run tier='signals' 평균 795초와 맞는다). 색인 뒤에는 SEARCH … USING INDEX
 *   idx_keyword_daily_keyword(keyword=?) 이고 1,000건 59ms(실 DB 사본에서 측정).
 * 왜 ensureSourcingDb 가 아닌가: 1회 생성 비용(344만 행 사본 실측) 약 12초 · 디스크 +128MB 동안 쓰기 잠금을 쥔다. ensureSourcingDb 는
 *   화면 라우트의 첫 호출에서도 돌므로 거기서 만들면 그 12초 동안 다른 쓰기가 SQLITE_BUSY 로 실패하거나, 반대로 다른 쓰기가 잠금을 쥐고 있으면
 *   busy_timeout(5초) 뒤 화면 요청이 500 으로 죽는다. 수집은 원래 긴 쓰기 작업이라 12초가 묻힌다.
 * 실패(잠금 등)는 수집을 죽이지 않고 사유를 돌려준다(호출부가 notes 에 싣고, CREATE … IF NOT EXISTS 라 다음 수집이 다시 시도한다).
 * 색인이 없는 동안에도 결과는 같다 — 느릴 뿐이다.
 */
export function ensureKeywordDailyKeywordIndex(db: DatabaseSync): string | null {
  try {
    db.exec("CREATE INDEX IF NOT EXISTS idx_keyword_daily_keyword ON keyword_daily(keyword, snapshot_date)");
    return null;
  } catch (error) {
    return `키워드 선두 색인(idx_keyword_daily_keyword) 생성 실패 — 다음 수집에서 다시 만듭니다(그동안 키워드 단독 조회가 느립니다): ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
}

/** 이미 있는 표에 컬럼을 늘린다 — CREATE TABLE IF NOT EXISTS 는 옛 표에 새 컬럼을 넣어 주지 않는다. */
function addColumnIfMissing(db: DatabaseSync, table: string, name: string, declaration: string): void {
  const columns = new Set(
    (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as unknown as { name: string }[]).map(
      (column) => column.name,
    ),
  );
  if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
}

/**
 * **키워드 → 쿠팡 실제 카테고리 예측 캐시** — 키워드당 한 번만 묻고 재사용한다(키워드 표 소유자가 만든다).
 *
 * status = ok(경로 확정 — 상위·중위까지 있는 2단계 이상 경로만) · failed(사유와 함께 남긴다).
 * category_path 는 쿠팡 전체 카테고리 트리로 푼 " > " 경로(depth1 부터), top/mid_category 는 그 depth1·2 —
 * 소속 판정(lib/db.ts keywordLineageSql)이 경로를 다시 쪼개지 않고 이 두 열을 읽는다.
 * retry_after = 실패를 다시 물을 수 있는 시각. NULL 이면 다음 수집 때 다시 묻는다(일시 오류),
 * 값이 있으면 그 시각까지 묻지 않는다(트리에 없음·추천 못 함 같은 확정 실패).
 */
export function ensureCategoryPredictTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS keyword_category_predict (
      keyword TEXT PRIMARY KEY,
      category_id TEXT,
      category_path TEXT,
      top_category TEXT,
      mid_category TEXT,
      predicted_at TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      retry_after TEXT
    );
  `);
  addColumnIfMissing(db, "keyword_category_predict", "top_category", "TEXT");
  addColumnIfMissing(db, "keyword_category_predict", "mid_category", "TEXT");
  addColumnIfMissing(db, "keyword_category_predict", "retry_after", "TEXT");
}

/**
 * **키워드 점수 저장 표** — 수집이 끝날 때 한 번 채점해 굳혀 두고, 화면은 읽기만 한다.
 *
 * 🔴 대표님 지시(2026-09-22): "수집이 끝날 때 바로 한 번에 점수, 근거 비율까지 계산해서 저장.
 *    화면에서는 읽기만 하면 되도록." 전에는 추천 화면이 열릴 때마다 전 키워드를 다시 채점하고
 *    데이터랩까지 실시간으로 불렀다(추천 API 실측 2.9~3.4초).
 *
 * 판정이 레인별로 갈리므로(auto 0.75 · screen 0.60) 두 레인의 판정·사유를 **키워드 한 줄에 함께** 굳힌다 —
 * 읽는 쪽이 기준값을 다시 들고 있을 이유가 없다.
 * 법무에 걸려 뺀 키워드도 `legal_blocked=1` 로 남긴다 — 뺀 수를 화면이 셀 수 있어야 한다.
 *
 * 상위·중위(top/mid_category)는 세 화면과 **같은 소속 식**(lib/db.ts keywordLineageSql)으로 적는다 — 채점 때 쿠팡 판정이 있으면
 * 그것(category_source='coupang-predict'), 없으면 키워드 자신이 큐레이션 시드인 계보('seed'), 둘 다 없으면 NULL(분류 대기).
 * 발굴 시드 계보는 물려주지 않는다(풀 판정 입력으로만 쓴다). 채점 뒤에 확정된 쿠팡 예측은 applyPredictedCategories 가 입힌다.
 * 예측 경로가 켜진 큐레이션 밖이거나 제외 하위면 `scope_blocked=1` + 사유 — 법무 차단과 같은 방식으로 추천에서 빠진다.
 */
function ensureKeywordScoreTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS keyword_score (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      coverage REAL NOT NULL DEFAULT 0,
      verdict_auto TEXT,
      verdict_screen TEXT,
      reason_auto TEXT,
      reason_screen TEXT,
      top_category TEXT,
      mid_category TEXT,
      category_source TEXT,
      monthly_qc INTEGER NOT NULL DEFAULT 0,
      supply_count INTEGER,
      legal_blocked INTEGER NOT NULL DEFAULT 0,
      blocked_reason TEXT,
      scope_blocked INTEGER NOT NULL DEFAULT 0,
      scope_reason TEXT,
      components TEXT NOT NULL DEFAULT '[]',
      scored_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (snapshot_date, keyword)
    );
    CREATE INDEX IF NOT EXISTS idx_keyword_score_rank
      ON keyword_score(snapshot_date, legal_blocked, score DESC);
    CREATE INDEX IF NOT EXISTS idx_keyword_score_mid
      ON keyword_score(snapshot_date, legal_blocked, mid_category, score DESC);
    CREATE INDEX IF NOT EXISTS idx_keyword_score_qc
      ON keyword_score(snapshot_date, legal_blocked, monthly_qc);
    CREATE TABLE IF NOT EXISTS keyword_score_run (
      snapshot_date TEXT PRIMARY KEY,
      scored_at TEXT NOT NULL,
      stored INTEGER NOT NULL DEFAULT 0,
      legal_excluded INTEGER NOT NULL DEFAULT 0,
      unclassified INTEGER NOT NULL DEFAULT 0,
      elapsed_ms INTEGER NOT NULL DEFAULT 0
    );
  `);
  addColumnIfMissing(db, "keyword_score", "category_source", "TEXT");
  addColumnIfMissing(db, "keyword_score", "scope_blocked", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "keyword_score", "scope_reason", "TEXT");
  // 사유 카드(2026-09-26) — JSON 배열 KeywordReason(ui/src/lib/api/contract/keywords.ts). 순서 good(점수 높은 순 최대 3) → caution(최대 2) → unknown(전부).
  // 규칙은 lib/keywordSignals.ts buildReasons 한 곳, 저장은 storeKeywordScores. 옛 행은 NULL(읽는 쪽이 빈 배열 — "사유 기록 없음").
  addColumnIfMissing(db, "keyword_score", "reasons", "TEXT");
}

export interface KeywordScoreWriteResult {
  snapshotDate: string;
  /** 채점해 저장한 키워드 수(법무 차단 제외) */
  stored: number;
  /** 법무로 빼고 사유와 함께 남긴 수 */
  legalExcluded: number;
  /** 상품성 분류를 아직 못 받아 풀에 못 들어온 수 */
  unclassified: number;
  elapsedMs: number;
  /**
   * 채점 직전 신호 단계(lib/keywordSignals.ts) — 성공이면 키워드 수와 신호별로 재료가 있어 점수를 낸 수,
   * 실패면 사유(채점은 계속했다 — 풀 키워드의 신호는 전부 "신호 계산 실패 — 사유" 미확인)
   */
  signals: { ok: true; stored: SignalStoreResult } | { ok: false; reason: string };
}

/** 수집 요약 notes 의 신호 꼬리 — 성공이면 신호별 재료 있는 수, 실패면 사유 */
function signalNote(signals: KeywordScoreWriteResult["signals"]): string {
  if (!signals.ok) return ` · 신호 계산 실패 — ${signals.reason}(풀 키워드 신호는 미확인으로 채점했습니다)`;
  const { stored } = signals;
  return ` · 신호 ${stored.keywords.toLocaleString("ko-KR")}건(재료 있음 ${SIGNAL_ORDER.map((s) => `${s} ${stored.known[s]}`).join(" · ")})`;
}

/**
 * 스냅샷 하나를 채점해 저장한다 — 판정 규칙은 `lib/sourcingRun.ts` scoreKeywordSnapshot 한 곳뿐이고,
 * 이 함수는 그 결과를 **표에 옮겨 적기만** 한다(표를 소유한 쪽이 쓴다).
 *
 * 같은 스냅샷을 다시 채점하면 그 스냅샷 행을 통째로 갈아 끼운다 — 사라진 키워드가 남지 않게.
 */
export function storeKeywordScores(db: DatabaseSync, snapshotDate: string): KeywordScoreWriteResult {
  ensureKeywordScoreTables(db);
  const started = Date.now();
  // 🔴 신호를 먼저 굳힌다 — 채점(scoreKeywordSnapshot)은 keyword_signal 저장분만 읽는다(판단 규칙 한 곳 · 화면과 같은 값).
  //    대상은 채점과 같은 SQL·같은 풀 판정의 추천 풀(poolKeywords)뿐이다.
  const pool = poolKeywords(db, snapshotDate);
  let signals: KeywordScoreWriteResult["signals"];
  let signalsOverride: Map<string, KeywordSignal[]> | undefined;
  try {
    signals = { ok: true, stored: storeKeywordSignals(db, snapshotDate, computeKeywordSignals(db, snapshotDate, pool)) };
  } catch (error) {
    // 🔴 신호 실패가 그날 채점 전체를 막지 않게 따로 잡는다. 풀 키워드는 계산 대상이었으므로 "신호 행 없음"(계산 대상 아님 —
    //    gradeKeyword 가 신호 성분을 분모에서 뺀다)으로 두지 않고 실패 신호(failedSignals — 미확인 + 사유)로 채점한다.
    //    그 실패 신호를 저장해 두면 검색 행(lib/keywordLookup.ts)도 같은 판정을 받는다. 저장까지 실패하면 사유에 잇는다.
    let reason = error instanceof Error ? error.message : String(error);
    signalsOverride = new Map(pool.map((keyword) => [keyword, failedSignals(reason)]));
    try {
      storeKeywordSignals(db, snapshotDate, signalsOverride);
    } catch (storeError) {
      reason += ` · 실패 신호 저장도 실패: ${storeError instanceof Error ? storeError.message : String(storeError)}`;
    }
    signals = { ok: false, reason };
  }
  const snapshot = scoreKeywordSnapshot(db, snapshotDate, signalsOverride);
  const scoredAt = new Date().toISOString();
  // 🔴 소속은 채점(scoreKeywordSnapshot)의 row.top/mid(발굴 시드 계보 — 풀 판정 재료)를 옮겨 적지 않는다. 연관어가 시드 계보를
  //    물려받으면 오염된다(lib/db.ts keywordLineageSql 머리말 실측). 추천·키워드 검색·카테고리 화면이 같은 식을 읽게 여기서도 그 식을 쓴다.
  const lineage = keywordLineageSql(db, "d");
  const readLineage = db.prepare(
    `SELECT ${lineage.top} AS top, ${lineage.mid} AS mid, ${lineage.source} AS source
       FROM keyword_daily d ${lineage.joins}
      WHERE d.snapshot_date = ? AND d.keyword = ?`,
  );
  const insert = db.prepare(`
    INSERT INTO keyword_score(
      snapshot_date, keyword, score, coverage, verdict_auto, verdict_screen, reason_auto, reason_screen,
      top_category, mid_category, category_source, monthly_qc, supply_count, legal_blocked, blocked_reason,
      components, reasons, scored_at
    ) VALUES(@snapshotDate, @keyword, @score, @coverage, @verdictAuto, @verdictScreen, @reasonAuto, @reasonScreen,
             @top, @mid, @categorySource, @monthlyQc, @supplyCount, @legalBlocked, @blockedReason, @components, @reasons, @scoredAt)
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM keyword_score WHERE snapshot_date = ?").run(snapshotDate);
    for (const row of snapshot.rows) {
      const own = readLineage.get(snapshotDate, row.keyword) as
        | { top: string | null; mid: string | null; source: string | null }
        | undefined;
      insert.run({
        snapshotDate,
        keyword: row.keyword,
        score: row.score,
        coverage: row.coverage,
        verdictAuto: row.verdictAuto,
        verdictScreen: row.verdictScreen,
        reasonAuto: row.reasonAuto,
        reasonScreen: row.reasonScreen,
        // 키워드가 이 스냅샷에 없으면(채점 재료와 어긋남) 소속을 지어내지 않는다 — 분류 대기(NULL).
        top: own?.top ?? null,
        mid: own?.mid ?? null,
        categorySource: own?.source ?? null,
        monthlyQc: row.monthlyQc,
        supplyCount: row.supplyCount,
        legalBlocked: 0,
        blockedReason: null,
        components: JSON.stringify(row.components),
        reasons: JSON.stringify(row.reasons),
        scoredAt,
      });
    }
    for (const row of snapshot.legal) {
      insert.run({
        snapshotDate,
        keyword: row.keyword,
        score: 0,
        coverage: 0,
        verdictAuto: null,
        verdictScreen: null,
        reasonAuto: null,
        reasonScreen: null,
        top: null,
        mid: null,
        categorySource: null,
        monthlyQc: 0,
        supplyCount: null,
        legalBlocked: 1,
        blockedReason: row.reason,
        components: "[]",
        // 법무 제외는 풀 밖이라 신호를 재지 않는다 — 사유 카드 없음(빈 배열)
        reasons: "[]",
        scoredAt,
      });
    }
    db.prepare(
      `INSERT INTO keyword_score_run(snapshot_date, scored_at, stored, legal_excluded, unclassified, elapsed_ms)
       VALUES(?,?,?,?,?,?)
       ON CONFLICT(snapshot_date) DO UPDATE SET
         scored_at=excluded.scored_at, stored=excluded.stored, legal_excluded=excluded.legal_excluded,
         unclassified=excluded.unclassified, elapsed_ms=excluded.elapsed_ms`,
    ).run(
      snapshotDate,
      scoredAt,
      snapshot.rows.length,
      snapshot.legal.length,
      snapshot.unclassified,
      Date.now() - started,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return {
    snapshotDate,
    stored: snapshot.rows.length,
    legalExcluded: snapshot.legal.length,
    unclassified: snapshot.unclassified,
    elapsedMs: Date.now() - started,
    signals,
  };
}

/** 한 수집에서 쿠팡 카테고리 추천을 물을 키워드 상한 [가정 300] — 점수 높은 것부터, 예측 캐시가 없거나 다시 물을 때가 된 것만. */
export const CATEGORY_PREDICT_LIMIT = 300;
/** 쿠팡 카테고리 추천 호출 사이 간격 [가정 1초 — 쿠팡 공식 호출 한도 수치는 미확인]. 300건 ≈ 5분. */
export const CATEGORY_PREDICT_THROTTLE_MS = 1_000;
/**
 * 확정 실패(트리에 없는 id · 1단계뿐인 경로 · 쿠팡이 추천 못 함 · 그 밖의 4xx)를 다시 묻기까지 기다리는 날 수 [가정 30일].
 * 같은 키워드에 같은 답이 돌아올 실패라 매 수집마다 물으면 상한(300)만 깎인다. 일시 오류(네트워크·429·5xx)는 다음 수집 때 다시 묻는다.
 */
export const CATEGORY_PREDICT_RETRY_DAYS = 30;

/** 실패가 일시적인가 — 네트워크(상태 없음)·429·5xx·인증/키 문제(키워드 탓이 아니다)는 다음 수집 때 다시 묻는다. */
function transientPredictFailure(status: number | null): boolean {
  return status == null || status === 401 || status === 403 || status === 429 || status >= 500;
}

export interface CategoryPredictDeps {
  /** 쿠팡 카테고리 추천(lib/coupangOps.ts predictCategory) — 테스트는 가짜를 넣는다 */
  predict: (productName: string) => Promise<CoupangResult<CategoryPrediction>>;
  /** 쿠팡 전체 카테고리 트리 — 예측 id 를 전체 경로로 푼다 */
  tree: CoupangCategoryNode;
  /** 호출 사이 대기 — 기본은 실제 대기 */
  wait?: (milliseconds: number) => Promise<void>;
  limit?: number;
  throttleMs?: number;
  now?: () => Date;
}

/** keyword_category_predict 한 줄 — ok = 상위·중위까지 있는 경로 확정 · failed = 사유(reason)와 함께 */
export interface CategoryPredictRow {
  keyword: string;
  status: "ok" | "failed";
  categoryId: string | null;
  /** 쿠팡 전체 트리로 푼 " > " 경로(depth1 부터). 트리에 없는 id 면 null */
  categoryPath: string | null;
  top: string | null;
  mid: string | null;
  predictedAt: string;
  reason: string | null;
  /** 확정 실패를 다시 물을 수 있는 시각. null 이면 다음에 다시 묻는다(일시 오류) */
  retryAfter: string | null;
}

const UPSERT_CATEGORY_PREDICT_SQL = `
    INSERT INTO keyword_category_predict(
      keyword, category_id, category_path, top_category, mid_category, predicted_at, status, reason, retry_after
    )
    VALUES(@keyword, @categoryId, @categoryPath, @top, @mid, @at, @status, @reason, @retryAfter)
    ON CONFLICT(keyword) DO UPDATE SET
      category_id=excluded.category_id, category_path=excluded.category_path,
      top_category=excluded.top_category, mid_category=excluded.mid_category,
      predicted_at=excluded.predicted_at, status=excluded.status, reason=excluded.reason,
      retry_after=excluded.retry_after
  `;

/**
 * 쿠팡 답 하나를 판정해 예측 캐시에 적는다 — 수집(predictKeywordCategories)과 직접 검색(predictKeywordCategory)이 같은 규칙을 쓴다.
 * 트리에 없는 id · 1단계뿐인 경로 · 일시 오류가 아닌 실패는 확정 실패(CATEGORY_PREDICT_RETRY_DAYS 뒤 재질문), 일시 오류는 retry_after NULL.
 */
function recordCategoryPrediction(
  upsert: ReturnType<DatabaseSync["prepare"]>,
  keyword: string,
  result: CoupangResult<CategoryPrediction>,
  paths: ReadonlyMap<string, string[]>,
  answeredAt: Date,
): CategoryPredictRow {
  const predictedAt = answeredAt.toISOString();
  const definiteRetry = new Date(answeredAt.getTime() + CATEGORY_PREDICT_RETRY_DAYS * 86_400_000).toISOString();
  const failed = (categoryId: string | null, categoryPath: string | null, reason: string, retryAfter: string | null): CategoryPredictRow => ({
    keyword,
    status: "failed",
    categoryId,
    categoryPath,
    top: null,
    mid: null,
    predictedAt,
    reason,
    retryAfter,
  });
  let row: CategoryPredictRow;
  if (result.ok) {
    const path = paths.get(result.data.id);
    if (!path) {
      row = failed(result.data.id, null, `예측 카테고리 ${result.data.id}(${result.data.name})가 쿠팡 카테고리 트리에 없어 경로를 만들 수 없음`, definiteRetry);
    } else if (path.length < 2) {
      row = failed(result.data.id, path.join(" > "), `예측 카테고리가 1단계(${path.join(" > ")})뿐이라 상위·중위를 정할 수 없음`, definiteRetry);
    } else {
      row = {
        keyword,
        status: "ok",
        categoryId: result.data.id,
        categoryPath: path.join(" > "),
        top: path[0],
        mid: path[1],
        predictedAt,
        reason: null,
        retryAfter: null,
      };
    }
  } else {
    const reason = (result.status == null ? result.reason : `HTTP ${result.status} — ${result.reason}`).slice(0, 300);
    row = failed(null, null, reason, transientPredictFailure(result.status) ? null : definiteRetry);
  }
  upsert.run({
    keyword,
    categoryId: row.categoryId,
    categoryPath: row.categoryPath,
    top: row.top,
    mid: row.mid,
    at: row.predictedAt,
    status: row.status,
    reason: row.reason,
    retryAfter: row.retryAfter,
  });
  return row;
}

export interface KeywordCategoryDeps {
  /** 쿠팡 카테고리 추천(lib/coupangOps.ts predictCategory) — 테스트는 가짜를 넣는다 */
  predict: (productName: string) => Promise<CoupangResult<CategoryPrediction>>;
  /** 쿠팡 전체 카테고리 트리(lib/sourcingCategoryTree.ts) — 예측이 id 를 돌려줬을 때만 부른다(트리가 크다) */
  loadTree: () => Promise<CoupangCategoryNode>;
  now?: () => Date;
}

/**
 * **키워드 한 개의 쿠팡 카테고리** — 직접 검색(POST /api/v2/sourcing/search)이 부른다. 수집과 같은 캐시·같은 규칙:
 * 확정(ok)이면 다시 묻지 않고, 확정 실패는 retry_after 전까지 저장분(사유 포함)을 돌려준다.
 * 캐시가 없거나 일시 오류였거나 재질문 시각이 지났으면 지금 묻고 적는다. 트리를 못 읽으면 던진다(호출자가 사유로 싣는다).
 * cached = 이번에 묻지 않고 저장분을 썼다.
 */
export async function predictKeywordCategory(
  db: DatabaseSync,
  keyword: string,
  deps: KeywordCategoryDeps,
): Promise<{ row: CategoryPredictRow; cached: boolean }> {
  ensureCategoryPredictTable(db);
  const now = deps.now ?? (() => new Date());
  const stored = db
    .prepare(
      `SELECT keyword, status, category_id, category_path, top_category, mid_category, predicted_at, reason, retry_after
         FROM keyword_category_predict WHERE keyword = ?`,
    )
    .get(keyword) as
    | {
        keyword: string;
        status: string;
        category_id: string | null;
        category_path: string | null;
        top_category: string | null;
        mid_category: string | null;
        predicted_at: string;
        reason: string | null;
        retry_after: string | null;
      }
    | undefined;
  if (stored && (stored.status === "ok" || (stored.retry_after !== null && stored.retry_after > now().toISOString()))) {
    return {
      cached: true,
      row: {
        keyword: stored.keyword,
        status: stored.status === "ok" ? "ok" : "failed",
        categoryId: stored.category_id,
        categoryPath: stored.category_path,
        top: stored.top_category,
        mid: stored.mid_category,
        predictedAt: stored.predicted_at,
        reason: stored.reason,
        retryAfter: stored.retry_after,
      },
    };
  }
  const result = await deps.predict(keyword);
  const paths = result.ok ? indexCategoryPaths(await deps.loadTree()) : new Map<string, string[]>();
  return { cached: false, row: recordCategoryPrediction(db.prepare(UPSERT_CATEGORY_PREDICT_SQL), keyword, result, paths, now()) };
}

export interface CategoryPredictResult {
  /** 이번에 물은 대상 수(캐시 없음·다시 물을 때가 된 실패분, 점수순 상한까지) */
  targets: number;
  predicted: number;
  failed: number;
  /** 인증·키 오류로 멈췄으면 그 사유 — 그 뒤 키워드는 묻지 않았다(다음 수집이 이어 묻는다) */
  stopped: string | null;
  note: string;
}

/**
 * **키워드의 실제 쿠팡 카테고리를 묻는다** — 채점 저장 다음에 돈다.
 *
 * 🔴 대표님 2026-09-23: "계보 어긋나 보이는 것들도 좀 제대로 분류할 수 있게 바꿔봐. 최종적으로 그 키워드
 *    상세정보 들어가면 관련 카테고리가 있을 거 아니야." 상위·중위는 발굴 시드 계보라 어긋난다(층간소음매트 →
 *    자동차용품 › 매트/시트/쿠션). keyword_category 의 경로도 38만 건 중 38만 건이 그 시드 계보 복사본이라 쓸 수 없다.
 *
 * 대상 = 이 스냅샷의 **카테고리 화면 범위**(월 검색 하한·광고 클릭·비상품 아님 — lib/db.ts SCOPE_SQL·productFilter 와 같은 조건)
 *    또는 채점된 키워드 중 법무 차단이 아닌 것, 예측 캐시가 없거나 다시 물을 때가 된 실패분만 상한까지.
 *    순서(2026-09-24 — 발굴 시드 계보 상속을 끊어 소속이 쿠팡 판정에 달렸다, lib/db.ts keywordLineageSql):
 *    ① 켜진 시장(발굴 시드 active·큐레이션 계보 있음)에서 온 키워드 ② 분류 대기(키워드 자신이 큐레이션 시드가 아님)
 *    ③ 채점된 키워드 ④ 점수 ⑤ 월 검색량 순.
 * 키워드당 한 번 확정되면 다시 묻지 않는다. 실패는 사유와 함께 남긴다 — 일시 오류는 다음 수집 때,
 * 확정 실패는 CATEGORY_PREDICT_RETRY_DAYS 뒤에 다시 묻는다(retry_after).
 * 상위·중위를 정할 수 없는 1단계 경로는 확정으로 보지 않는다 — 계보로 쓰면 추천 화면(상위만)과 다른 화면(시드 계보)이 갈린다.
 * 인증 오류(401·403)·키 없음은 남은 키워드도 같은 이유로 실패하므로 즉시 멈춘다. 그 밖의 실패는 행마다 적고 계속한다.
 */
export async function predictKeywordCategories(
  db: DatabaseSync,
  snapshotDate: string,
  deps: CategoryPredictDeps,
  onProgress?: (done: number, total: number, failed: number, keyword: string) => void,
): Promise<CategoryPredictResult> {
  ensureCategoryPredictTable(db);
  const now = deps.now ?? (() => new Date());
  const wait = deps.wait ?? delay;
  const throttleMs = deps.throttleMs ?? CATEGORY_PREDICT_THROTTLE_MS;
  const rows = db
    .prepare(
      `SELECT k.keyword FROM keyword_daily k
         LEFT JOIN keyword_score s ON s.snapshot_date = k.snapshot_date AND s.keyword = k.keyword
         LEFT JOIN keyword_category c ON c.keyword = k.keyword
         LEFT JOIN seed_universe su ON su.seed = k.seed
         LEFT JOIN seed_universe own ON own.seed = k.keyword AND own.cat1 IS NOT NULL
         LEFT JOIN keyword_category_predict p ON p.keyword = k.keyword
        WHERE k.snapshot_date = @snap AND COALESCE(s.legal_blocked, 0) = 0
          AND (s.keyword IS NOT NULL
               OR (k.total_qc >= @minQc AND (k.pc_clk > 0 OR k.mobile_clk > 0)
                   AND COALESCE(c.is_product, 1) = 1 AND COALESCE(c.sourcing_fit, 1) = 1))
          AND (p.keyword IS NULL OR (p.status <> 'ok' AND (p.retry_after IS NULL OR p.retry_after <= @now)))
        ORDER BY (su.active = 1 AND su.cat1 IS NOT NULL) DESC, (own.seed IS NULL) DESC, (s.keyword IS NOT NULL) DESC,
                 s.score DESC, k.total_qc DESC, k.keyword ASC
        LIMIT @limit`,
    )
    .all({
      snap: snapshotDate,
      minQc: KEYWORD_POLICY.intakeMinMonthlyQc,
      now: now().toISOString(),
      limit: deps.limit ?? CATEGORY_PREDICT_LIMIT,
    }) as { keyword: string }[];
  if (rows.length === 0) {
    return { targets: 0, predicted: 0, failed: 0, stopped: null, note: "카테고리 예측 — 새로 물을 키워드 없음(확정 캐시·재시도 대기)" };
  }

  const paths = indexCategoryPaths(deps.tree);
  const upsert = db.prepare(UPSERT_CATEGORY_PREDICT_SQL);
  let predicted = 0;
  let failed = 0;
  let stopped: string | null = null;
  let firstFailure: string | null = null;
  onProgress?.(0, rows.length, 0, "");
  for (const [index, { keyword }] of rows.entries()) {
    if (index > 0) await wait(throttleMs);
    const result = await deps.predict(keyword);
    const row = recordCategoryPrediction(upsert, keyword, result, paths, now());
    if (row.status === "ok") {
      predicted += 1;
    } else {
      failed += 1;
      firstFailure ??= row.reason;
    }
    if (!result.ok && (result.status === 401 || result.status === 403 || result.reason.includes("키가 .env 에 없습니다"))) {
      stopped = row.reason;
    }
    onProgress?.(index + 1, rows.length, failed, keyword);
    if (stopped) break;
  }

  return {
    targets: rows.length,
    predicted,
    failed,
    stopped,
    note:
      `카테고리 예측 — 대상 ${rows.length.toLocaleString("ko-KR")}건 · 확정 ${predicted.toLocaleString("ko-KR")}건` +
      (failed ? ` · 실패 ${failed.toLocaleString("ko-KR")}건` : "") +
      (stopped
        ? ` · 중단(인증·키 오류, 남은 ${(rows.length - predicted - failed).toLocaleString("ko-KR")}건은 다음 수집): ${stopped}`
        : firstFailure
          ? ` · 첫 실패: ${firstFailure}`
          : ""),
  };
}

export interface CategoryApplyResult {
  /** 쿠팡 예측 경로로 상위·중위를 갈아 끼운 수 */
  predicted: number;
  /** 예측이 없어 키워드 자신이 큐레이션 시드인 계보를 그대로 둔 수(법무 차단 제외) */
  seed: number;
  /** 예측도 자기 시드 계보도 없어 소속이 비어 있는 수 = 분류 대기(법무 차단 제외) — 추천에는 소속 없이 나온다 */
  pending: number;
  /** 예측 경로가 큐레이션 밖·제외 하위라 추천에서 뺀 수 */
  scopeExcluded: number;
}

/**
 * **계보를 실제 카테고리로 갈아 끼운다** — 예측 직후 한 번. 점수·판정은 건드리지 않는다.
 *
 * 예측이 확정된 키워드는 top/mid_category 를 예측 경로의 depth1·2 로 바꾸고 category_source='coupang-predict'.
 * 그 경로를 트리와 같은 잣대(lib/sourcingSeeds.ts categoryScopeBlock)로 다시 재서 켜진 큐레이션 밖이거나
 * 팔지 않기로 뺀 하위면 scope_blocked=1 + 사유 — recommendKeywords 가 법무 차단과 같은 방식으로 뺀다.
 * 예측이 없으면 채점 때 적은 소속(키워드 자신이 큐레이션 시드인 계보 'seed' 또는 분류 대기 NULL)을 그대로 둔다.
 *
 * @param scope 이번 수집의 켜진 시장과 그 트리의 제외 목록(buildCuratedTree(같은 markets).excluded)
 */
export function applyPredictedCategories(
  db: DatabaseSync,
  snapshotDate: string,
  scope: { markets: CuratedMarket[]; excluded: CuratedTreeExclusion[] },
): CategoryApplyResult {
  ensureKeywordScoreTables(db);
  ensureCategoryPredictTable(db);
  const rows = db
    .prepare(
      `SELECT s.keyword AS keyword, p.category_path AS category_path, p.top_category AS top, p.mid_category AS mid,
              su.source AS seed_source
         FROM keyword_score s
         JOIN keyword_category_predict p ON p.keyword = s.keyword AND p.status = 'ok'
         LEFT JOIN keyword_daily d ON d.snapshot_date = s.snapshot_date AND d.keyword = s.keyword
         LEFT JOIN seed_universe su ON su.seed = d.seed
        WHERE s.snapshot_date = ? AND s.legal_blocked = 0`,
    )
    .all(snapshotDate) as { keyword: string; category_path: string; top: string; mid: string; seed_source: string | null }[];
  const update = db.prepare(
    `UPDATE keyword_score
        SET top_category = ?, mid_category = ?, category_source = 'coupang-predict', scope_blocked = ?, scope_reason = ?
      WHERE snapshot_date = ? AND keyword = ?`,
  );
  let scopeExcluded = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    // 범위는 켜진 시장에 따라 달라진다 — 이전 판정을 지우고 새로 잰다.
    db.prepare("UPDATE keyword_score SET scope_blocked = 0, scope_reason = NULL WHERE snapshot_date = ?").run(snapshotDate);
    // status=ok 는 상위·중위가 있는 2단계 이상 경로뿐이다(predictKeywordCategories) — 1단계 예측은 계보로 쓰지 않고 채점 때 소속으로 둔다.
    for (const row of rows) {
      const reason = categoryScopeBlock(row.category_path, scope.markets, scope.excluded, row.seed_source === "custom");
      update.run(row.top, row.mid, reason ? 1 : 0, reason, snapshotDate, row.keyword);
      if (reason) scopeExcluded += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const bySource = db
    .prepare(
      `SELECT COALESCE(SUM(category_source = 'seed'), 0) AS seed, COALESCE(SUM(category_source IS NULL), 0) AS pending
         FROM keyword_score WHERE snapshot_date = ? AND legal_blocked = 0`,
    )
    .get(snapshotDate) as { seed: number; pending: number };
  return { predicted: rows.length, seed: Number(bySource.seed), pending: Number(bySource.pending), scopeExcluded };
}

export interface ScreenSummaryWriteResult {
  stored: { key: ScreenSummaryKey; elapsedMs: number }[];
  failed: { key: ScreenSummaryKey; reason: string }[];
}

const SCREEN_SUMMARY_COMPUTE: Record<ScreenSummaryKey, (db: DatabaseSync) => unknown> = {
  dbStatus: computeDbStatus,
  activeSeedTree: computeActiveSeedTree,
  categoryReport: computeCategoryReport,
};

/**
 * 🔴 **화면 요약을 수집 끝에 한 번 계산해 저장한다** — 화면은 읽기만 한다(lib/db.ts SCREEN_SUMMARY_KEYS 머리말의 실측).
 *    계보 교체(applyPredictedCategories) **뒤**여야 카테고리 리포트가 쿠팡 판정 계보를 쓴다.
 *    한 요약이 실패해도 나머지는 저장하고, 실패는 사유와 함께 돌려준다(호출자가 notes 에 싣는다).
 */
export function storeScreenSummaries(db: DatabaseSync, snapshotDate: string): ScreenSummaryWriteResult {
  ensureSourcingSchema(db);
  const upsert = db.prepare(
    `INSERT INTO screen_summary(key, snapshot_date, computed_at, elapsed_ms, payload) VALUES(?,?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET snapshot_date=excluded.snapshot_date, computed_at=excluded.computed_at,
       elapsed_ms=excluded.elapsed_ms, payload=excluded.payload`,
  );
  const result: ScreenSummaryWriteResult = { stored: [], failed: [] };
  for (const key of SCREEN_SUMMARY_KEYS) {
    const started = Date.now();
    try {
      const payload = JSON.stringify(SCREEN_SUMMARY_COMPUTE[key](db));
      const elapsedMs = Date.now() - started;
      upsert.run(key, snapshotDate, new Date().toISOString(), elapsedMs, payload);
      result.stored.push({ key, elapsedMs });
    } catch (error) {
      result.failed.push({ key, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

function writeRows(
  db: DatabaseSync,
  snapshotDate: string,
  seedInfo: SourcingSeed,
  rows: KeywordRow[],
  seen: Set<string>,
): number {
  const insert = db.prepare(`
    INSERT INTO keyword_daily (
      snapshot_date, keyword, pc_qc, mobile_qc, total_qc, comp_idx, pl_avg_depth,
      mobile_clk, pc_clk, mobile_ctr, pc_ctr, seed
    ) VALUES (
      @snapshotDate, @keyword, @pcQc, @mobileQc, @totalQc, @compIdx, @depth,
      @mobileClk, @pcClk, @mobileCtr, @pcCtr, @seed
    )
    ON CONFLICT(snapshot_date, keyword) DO UPDATE SET
      pc_qc=excluded.pc_qc,
      mobile_qc=excluded.mobile_qc,
      total_qc=excluded.total_qc,
      comp_idx=excluded.comp_idx,
      pl_avg_depth=excluded.pl_avg_depth,
      mobile_clk=excluded.mobile_clk,
      pc_clk=excluded.pc_clk,
      mobile_ctr=excluded.mobile_ctr,
      pc_ctr=excluded.pc_ctr,
      -- 🔴 시드도 갱신한다. 안 하면 시장을 껐다 켰을 때 옛 시드가 남아 추천 풀(seed_universe 조인)에서 영구 제외된다.
      seed=excluded.seed
  `);
  const classifyFromSeed = db.prepare(`
    INSERT INTO keyword_category(
      keyword, cat1, cat2, cat_path, source, confidence, is_product, product_note, classified_at
    ) VALUES(@keyword, @cat1, @cat2, @catPath, @source, NULL, NULL, NULL, @classifiedAt)
    ON CONFLICT(keyword) DO NOTHING
  `);
  let written = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const keyword = row.relKeyword?.trim();
      if (!keyword || seen.has(keyword)) continue;
      seen.add(keyword);
      const pcQc = toInt(row.monthlyPcQcCnt);
      const mobileQc = toInt(row.monthlyMobileQcCnt);
      insert.run({
        snapshotDate,
        keyword,
        pcQc,
        mobileQc,
        totalQc: pcQc + mobileQc,
        compIdx: row.compIdx ?? "",
        depth: Number(row.plAvgDepth) || 0,
        mobileClk: Number(row.monthlyAveMobileClkCnt) || 0,
        pcClk: Number(row.monthlyAvePcClkCnt) || 0,
        mobileCtr: Number(row.monthlyAveMobileCtr) || 0,
        pcCtr: Number(row.monthlyAvePcCtr) || 0,
        seed: seedInfo.seed,
      });
      if (seedInfo.cat1) {
        classifyFromSeed.run({
          keyword,
          cat1: seedInfo.cat1,
          cat2: seedInfo.cat2,
          catPath: seedInfo.path,
          source: `seed:${seedInfo.source}`,
          classifiedAt: new Date().toISOString(),
        });
      }
      written += 1;
    }
    db.exec("COMMIT");
    return written;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function syncSeedUniverse(db: DatabaseSync, seeds: SourcingSeed[], snapshotDate: string): void {
  const upsert = db.prepare(`
    INSERT INTO seed_universe(seed, source, path, cat1, cat2, first_seen, active)
    VALUES(@seed, @source, @path, @cat1, @cat2, @firstSeen, 1)
    ON CONFLICT(seed) DO UPDATE SET
      source=excluded.source, path=excluded.path, cat1=excluded.cat1,
      cat2=excluded.cat2, active=1
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("UPDATE seed_universe SET active=0");
    for (const seed of seeds) upsert.run({ ...seed, firstSeen: snapshotDate });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function activeSeeds(db: DatabaseSync): SourcingSeed[] {
  return db
    .prepare(
      `SELECT seed, source, path, cat1, cat2 FROM seed_universe
       WHERE active=1
       ORDER BY productive DESC, tries ASC, COALESCE(last_yield, 9999) DESC, seed`,
    )
    .all() as unknown as SourcingSeed[];
}

/** 라우트가 in-memory 실행 없음까지 확인한 뒤 호출한다. 운영 중인 실행에는 사용하지 않는다. */
export function recoverInterruptedSourcingRuns(): number {
  ensureSourcingDb();
  const db = new DatabaseSync(DB_PATH);
  try {
    return closeInterruptedRuns(db, new Date().toISOString());
  } finally {
    db.close();
  }
}

function recordSeedYield(db: DatabaseSync, seed: string, count: number, snapshotDate: string): void {
  db.prepare(
    `UPDATE seed_universe SET last_tried=?, last_yield=?, tries=tries+1,
       productive=CASE WHEN ? <= 1 AND tries+1 >= 2 THEN 0 ELSE 1 END
     WHERE seed=?`,
  ).run(snapshotDate, count, count, seed);
}

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function collectSeed(seed: string) {
  let last = await keywordTool([seed]);
  for (let attempt = 1; !last.ok && attempt < MAX_ATTEMPTS; attempt += 1) {
    const transient = last.status === null || last.status === 429 || (last.status ?? 0) >= 500;
    if (!transient) break;
    await delay(THROTTLE_MS * attempt);
    last = await keywordTool([seed]);
  }
  return last;
}

/** 최신 스냅샷 키워드 전체에 topic_seed(포함 최장일치)를 채운다 — 실측 3초/10만행. */
function assignTopicsForSnapshot(db: DatabaseSync, snapshotDate: string): number {
  const index = prepareTopicIndex(
    (db.prepare("SELECT seed FROM seed_universe WHERE active=1").all() as { seed: string }[]).map(
      (r) => r.seed,
    ),
  );
  if (index.length === 0) return 0;
  const rows = db
    .prepare("SELECT keyword FROM keyword_daily WHERE snapshot_date=?")
    .all(snapshotDate) as { keyword: string }[];
  const upsert = db.prepare(`
    INSERT INTO keyword_category(keyword, cat1, topic_seed, classified_at)
    VALUES(@keyword, '', @topicSeed, '')
    ON CONFLICT(keyword) DO UPDATE SET topic_seed=excluded.topic_seed
  `);
  let assigned = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const topicSeed = assignTopicSeed(row.keyword, index);
      if (!topicSeed) continue;
      upsert.run({ keyword: row.keyword, topicSeed });
      assigned += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return assigned;
}

/**
 * 비상품 1차 선별 — 검색 지문 + 성인 판별.
 *
 * LLM 앞에 세우는 **싼 필터**다. 여기서 이슈어를 쳐내면 LLM 분류 대상이 줄어 같은 예산으로
 * 더 많은 키워드를 판정할 수 있다. 키워드당 5회(4채널 지문 + 성인) 호출한다.
 *
 * 실측 범위(2026-09-02): 이슈어는 잘 잡는다(미세먼지 10.5% · 데블스플랜 19.6% ·
 * 곤충박물관 4.5%). 반면 기념일·서비스·장소는 못 잡는다(고양이의날 1.0% ·
 * 강아지무료분양 0.07% · 서울찜질방추천 0.4%) — 그건 의미 판정이라 2단 LLM 이 맡는다.
 * 커블체어가 1.33%로 임계에 근접하므로 임계를 더 낮추면 진짜 상품이 걸린다.
 */
const SCREEN_LIMIT = 800;

export async function screenKeywords(
  db: DatabaseSync,
  snapshotDate: string,
  onBatch?: (done: number, total: number) => void,
  limit = SCREEN_LIMIT,
): Promise<{ screened: number; blocked: number; note: string | null }> {
  const rows = db
    .prepare(
      `SELECT k.keyword FROM keyword_daily k
       LEFT JOIN keyword_category c ON c.keyword = k.keyword
       WHERE k.snapshot_date=? AND k.total_qc>=? AND c.screened_at IS NULL
       ORDER BY k.total_qc DESC LIMIT ?`,
    )
    .all(snapshotDate, KEYWORD_POLICY.intakeMinMonthlyQc, limit) as { keyword: string }[];
  if (rows.length === 0) return { screened: 0, blocked: 0, note: null };
  onBatch?.(0, rows.length);

  const { keywordFingerprint, isAdultKeyword } = await import("./naverApiHub.ts");
  const { NEWS_SHARE_LIMIT } = await import("./grade.ts");
  // 🔴 **판정이 아니라 원자료를 저장한다.** 뉴스 비중 임계는 표본이 쌓이면 바뀌는 값이라
  //    sourcing_fit 으로 굳혀 두면 임계를 고칠 때마다 전량 재수집해야 한다(실측으로 겪었다:
  //    1.5% 로 두었더니 닭가슴살 1.58% · 커블체어 1.33% 같은 진짜 상품이 걸렸다).
  //    news_share 만 남기고 판정은 읽는 쪽(lib/grade.ts)이 매번 한다.
  //    성인 판정만은 네이버가 내린 확정 사실이라 sourcing_fit 에 굳힌다.
  const upsert = db.prepare(`
    INSERT INTO keyword_category(keyword, cat1, news_share, adult, sourcing_fit, screened_at, classified_at)
    VALUES(@keyword, '', @newsShare, @adult, @sourcingFit, @at, '')
    ON CONFLICT(keyword) DO UPDATE SET
      news_share=excluded.news_share, adult=excluded.adult, screened_at=excluded.screened_at,
      sourcing_fit=CASE WHEN excluded.sourcing_fit = 0 THEN 0 ELSE keyword_category.sourcing_fit END
  `);

  let screened = 0;
  let blocked = 0;
  let firstFailure: string | null = null;
  const at = new Date().toISOString();

  for (const { keyword } of rows) {
    const [adult, fingerprint] = await Promise.all([
      isAdultKeyword(keyword),
      keywordFingerprint(keyword),
    ]);
    if (!adult.ok && !fingerprint.ok) {
      // 한도 소진·네트워크 장애면 남은 키워드도 같은 이유로 실패한다 — 헛돌지 않고 멈춘다.
      firstFailure = adult.ok ? "" : adult.reason;
      break;
    }
    const isAdult = adult.ok ? adult.data : null;
    const newsShare = fingerprint.ok ? fingerprint.data.newsShare : null;
    // 굳히는 것은 성인 판정뿐. 뉴스 비중은 집계용으로만 세고 저장은 원자료로 한다.
    const issue = newsShare != null && newsShare > NEWS_SHARE_LIMIT;
    const unfit = isAdult === true;
    db.exec("BEGIN IMMEDIATE");
    try {
      upsert.run({
        keyword,
        newsShare,
        adult: isAdult == null ? null : isAdult ? 1 : 0,
        sourcingFit: unfit ? 0 : null,
        at,
      });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    screened += 1;
    if (unfit || issue) blocked += 1;
    onBatch?.(screened, rows.length);
  }

  return {
    screened,
    blocked,
    note:
      `비상품 1차 선별 — ${screened.toLocaleString("ko-KR")}건 확인, ${blocked.toLocaleString("ko-KR")}건 제외` +
      (firstFailure ? ` · 중단: ${firstFailure}` : ""),
  };
}

/**
 * 순위별 예상 입찰가 수집.
 *
 * 실측(2026-09-02)으로 광고 깊이가 사실상 변별력이 없다는 것이 드러났다 — 월검색 500+ 인
 * 5,917건 중 **82%가 깊이 8·10 에 몰려 있고**, 검색량과의 상관도 r=0.096 로 거의 없다.
 * 같은 표본에서 깊이는 1.3배 폭인데 입찰가는 33배였다(턱관절병원 15,930원 vs 강아지치즈 480원).
 * 경쟁·수익성 축을 입찰가로 옮기려면 먼저 실제 분포가 있어야 하므로 대량 수집한다.
 *
 * 한 요청에 keywords × positions 조합이 items 로 들어가므로 배치를 크게 잡지 않는다.
 */
const BID_BATCH = 20;
/**
 * 한 수집당 입찰가를 채울 키워드 상한. 20개씩 한 요청이라 500 = 25콜 — 검색광고 API 부담이
 * 시드 수집(612콜)보다 작다. 상위 검색량부터 채우고 다음 수집이 이어서 채운다(bid_at IS NULL 만).
 */
export const BID_LIMIT_PER_RUN = 500;
/**
 * 시세 배치가 Bright Data 하루 몫에서 가져가는 비율. 나머지는 초안 파이프라인(제목·키워드 검색)이 쓴다.
 * 🔴 0.3 → 0.6(2026-09-26): 판매 속도 신호(lib/keywordSignals.ts)는 **같은 상품이 두 스냅샷 이상** 잡혀야 잰다. 월 5,000 크레딧 ÷ 30일 ≈ 하루 166 ×
 *    0.6 ≈ 100건 중 추천 풀 몫 70%(≈70건 — 나머지 30%는 워치리스트, lib/sourcingPipeline.ts MARKET_WATCH_SHARE·orderMarketTargets)이면
 *    추천 풀 359개(2026-09-25)를 약 5일 주기로 한 바퀴 돌아 창(28일) 안에 5~6회 쌓인다. 0.3(≈50건 중 풀 35건)이면 10일 주기라 2~3회뿐이다.
 *    9월 사용 2,700건(남은 크레딧 ÷ 남은 날수로 나누므로 월말까지 고르게 간다 — brightDataAllowance).
 */
export const MARKET_SHARE_OF_DAILY_ALLOWANCE = 0.6;
/** Bright Data 가 없을 때의 시세 배치 상한 — 다나와 요청 간격 10초 × 40 = 약 7분. */
export const MARKET_LIMIT_WITHOUT_BRIGHTDATA = 40;
/** 상품 대조 배치 키워드 상한 — 키워드당 최대 6상품 × 제목 검색 사다리(첫 성공에서 멈춤). */
export const MATCH_LIMIT_PER_RUN = 8;

export async function collectBids(
  db: DatabaseSync,
  snapshotDate: string,
  limit = 500,
  onProgress?: (done: number, total: number) => void,
): Promise<{ collected: number; failed: number; note: string }> {
  /**
   * 🔴 추천 풀(lib/sourcingRun.ts readPoolRows 와 같은 조건 — 켜진 시드·상품·소싱 적합·월 검색 창) 키워드를 **먼저** 채운다.
   *    예전에는 스냅샷 전체(약 9.5만 개)에서 검색량 상위 500개만 골랐는데, 풀은 월 6만 이하라 거의 빠졌다 —
   *    실측(2026-10-01): 추천 풀 517개 중 입찰가가 있는 키워드 50개. 입찰가는 백테스트에서 판매와 +0.29~+0.51 로
   *    맞힌 축(가중 25)이라, 비어 있으면 점수·근거 비율이 통째로 내려간다. 풀 밖은 남는 몫으로 예전 순서대로.
   */
  //    ① 직전 채점에서 추천 풀에 남은 키워드(법무·범위 제외 뒤) ② 풀 조건만 맞는 키워드 ③ 나머지.
  //    ①이 없으면(첫 수집·옛 DB) ②부터 — 실측: ②만으로는 풀 517개 중 211개만 덮였다(범위 밖 시드가 앞을 차지).
  const scored = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_score'").get());
  const lastPool = scored
    ? `LEFT JOIN (SELECT keyword FROM keyword_score
                   WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_score) AND legal_blocked = 0 AND scope_blocked = 0) k
              ON k.keyword = d.keyword`
    : "";
  const rows = db
    .prepare(
      `SELECT d.keyword AS keyword FROM keyword_daily d
         LEFT JOIN keyword_category c ON c.keyword = d.keyword
         LEFT JOIN seed_universe su ON su.seed = d.seed AND su.active = 1
         ${lastPool}
       WHERE d.snapshot_date=? AND d.total_qc>=500 AND d.bid_at IS NULL
       GROUP BY d.keyword
       ORDER BY ${scored ? "MAX(k.keyword IS NOT NULL) DESC," : ""}
                MAX(su.seed IS NOT NULL AND c.is_product = 1 AND c.sourcing_fit = 1 AND d.total_qc BETWEEN ? AND ?) DESC,
                MAX(d.total_qc) DESC
       LIMIT ?`,
    )
    .all(snapshotDate, KEYWORD_POLICY.intakeMinMonthlyQc, KEYWORD_POLICY.maxMonthlyQc, limit) as { keyword: string }[];
  if (!rows.length) return { collected: 0, failed: 0, note: "입찰가를 채울 키워드가 없습니다" };

  const { averagePositionBid } = await import("./naver.ts");
  const upsert = db.prepare(
    `UPDATE keyword_daily SET bid1=?, bid3=?, bid_at=? WHERE snapshot_date=? AND keyword=?`,
  );
  const at = new Date().toISOString();
  let collected = 0;
  let failed = 0;
  let firstFailure: string | null = null;

  for (let index = 0; index < rows.length; index += BID_BATCH) {
    const batch = rows.slice(index, index + BID_BATCH).map((row) => row.keyword);
    const result = await averagePositionBid(batch, [1, 3]);
    if (!result.ok) {
      failed += batch.length;
      firstFailure ??= result.reason;
      // 키 문제·한도면 다음 배치도 같은 이유로 실패한다 — 헛돌지 않는다.
      if (/키가|한도|권한/.test(result.reason)) break;
      continue;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const keyword of batch) {
        const rowsFor = result.data.filter((row) => row.keyword === keyword);
        upsert.run(
          rowsFor.find((row) => row.position === 1)?.bid ?? null,
          rowsFor.find((row) => row.position === 3)?.bid ?? null,
          at,
          snapshotDate,
          keyword,
        );
        collected += 1;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    onProgress?.(collected, rows.length);
  }

  return {
    collected,
    failed,
    note:
      `입찰가 — ${collected.toLocaleString("ko-KR")}건 수집` +
      (failed ? ` · 실패 ${failed.toLocaleString("ko-KR")}건` : "") +
      (firstFailure ? ` · 첫 실패: ${firstFailure}` : ""),
  };
}

/** LLM 분류 한 묶음의 키워드 수 — 20개 묶음 출력이 960~1,020토큰으로 상한 1,200 에 붙어 잘렸다(벤치 2026-09-27, gemma4:12b, 10묶음 중 1개) */
const CLASSIFY_BATCH = 10;

export async function classifyTopKeywords(
  db: DatabaseSync,
  snapshotDate: string,
  onBatch?: (classified: number, total: number) => void,
  /** 일부 묶음 실패 사유를 싣는 곳 — 수집 notes(collect_run 요약) */
  notes?: string[],
): Promise<number> {
  const limit = readSettings().llmClassifyLimit ?? DEFAULT_LLM_CLASSIFY_LIMIT;
  const { NEWS_SHARE_LIMIT, keywordShape } = await import("./grade.ts");
  // 🔴 "이미 분류됨"의 기준은 classified_at 이 아니라 **sourcing_fit 의 유무**다.
  //    writeRows 의 시드 분류(classifyFromSeed)가 모든 키워드에 classified_at 을 먼저 채우므로,
  //    classified_at 으로 거르면 LLM 대상이 사실상 항상 0건이 된다 —
  //    실측(2026-09-02): 배치를 돌려도 18건만 처리하고 "대상 소진"으로 끝났고,
  //    누적 라벨이 403건에서 멈춰 있던 원인이 이것이었다.
  //    시드 분류는 cat1 만 채우고 sourcing_fit 은 NULL 로 두므로 그걸 미판정 신호로 쓴다.
  const rows = db
    .prepare(
      `SELECT k.keyword FROM keyword_daily k
       LEFT JOIN keyword_category c ON c.keyword = k.keyword
       WHERE k.snapshot_date=? AND k.total_qc>=? AND (k.mobile_clk>0 OR k.pc_clk>0)
         AND c.sourcing_fit IS NULL
         AND COALESCE(c.news_share, 0) <= ?
       ORDER BY k.total_qc DESC LIMIT ?`,
    )
    .all(snapshotDate, KEYWORD_POLICY.intakeMinMonthlyQc, NEWS_SHARE_LIMIT, limit) as { keyword: string }[];
  if (rows.length === 0) return 0;
  onBatch?.(0, rows.length);

  // 🔴 접미사로 판정되는 것을 LLM 에 보내지 않는다. 실측(2026-09-02) 에서 383,804개 중
  //    11,880개(3.1%)가 대여·설치·청소·전시회처럼 규칙만으로 끝나는 서비스·장소였다.
  //    그냥 건너뛰면 sourcing_fit 이 NULL 로 남아 다음 배치가 또 같은 것을 집어 큐가 막힌다 —
  //    규칙 판정을 여기서 확정해 기록하고, LLM 은 모르는 것에만 쓴다.
  const ruled = rows.filter((row) => keywordShape(row.keyword) !== null);
  const unknown = rows.filter((row) => keywordShape(row.keyword) === null);
  if (ruled.length > 0) {
    persistClassifications(
      db,
      ruled.map((row) => ({
        keyword: row.keyword,
        cat1: null,
        cat2: null,
        source: `rule:${keywordShape(row.keyword)}`,
        confidence: 1,
        isProduct: false,
        sourcingFit: false,
      })),
    );
  }

  let count = ruled.length;
  onBatch?.(count, rows.length);
  if (unknown.length === 0) return count;

  // 로컬(Ollama)이든 Claude 폴백이든 **쓸 수 있으면 분류한다.** provider 를 ollama 로
  // 못박아 두던 동안 Claude 키만 가진 사용자는 분류 단계가 통째로 생략됐다.
  // 규칙 판정은 위에서 이미 끝났으므로 LLM 이 없어도 그 몫은 살아남는다.
  const status = await llmStatus();
  if (!status.available || !status.model) {
    throw new Error(status.reason ?? "사용할 수 있는 LLM이 없습니다");
  }

  const run = await classifyInBatches(
    unknown.map((x) => x.keyword),
    { classify: classifyKeywords, sleep: delay },
    (classified) => {
      count += persistClassifications(
        db,
        classified.items.map((item) => ({
          keyword: item.keyword,
          cat1: item.category,
          cat2: item.subcategory || null,
          // 출처는 실제로 답한 provider·model 그대로 — 폴백이 돌았는데 ollama 로 적지 않는다
          source: `${classified.provider}:${classified.model}`,
          confidence: item.confidence,
          isProduct: item.isProduct,
          sourcingFit: item.sourcingFit,
        })),
      );
      onBatch?.(count, rows.length);
    },
  );
  if (run.failedBatches > 0) {
    notes?.push(`LLM 분류 일부 실패 — ${run.failedBatches}묶음(${run.failedBatches * CLASSIFY_BATCH}개 이하) 건너뜀, 다음 수집에 다시: ${run.firstFailure}`);
  }
  return count;
}

/**
 * LLM 분류를 CLASSIFY_BATCH 개씩 — 🔴 묶음 하나가 실패해도 나머지는 분류한다. 예전에는 한 묶음의 예외가 그날 분류 전체를 죽였다
 * (실측 2026-09-23·24 "Ollama 연결 실패", 09-25 출력 상한에 잘린 JSON → 3일 연속 "LLM 분류 생략", 대기 8,654개 적체).
 * 실패한 묶음은 3초 뒤 한 번 더 부르고, 그래도 실패하면 건너뛴다(sourcing_fit 이 NULL 로 남아 다음 수집이 다시 집는다).
 * 처음 3묶음이 연달아 실패하면 LLM 이 죽은 것이라 남은 묶음을 부르지 않고 던진다(시간만 쓴다).
 */
export async function classifyInBatches(
  keywords: readonly string[],
  deps: { classify: typeof classifyKeywords; sleep: (ms: number) => Promise<unknown> },
  onBatch: (result: Awaited<ReturnType<typeof classifyKeywords>>) => void,
): Promise<{ failedBatches: number; succeededBatches: number; firstFailure: string | null }> {
  let failedBatches = 0;
  let succeededBatches = 0;
  let firstFailure: string | null = null;
  for (let index = 0; index < keywords.length; index += CLASSIFY_BATCH) {
    const batch = keywords.slice(index, index + CLASSIFY_BATCH);
    let classified: Awaited<ReturnType<typeof classifyKeywords>> | null = null;
    for (let attempt = 0; attempt < 2 && !classified; attempt += 1) {
      try {
        classified = await deps.classify(batch);
      } catch (error) {
        if (attempt === 0) await deps.sleep(3_000);
        else {
          failedBatches += 1;
          firstFailure ??= error instanceof Error ? error.message : String(error);
        }
      }
    }
    if (!classified) {
      if (succeededBatches === 0 && failedBatches >= 3) throw new Error(`처음 ${failedBatches}묶음 연속 실패 — ${firstFailure}`);
      continue;
    }
    succeededBatches += 1;
    onBatch(classified);
  }
  return { failedBatches, succeededBatches, firstFailure };
}

export interface ClassificationRow {
  keyword: string;
  /** 판정이 낸 대분류. null·빈 문자열 = "모른다" — 시드가 채운 기존 분류를 **지우지 않는다**. */
  cat1: string | null;
  cat2: string | null;
  source: string;
  confidence: number;
  isProduct: boolean;
  sourcingFit: boolean;
}

/**
 * 분류 결과를 keyword_category 에 쓴다 — 규칙 판정과 LLM 판정이 **같은 한 문장**을 쓴다.
 *
 * 🔴 실사고(2026-09-05 18:00 자동 수집, collect_run 74): 규칙 판정 행이 cat1 에 NULL 을 넣어
 *    `NOT NULL constraint failed: keyword_category.cat1` 이 났고, 그 예외가 **LLM 분류 단계
 *    전체를 죽였다**("LLM 분류 생략"). 분류 누적이 1,882건(0.5%)에서 멈춰 자동 키워드 선택의
 *    풀이 마르던 근본원인이 이것이다. 컬럼이 `NOT NULL DEFAULT ''` 이므로 모르는 값은 NULL 이
 *    아니라 ''(빈 문자열)이고, 충돌 갱신에서는 빈 값이 시드 분류를 덮지 않게 한다.
 *
 * @returns 쓴 행 수
 */
export function persistClassifications(
  db: DatabaseSync,
  rows: ClassificationRow[],
  at: string = new Date().toISOString(),
): number {
  if (rows.length === 0) return 0;
  const upsert = db.prepare(`
    INSERT INTO keyword_category(
      keyword, cat1, cat2, cat_path, source, confidence, is_product, sourcing_fit, product_note, classified_at
    )
    VALUES(@keyword, @cat1, @cat2, @catPath, @source, @confidence, @isProduct, @sourcingFit, NULL, @classifiedAt)
    ON CONFLICT(keyword) DO UPDATE SET
      cat1=CASE WHEN excluded.cat1='' THEN keyword_category.cat1 ELSE excluded.cat1 END,
      cat2=COALESCE(excluded.cat2, keyword_category.cat2),
      cat_path=COALESCE(excluded.cat_path, keyword_category.cat_path),
      source=excluded.source, confidence=excluded.confidence, is_product=excluded.is_product,
      sourcing_fit=excluded.sourcing_fit,
      product_note=NULL, classified_at=excluded.classified_at
  `);
  let written = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const cat1 = (row.cat1 ?? "").trim();
      const cat2 = (row.cat2 ?? "").trim() || null;
      upsert.run({
        keyword: row.keyword,
        cat1,
        cat2,
        catPath: cat1 ? [cat1, cat2].filter(Boolean).join(" > ") : null,
        source: row.source,
        confidence: row.confidence,
        isProduct: row.isProduct ? 1 : 0,
        sourcingFit: row.sourcingFit ? 1 : 0,
        classifiedAt: at,
      });
      written += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return written;
}

/** 네이버 키워드 실측값을 적재하고, 상위 후보의 상품성 분류만 로컬 LLM에 맡긴다. */
export async function runSourcingCollection(onProgress?: ProgressListener): Promise<CollectionResult> {
  ensureSourcingDb();
  const settings = readSettings();
  const snapshotDate = ymd();
  const startedAt = new Date().toISOString();
  const notes: string[] = [];
  const categoryTree = await loadCoupangCategoryTree();
  if (categoryTree.note) notes.push(categoryTree.note);
  // 🔴 큐레이션 수집 — 켜진 시장(라벨 정확 일치)의 상위 > 중위 > 하위 트리에서 나온 시드만 활성화한다
  //    (syncSeedUniverse 가 "주어진 것만 active" 방식이라 여기 없는 시드는 자동으로 꺼진다).
  //    옛 경로 부분일치 필터는 출산/유아동·농약 가지를 끌어왔다(lib/sourcingSeeds.ts CURATED_MARKETS 주석).
  const focus = resolveFocusMarkets(settings.sourcingFocus);
  if (focus.unknown.length) {
    notes.push(`모르는 시장 라벨 ${focus.unknown.length}개는 수집하지 않음 — ${focus.unknown.join(", ")} (카테고리 화면에서 정리하십시오)`);
  }
  const curated = buildCuratedTree(categoryTree.tree, focus.markets, judge);
  const universe = mergeCustomSeeds(curated.seeds, settings.sourcingSeeds);
  if (universe.length === 0) {
    throw new Error("켜진 수집 시장도 사용자 추가 시드도 없습니다 — 카테고리 화면에서 시장을 켜십시오");
  }
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA busy_timeout=5000");
  // 쓰기 주체 한 곳에서만 만드는 색인(화면 경로에서 12초 잠금을 쥐지 않게) — 실패해도 수집은 계속, 사유는 notes
  const indexNote = ensureKeywordDailyKeywordIndex(db);
  if (indexNote) notes.push(indexNote);
  syncSeedUniverse(db, universe, snapshotDate);
  const seeds = activeSeeds(db);
  notes.push(
    `큐레이션 수집 — 시장 ${focus.markets.length}개 · 하위 ${curated.markets
      .reduce((sum, market) => sum + market.leafCount, 0)
      .toLocaleString("ko-KR")}개 · 시드 ${curated.seeds.length.toLocaleString("ko-KR")}개` +
      ` · 제외 ${curated.excluded.length.toLocaleString("ko-KR")}건(법무·조사 근거·해석 불가)` +
      (universe.length > curated.seeds.length
        ? ` + 사용자 추가 ${(universe.length - curated.seeds.length).toLocaleString("ko-KR")}개`
        : ""),
  );
  const run = db
    .prepare(
      `INSERT INTO collect_run(tier, snapshot_date, seeds_total, started_at)
       VALUES('keywords', ?, ?, ?)`,
    )
    .run(snapshotDate, seeds.length, startedAt);
  const runId = Number(run.lastInsertRowid);

  let seedsOk = 0;
  let seedsFailed = 0;
  let rowsWritten = 0;
  let classified = 0;
  let classificationTotal = 0;
  let aborted = false;
  const seen = new Set<string>();
  let currentItem: string | undefined;
  const emit = (phase: CollectionProgress["phase"]) =>
    onProgress?.({
      phase,
      currentItem,
      seedsTotal: seeds.length,
      seedsOk,
      seedsFailed,
      unitsTotal: seeds.length,
      unitsDone: seedsOk + seedsFailed,
      unitsFailed: seedsFailed,
      rowsWritten,
      classified,
      classificationTotal,
      startedAt,
    });
  const saveProgress = db.prepare(
    `UPDATE collect_run SET seeds_ok=?, seeds_failed=?, rows_written=? WHERE run_id=?`,
  );
  emit("keywords");
  try {
    for (const seedInfo of seeds) {
      currentItem = seedInfo.seed;
      emit("keywords");
      const result = await collectSeed(seedInfo.seed);
      if (!result.ok) {
        seedsFailed += 1;
        const reason = `${seedInfo.seed}: ${result.reason}`;
        if (seedsFailed <= MAX_FAILURE_NOTES) notes.push(reason);
        if (seedsFailed === MAX_FAILURE_NOTES + 1) {
          notes.push("추가 시드 실패는 collect_error 테이블에 기록했습니다");
        }
        db.prepare("INSERT INTO collect_error(run_id, target, reason, at) VALUES(?,?,?,?)").run(
          runId,
          seedInfo.seed,
          result.reason.slice(0, 300),
          new Date().toISOString(),
        );
        const fatalConfigurationError =
          result.status === 401 ||
          result.status === 403 ||
          result.reason.includes("키가 .env 에 없습니다");
        if (fatalConfigurationError) {
          saveProgress.run(seedsOk, seedsFailed, rowsWritten, runId);
          emit("keywords");
          throw new Error(`전체 수집을 계속할 수 없는 연결 오류 — ${result.reason}`);
        }
      } else {
        rowsWritten += writeRows(db, snapshotDate, seedInfo, result.data, seen);
        recordSeedYield(db, seedInfo.seed, result.data.length, snapshotDate);
        seedsOk += 1;
      }
      saveProgress.run(seedsOk, seedsFailed, rowsWritten, runId);
      emit("keywords");
      await delay(THROTTLE_MS);
    }

    // 소주제 재배정 — 발굴 시드가 아니라 이름을 품은 시드로(말랑이키링→키링).
    // LLM 없이 결정적이라 수집마다 같은 결과다. 못 찾은 키워드는 발굴 시드 폴백(소비처 COALESCE).
    assignTopicsForSnapshot(db, snapshotDate);

    // 🔴 순서가 중요하다. 싼 필터(검색 지문)를 LLM 앞에 세워야 비싼 판정을 아낀다.
    try {
      emit("category");
      const screen = await screenKeywords(db, snapshotDate, (done, total) => {
        classified = done;
        classificationTotal = total;
        emit("category");
      });
      if (screen.note) notes.push(screen.note);
    } catch (error) {
      notes.push(`비상품 1차 선별 생략: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      emit("category");
      classified = await classifyTopKeywords(
        db,
        snapshotDate,
        (done, total) => {
          classified = done;
          classificationTotal = total;
          emit("category");
        },
        notes,
      );
    } catch (error) {
      notes.push(`LLM 분류 생략: ${error instanceof Error ? error.message : String(error)}`);
    }

    /**
     * 🔴 입찰가 수집 — 등급 산식의 **가중 25점 축**(lib/grade.ts bidHeat)인데 정의만 있고
     *    아무도 부르지 않았다(실측 2026-09-05: 9/1 스냅샷만 5,917건, 그 뒤 스냅샷은 전부 0건 —
     *    9/1 은 손으로 돌린 것이다). 생산자가 없으니 자동 선택이 늘 "입찰가 미확인"으로 채점됐다.
     *    분류 다음에 두는 이유: 상위 검색량 순이라 분류 대상과 겹치고, 실패해도 수집을 죽이지 않는다.
     */
    try {
      currentItem = undefined;
      emit("bids");
      const bids = await collectBids(db, snapshotDate, BID_LIMIT_PER_RUN, (done, total) => {
        classified = done;
        classificationTotal = total;
        emit("bids");
      });
      notes.push(bids.note);
    } catch (error) {
      notes.push(`입찰가 수집 생략: ${error instanceof Error ? error.message : String(error)}`);
    }
    const emitDownstream = (progress: StageProgress) =>
      onProgress?.({
        phase: progress.phase,
        currentItem: progress.currentItem,
        seedsTotal: seeds.length,
        seedsOk,
        seedsFailed,
        unitsTotal: progress.total,
        unitsDone: progress.done,
        unitsFailed: progress.failed,
        rowsWritten: progress.rowsWritten,
        classified,
        classificationTotal,
        startedAt,
      });
    /**
     * 🔴 공급·시세·대조 단계를 **예산 안에서** 매일 돌린다. "온디맨드로 미룬다"던 설계(843f75a)는
     *    미루는 것을 부르는 자동화가 없어서 8/28 이후 supply_daily·market_price 가 하루 1행으로 말랐다
     *    (실측 2026-09-05). 등급의 매입 가능성 축과 추천 후보의 시세가 그대로 굳어 있던 원인이다.
     *    시세 배치는 Bright Data 하루 몫의 일부만 쓰고(나머지는 초안 파이프라인 몫), 설정이 없으면
     *    다나와 10초 간격이라 작게 둔다.
     */
    const { brightDataAllowance } = await import("./marketSearch.ts");
    const allowance = brightDataAllowance();
    const marketLimit = allowance.configured
      ? Math.max(0, Math.floor(allowance.perDay * MARKET_SHARE_OF_DAILY_ALLOWANCE))
      : MARKET_LIMIT_WITHOUT_BRIGHTDATA;
    notes.push(
      allowance.configured
        ? `시세 예산 — Bright Data 남은 ${allowance.remaining.toLocaleString("ko-KR")}크레딧 ÷ ${allowance.daysLeft}일 = 하루 ${allowance.perDay} · 배치 몫 ${marketLimit}건`
        : `시세 예산 — Bright Data 미설정, 다나와 ${marketLimit}건(10초 간격)`,
    );
    const downstream = await runSourcingPipeline(
      db,
      snapshotDate,
      undefined,
      emitDownstream,
      { includeProductEnrichment: true, marketLimit, matchLimit: MATCH_LIMIT_PER_RUN },
    );
    // 🔴 등록 상품 품절·가격 감시. 공급사 조회가 실패해도 수집 결과 전체를 깨지 않는다 —
    //    사유는 notes 로 올려 화면이 "왜 감시가 안 돌았는지" 읽게 한다.
    try {
      const watch = await runListingWatch();
      notes.push(
        `공급사 감시: ${watch.checked.toLocaleString("ko-KR")}개 확인 · 새 경보 ${watch.alerts.toLocaleString("ko-KR")}건 · 해소 ${watch.resolved.toLocaleString("ko-KR")}건` +
          (watch.reason ? ` · ${watch.reason}` : ""),
      );
    } catch (error) {
      notes.push(`공급사 감시 생략: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const stage of downstream) {
      notes.push(
        `${stage.phase}: ${stage.done.toLocaleString("ko-KR")}/${stage.total.toLocaleString("ko-KR")} 완료` +
          (stage.failed ? ` · 실패 ${stage.failed.toLocaleString("ko-KR")}` : ""),
      );
    }
    /**
     * 🔴 **마지막에 한 번 채점해 저장한다** — 화면은 읽기만 한다(대표님 지시 2026-09-22).
     *    공급(supply_daily)·시세(market_price)가 채워진 **뒤**여야 매입 가능성·가격대·판매 흔적 성분이
     *    근거 비율에 들어간다. 분류 직후에 돌리면 같은 키워드가 매일 "확인 대기"로 굳는다.
     *    실패해도 수집 결과를 깨지 않되 사유는 notes 에 그대로 남긴다 — 화면이 "아직 채점 전"이라고 말한다.
     */
    /**
     * 🔴 계절성 재료 — 추천 풀 키워드의 데이터랩 24개월 월별 추이(lib/keywordSignals.ts collectKeywordTrends). 채점 직전에 받아야
     *    오늘 채점의 계절성 신호가 그것을 쓴다. 하루 상한·최근 받은 것 건너뛰기는 그 함수가 지킨다. 실패해도 수집은 살리고 사유를 notes 에.
     */
    try {
      const { fetchSearchTrends } = await import("./naverApiHub.ts");
      const trends = await collectKeywordTrends(db, poolKeywords(db, snapshotDate), {
        fetchTrend: async (keyword, months) => {
          const result = await fetchSearchTrends([keyword], fetch, months);
          if (!result.ok) return result;
          return { ok: true, data: result.data.find((series) => series.keyword === keyword)?.data ?? [] };
        },
        now: () => new Date(),
        sleep: delay,
      });
      notes.push(trends.note);
    } catch (error) {
      notes.push(`데이터랩 추이 수집 생략: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const scored = storeKeywordScores(db, snapshotDate);
      notes.push(
        `키워드 채점 저장: ${scored.stored.toLocaleString("ko-KR")}건 · 법무 제외 ${scored.legalExcluded.toLocaleString("ko-KR")}건` +
          ` · 미분류 ${scored.unclassified.toLocaleString("ko-KR")}건 · ${(scored.elapsedMs / 1000).toFixed(1)}초` +
          signalNote(scored.signals),
      );
    } catch (error) {
      notes.push(`키워드 채점 저장 실패: ${error instanceof Error ? error.message : String(error)}`);
    }
    /**
     * 🔴 계보를 실제 카테고리로 — 채점 저장은 그때까지 확정된 쿠팡 판정·자기 시드 계보만 적고 나머지는 분류 대기(NULL)로 둔다.
     *    쿠팡 카테고리 추천으로 실제 경로를 묻고(키워드당 한 번, 캐시), 그 경로로 상위·중위를 입히며
     *    켜진 큐레이션 밖·제외 하위면 추천에서 뺀다. 예측이 실패해도 수집은 살리고 사유는 notes 에 남긴다.
     *    갈아 끼우기는 예측이 멈췄어도 돈다 — 채점 저장이 범위 제외(scope_blocked)를 0 으로 다시 썼으므로 다시 재야 한다.
     */
    try {
      const { predictCategory } = await import("./coupangOps.ts");
      const predictRun = await predictKeywordCategories(
        db,
        snapshotDate,
        { predict: (productName) => predictCategory(productName), tree: categoryTree.tree },
        (done, total, failed, keyword) =>
          onProgress?.({
            phase: "categoryPredict",
            currentItem: keyword || undefined,
            seedsTotal: seeds.length,
            seedsOk,
            seedsFailed,
            unitsTotal: total,
            unitsDone: done,
            unitsFailed: failed,
            rowsWritten,
            classified,
            classificationTotal,
            startedAt,
          }),
      );
      notes.push(predictRun.note);
    } catch (error) {
      notes.push(`카테고리 예측 생략: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const applied = applyPredictedCategories(db, snapshotDate, { markets: focus.markets, excluded: curated.excluded });
      notes.push(
        `계보 교체: 쿠팡 예측 ${applied.predicted.toLocaleString("ko-KR")}건 · 자기 시드 계보 ${applied.seed.toLocaleString("ko-KR")}건` +
          ` · 분류 대기 ${applied.pending.toLocaleString("ko-KR")}건` +
          ` · 큐레이션 범위 제외 ${applied.scopeExcluded.toLocaleString("ko-KR")}건`,
      );
    } catch (error) {
      notes.push(`계보 교체 실패: ${error instanceof Error ? error.message : String(error)}`);
    }
    const summaries = storeScreenSummaries(db, snapshotDate);
    notes.push(
      `화면 요약 저장: ${summaries.stored.map((s) => `${s.key} ${(s.elapsedMs / 1000).toFixed(1)}초`).join(" · ") || "없음"}` +
        summaries.failed.map((f) => ` · ${f.key} 실패 — ${f.reason}`).join(""),
    );
    return {
      snapshotDate,
      seedsTotal: seeds.length,
      seedsOk,
      seedsFailed,
      rowsWritten,
      classified,
      downstreamFailed: downstream.reduce((sum, stage) => sum + stage.failed, 0),
      notes,
    };
  } catch (error) {
    aborted = true;
    notes.push(`수집 중단: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  } finally {
    // 중단이면 맨 앞에 중단 표지(RUN_INTERRUPTED_MARK) — 진행 메모 속 "중단"(단계별 멈춤 사유·키워드 글자)과 섞이지 않게
    const text = notes.length ? notes.join(" | ") : null;
    db.prepare(
      `UPDATE collect_run SET seeds_ok=?, seeds_failed=?, rows_written=?, finished_at=?, error_text=?
       WHERE run_id=?`,
    ).run(
      seedsOk,
      seedsFailed,
      rowsWritten,
      new Date().toISOString(),
      aborted ? `${RUN_INTERRUPTED_MARK}${text ?? ""}` : text,
      runId,
    );
    db.close();
  }
}
