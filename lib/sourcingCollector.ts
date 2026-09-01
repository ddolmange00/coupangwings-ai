import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "./db";
import { classifyKeywords, llmStatus } from "./llm";
import { keywordTool, toInt, type KeywordRow } from "./naver";
import { readSettings, DEFAULT_LLM_CLASSIFY_LIMIT } from "./settings";
import { loadCoupangCategoryTree } from "./sourcingCategoryTree";
import {
  assignTopicSeed,
  prepareTopicIndex,
  buildCategorySeedUniverse,
  buildMissingFocusSeedSupplements,
  filterSeedsByFocus,
  mergeCustomSeeds,
  type SourcingSeed,
} from "./sourcingSeeds";
import { closeInterruptedRuns, ensureSourcingSchema } from "./sourcingSchema";
import { runListingWatch } from "./watch";
import {
  runSourcingPipeline,
  type DownstreamPhase,
  type StageProgress,
} from "./sourcingPipeline";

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
  phase: "keywords" | "category" | DownstreamPhase;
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
    const columns = (table: string) =>
      new Set(
        (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as unknown as { name: string }[])
          .map((column) => column.name),
      );
    const addColumn = (table: string, name: string, declaration: string) => {
      if (!columns(table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
    };
    addColumn("keyword_category", "product_note", "TEXT");
    addColumn("keyword_category", "sourcing_fit", "INTEGER");
    addColumn("keyword_category", "topic_seed", "TEXT");
    addColumn("keyword_category", "classified_at", "TEXT NOT NULL DEFAULT ''");
    addColumn("seed_universe", "cat1", "TEXT");
    addColumn("seed_universe", "cat2", "TEXT");
    addColumn("seed_universe", "active", "INTEGER NOT NULL DEFAULT 1");
    addColumn("collect_run", "error_text", "TEXT");
    ensureSourcingSchema(db);
    db.prepare(
      `UPDATE collect_run
       SET finished_at=?,
           error_text=CASE
             WHEN error_text IS NULL OR error_text='' THEN '앱 종료 등으로 중단된 수집을 정리했습니다'
             ELSE error_text || ' | 앱 종료 등으로 중단된 수집을 정리했습니다'
           END
       WHERE finished_at IS NULL
         AND datetime(started_at) < datetime('now', ?)`,
    ).run(new Date().toISOString(), `-${STALE_RUN_HOURS} hours`);
  } finally {
    db.close();
  }
  schemaState[SCHEMA_STATE_KEY] = DB_PATH;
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
      pc_ctr=excluded.pc_ctr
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

async function classifyTopKeywords(
  db: DatabaseSync,
  snapshotDate: string,
  onBatch?: (classified: number, total: number) => void,
): Promise<number> {
  const limit = readSettings().llmClassifyLimit ?? DEFAULT_LLM_CLASSIFY_LIMIT;
  const rows = db
    .prepare(
      `SELECT keyword FROM keyword_daily
       WHERE snapshot_date=? AND total_qc>=3000 AND (mobile_clk>0 OR pc_clk>0)
       ORDER BY total_qc DESC LIMIT ?`,
    )
    .all(snapshotDate, limit) as { keyword: string }[];
  if (rows.length === 0) return 0;
  onBatch?.(0, rows.length);

  // 로컬(Ollama)이든 Claude 폴백이든 **쓸 수 있으면 분류한다.** provider 를 ollama 로
  // 못박아 두던 동안 Claude 키만 가진 사용자는 분류 단계가 통째로 생략됐다.
  const status = await llmStatus();
  if (!status.available || !status.model) {
    throw new Error(status.reason ?? "사용할 수 있는 LLM이 없습니다");
  }

  const upsert = db.prepare(`
    INSERT INTO keyword_category(
      keyword, cat1, cat2, cat_path, source, confidence, is_product, sourcing_fit, product_note, classified_at
    )
    VALUES(@keyword, @cat1, @cat2, @catPath, @source, @confidence, @isProduct, @sourcingFit, NULL, @classifiedAt)
    ON CONFLICT(keyword) DO UPDATE SET
      cat1=excluded.cat1, cat2=excluded.cat2, cat_path=excluded.cat_path,
      source=excluded.source, confidence=excluded.confidence, is_product=excluded.is_product,
      sourcing_fit=excluded.sourcing_fit,
      product_note=NULL, classified_at=excluded.classified_at
  `);
  let count = 0;
  for (let index = 0; index < rows.length; index += 20) {
    const batch = rows.slice(index, index + 20).map((x) => x.keyword);
    const classified = await classifyKeywords(batch);
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of classified.items) {
        upsert.run({
          keyword: item.keyword,
          cat1: item.category,
          cat2: item.subcategory || null,
          catPath: [item.category, item.subcategory].filter(Boolean).join(" > "),
          // 출처는 실제로 답한 provider·model 그대로 — 폴백이 돌았는데 ollama 로 적지 않는다
          source: `${classified.provider}:${classified.model}`,
          confidence: item.confidence,
          isProduct: item.isProduct ? 1 : 0,
          sourcingFit: item.sourcingFit ? 1 : 0,
          classifiedAt: new Date().toISOString(),
        });
        count += 1;
      }
      db.exec("COMMIT");
      onBatch?.(count, rows.length);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return count;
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
  const categorySeeds = buildCategorySeedUniverse(categoryTree.tree);
  const supplements = buildMissingFocusSeedSupplements(
    categoryTree.tree,
    settings.sourcingFocus,
    categorySeeds,
  );
  const merged = mergeCustomSeeds([...categorySeeds, ...supplements], settings.sourcingSeeds);
  // 🔴 집중 수집 — 선택 카테고리에 걸리는 시드만 활성화한다(syncSeedUniverse 가
  //    "주어진 것만 active" 방식이라 필터를 여기서 걸면 나머지는 자동으로 꺼진다).
  //    전 카테고리 60~90분 → 선택 30개면 수 분. 빈 선택 = 전체 수집(기존 동작).
  const universe = filterSeedsByFocus(merged, settings.sourcingFocus);
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA busy_timeout=5000");
  syncSeedUniverse(db, universe, snapshotDate);
  const seeds = activeSeeds(db);
  notes.push(
    settings.sourcingFocus.length
      ? `집중 수집 — 선택 카테고리 ${settings.sourcingFocus.length}개 기준 시드 ${universe.length.toLocaleString("ko-KR")}개 (전체 ${merged.length.toLocaleString("ko-KR")}개 중)`
      : `전체 카테고리 시드 ${(categorySeeds.length + supplements.length).toLocaleString("ko-KR")}개` +
        (settings.sourcingSeeds.length ? ` + 사용자 추가 ${settings.sourcingSeeds.length}개` : ""),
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

    try {
      emit("category");
      classified = await classifyTopKeywords(db, snapshotDate, (done, total) => {
        classified = done;
        classificationTotal = total;
        emit("category");
      });
    } catch (error) {
      notes.push(`LLM 분류 생략: ${error instanceof Error ? error.message : String(error)}`);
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
    // 자동 수집은 수요→카테고리→주제→후보까지만 좁힌다. 공급가·시장가·상품 대조는
    // 사용자가 최종 키워드를 선택한 뒤 온디맨드로 실행해 API 쿼터와 대기시간을 보존한다.
    const downstream = await runSourcingPipeline(
      db,
      snapshotDate,
      undefined,
      emitDownstream,
      { includeProductEnrichment: false },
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
    notes.push(`수집 중단: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  } finally {
    db.prepare(
      `UPDATE collect_run SET seeds_ok=?, seeds_failed=?, rows_written=?, finished_at=?, error_text=?
       WHERE run_id=?`,
    ).run(
      seedsOk,
      seedsFailed,
      rowsWritten,
      new Date().toISOString(),
      notes.length ? notes.join(" | ") : null,
      runId,
    );
    db.close();
  }
}
