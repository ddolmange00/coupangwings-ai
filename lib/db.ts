import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "./paths.ts";
import { LINEAGE_SOURCE_LABEL } from "./lineageLabel.ts";
import { KEYWORD_POLICY } from "./sourcingPolicy.ts";
import { marketLink } from "./marketLinks.ts";
import type { KeywordReason, SignalKind } from "../ui/src/lib/api/contract/keywords.ts";

// ⚠️ 파이프라인(scripts/pipeline.py)이 쓰는 저장소와 **반드시 같아야 한다.**
//    2026-08-03 까지 이 화면은 구 `keywords.db`(5,664개·1일치)를 읽고 있었고
//    파이프라인은 `sourcing.db`(101,777개)에 쓰고 있었다 — 화면이 죽은 소스를 보고 있었다.
export const DB_PATH = dataPath("sourcing.db");

export interface KeywordDaily {
  snapshot_date: string;
  keyword: string;
  pc_qc: number;
  mobile_qc: number;
  total_qc: number;
  comp_idx: string;
  pl_avg_depth: number;
  mobile_clk: number;
  pc_clk: number;
  seed: string;
}

function open() {
  if (!fs.existsSync(DB_PATH)) return null;
  return new DatabaseSync(DB_PATH, { readOnly: true });
}

type DB = NonNullable<ReturnType<typeof open>>;

// ── 읽기 결과 계약 ────────────────────────────────────────────────────────
//
// 🔴 실패를 빈 배열로 삼키지 않는다(CLAUDE.md §3.4).
//    수집기가 아직 한 번도 안 돌았으면 테이블 자체가 없고, SQLite 는
//    `no such table: X` 를 던진다. 그것을 잡아 **사유 문자열**로 바꿔 화면까지 올린다.
//    화면은 "데이터 없음" 대신 "무엇을 실행해야 채워지는지"를 읽게 된다.

export type DbResult<T> = { ok: true; data: T } | { ok: false; reason: string };

/** 테이블별 "왜 비었나 · 무엇을 실행해야 하나". 없는 키는 일반 문구로 떨어진다. */
const MISSING_TABLE_HINT: Record<string, string> = {
  keyword_category:
    "카테고리 분류 준비 중 — 소싱 화면의 '최신 수집'을 실행하면 키워드 단계에서 함께 분류됩니다",
  // 🔴 상품·가격 단계는 전체 수집에서 빠졌다(2026-09-02). 최종 키워드를 고른 뒤
  //    키워드 상세에서 온디맨드로 조회한다 — '최신 수집'을 아무리 돌려도 채워지지 않는다.
  product_match: "상품 대조 준비 중 — 키워드를 고른 뒤 키워드 상세에서 대조를 실행하십시오",
  signal_daily: "일별 신호 준비 중 — 수집이 며칠 쌓이면 계산됩니다",
  market_price: "시장가 준비 중 — 키워드 상세에 들어가면 그 키워드의 시장가를 조회합니다",
  keyword_daily: "키워드 수집 준비 중 — 소싱 화면의 '최신 수집' 버튼으로 실행하십시오",
  supply_daily: "공급 수집 준비 중 — 키워드를 고른 뒤 키워드 상세에서 공급 후보를 조회합니다",
  watchlist: "후보 선별 준비 중 — 수집이 끝나면 자동으로 만들어집니다",
};

/**
 * 예외를 사람이 읽을 사유로 번역한다.
 * 테이블 부재와 **컬럼 부재**를 구분한다 — 후자는 수집 스크립트 스키마와
 * 화면 계약이 어긋났다는 뜻이라 대응이 다르다.
 */
function reasonFor(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const t = /no such table:\s*([A-Za-z0-9_]+)/.exec(msg);
  if (t) return MISSING_TABLE_HINT[t[1]] ?? `'${t[1]}' 테이블 없음 — 수집 스크립트 첫 실행 대기`;
  const c = /no such column:\s*([A-Za-z0-9_.]+)/.exec(msg);
  if (c)
    return `'${c[1]}' 컬럼 없음 — 수집 스크립트 스키마가 화면 계약과 다릅니다 (schema drift)`;
  return `저장소 조회 실패 — ${msg}`;
}

function withDb<T>(run: (db: DB) => T): DbResult<T> {
  const db = open();
  if (!db) return { ok: false, reason: `저장소 파일이 없습니다 — ${DB_PATH}` };
  try {
    return { ok: true, data: run(db) };
  } catch (e) {
    return { ok: false, reason: reasonFor(e) };
  } finally {
    db.close();
  }
}

/**
 * 선택적 조인 대상(product_match 등)을 미리 확인한다.
 * 있으면 조인하고 없으면 그 부분만 null 로 두어 **리포트 전체가 죽지 않게** 한다.
 */
function tableExists(db: DB, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
  );
}

/** 컬럼 존재 확인 — 수집 스크립트가 나중에 추가하는 컬럼(is_product 등)은
 *  아직 없을 수 있다. 없으면 해당 필터만 생략한다(리포트 전체를 죽이지 않음). */
function columnExists(db: DB, table: string, column: string): boolean {
  try {
    const cols = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as {
      name: string;
    }[];
    return cols.some((c) => c.name === column);
  } catch {
    return false;
  }
}

/** 비상품(is_product=0)·소싱 부적합(sourcing_fit=0) 키워드를 걸러내는 술어.
 *  sourcing_fit 은 "상품이긴 한데 팔 상품을 특정할 수 없는" 축이다 — 아반떼(차 모델명)·
 *  복숭아(신선 원물)·워터파크(장소)·밴드(포괄 모호어)가 상품 판정을 통과해 추천 후보에
 *  올랐던 실사고(대표님 2026-08-26)의 재발 방지 게이트.
 *  판정 전(NULL)은 통과 — LLM 배치 판정이 진행될수록 자동으로 정제된다.
 *  컬럼이 아직 없으면 그 항만 생략(리포트를 죽이지 않음). alias 는 keyword_category 의 것. */
function productFilter(db: DB, alias: string): string {
  let sql = "";
  if (columnExists(db, "keyword_category", "is_product")) {
    sql += ` AND COALESCE(${alias}.is_product, 1) = 1`;
  }
  if (columnExists(db, "keyword_category", "sourcing_fit")) {
    sql += ` AND COALESCE(${alias}.sourcing_fit, 1) = 1`;
  }
  return sql;
}

/** NOT EXISTS 형 소비처(추천 후보·변화 추세)용 — 부적합 판정이 하나라도 있으면 제외 */
function unfitExists(db: DB, keywordExpr: string): string {
  const conds: string[] = [];
  if (columnExists(db, "keyword_category", "is_product")) conds.push("c.is_product = 0");
  if (columnExists(db, "keyword_category", "sourcing_fit")) conds.push("c.sourcing_fit = 0");
  if (conds.length === 0) return "";
  return `NOT EXISTS (SELECT 1 FROM keyword_category c
                      WHERE c.keyword = ${keywordExpr} AND (${conds.join(" OR ")}))`;
}

/** 키워드의 소주제 — 재배정(topic_seed)이 있으면 그것, 없으면 발굴 시드 폴백.
 *  kdAlias = keyword_daily(또는 seed 를 가진 테이블) 별칭. 컬럼 미존재 DB 는 발굴 시드만. */
function topicSeedExpr(db: DB, kdAlias: string): string {
  return columnExists(db, "keyword_category", "topic_seed")
    ? `COALESCE(NULLIF((SELECT tc.topic_seed FROM keyword_category tc WHERE tc.keyword = ${kdAlias}.keyword), ''), ${kdAlias}.seed)`
    : `${kdAlias}.seed`;
}

function latestSnapshot(db: DB): string | null {
  const r = db.prepare("SELECT MAX(snapshot_date) AS d FROM keyword_daily").get() as {
    d: string | null;
  };
  return r?.d ?? null;
}

/** 소속 출처 → 화면 말은 lib/lineageLabel.ts 가 SSOT 다(화면 컴포넌트도 같은 말을 쓴다). */
export { LINEAGE_SOURCE_LABEL } from "./lineageLabel.ts";

/**
 * 🔴 **키워드 소속(상위·중위) 한 기준** — 추천·키워드 검색·카테고리 세 화면이 이 식 하나를 쓴다
 *    (대표님: "화면통일 매우 중요"). 화면마다 다른 표를 읽던 동안 층간소음매트가 카테고리 화면에서는
 *    "자동차용품 › 매트/시트/쿠션" 구역에, 같은 줄의 상위 칸에는 "생활용품"으로 나왔다.
 *
 *   ① 쿠팡 카테고리 추천(keyword_category_predict status=ok — 상위·중위가 있는 2단계 이상만 ok 로 적힌다)
 *   ② 키워드 **자신이** 큐레이션 시드일 때 그 시드의 계보(seed_universe.cat1·cat2·path — 키워드 = 시드 이름). 사용자 추가 시드는 계보가 없다.
 *   ③ 둘 다 없으면 소속 없음(null) = **분류 대기** — 카테고리 카드·목록에 넣지 않는다. 쿠팡 판정 배치가 채운다
 *      (lib/sourcingCollector.ts predictKeywordCategories 가 켜진 시장의 분류 대기 키워드부터 묻는다).
 *
 * 🔴 **발굴 시드의 계보는 물려주지 않는다**(2026-09-24). 연관어 확장이 준 키워드는 "시드의 하위 상품"이 아니라
 *    "함께 검색되는 말"이라 시드 계보를 물려받으면 오염된다 — 실측(2026-09-23 스냅샷): 시드 '필러'(주방 필러) →
 *    보톡스·스킨부스터가 칼/가위/도마에, 수납/정리 표 416개 중 406개가 물려받은 계보였다. 발굴 시드(ls)는 조인에 남아
 *    풀 판정(발굴 시드 켜짐·법무 경로 — rust/server/src/keywords.rs load_rows)이 읽지만 소속에는 쓰지 않는다.
 * 네이버 분야 사전(keyword_field, lib/categoryDiscovery.ts buildFieldDictionary)은 네이버 분야 이름이라 쿠팡 상위·중위로
 *    바로 쓸 수 없다 — 분야 ↔ 쿠팡 카테고리 연결이 생기면 ②와 ③ 사이에 들어간다.
 *
 * LLM 분류(keyword_category.cat1·cat2·cat_path)는 소속에 쓰지 않는다 — 세탁세제→"김치통" 처럼 틀렸다(lib/sourcingRun.ts).
 * 추천의 keyword_score.top/mid_category 도 이 식으로 적힌다(lib/sourcingCollector.ts storeKeywordScores — 채점 때 확정된
 *    쿠팡 판정·자기 시드 계보, 그 뒤 확정된 판정은 applyPredictedCategories 가 입힌다). 분류 대기는 추천에 소속 없이(NULL)
 *    나오고, 중위 상한(lib/sourcingRun.ts recommendKeywords · rust/server/src/keywords.rs)은 분류 대기를 키워드마다 따로 센다.
 * 예측 표가 아직 없으면(수집 전 DB) 예측이 한 건도 없는 것이라 ②만 쓴다.
 *
 * @param kd keyword_daily 별칭(keyword·seed 열을 가진 행)
 * @returns joins(FROM … 뒤에 붙일 LEFT JOIN, 별칭 lp·ls(발굴 시드)·lself(키워드 자신인 시드)) · top · mid · path · source(SQL 식)
 */
export function keywordLineageSql(
  db: DatabaseSync,
  kd: string,
): { joins: string; top: string; mid: string; path: string; source: string } {
  const seedJoins =
    `LEFT JOIN seed_universe ls ON ls.seed = ${kd}.seed ` +
    `LEFT JOIN seed_universe lself ON lself.seed = ${kd}.keyword AND lself.cat1 IS NOT NULL`;
  const seedPath = "lself.path";
  const seedSource = "CASE WHEN lself.seed IS NOT NULL THEN 'seed' END";
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_category_predict'").get()) {
    return { joins: seedJoins, top: "lself.cat1", mid: "lself.cat2", path: seedPath, source: seedSource };
  }
  const predicted = "lp.keyword IS NOT NULL";
  return {
    joins: `LEFT JOIN keyword_category_predict lp ON lp.keyword = ${kd}.keyword AND lp.status = 'ok' ${seedJoins}`,
    top: `CASE WHEN ${predicted} THEN lp.top_category ELSE lself.cat1 END`,
    mid: `CASE WHEN ${predicted} THEN lp.mid_category ELSE lself.cat2 END`,
    path: `CASE WHEN ${predicted} THEN lp.category_path ELSE ${seedPath} END`,
    source: `CASE WHEN ${predicted} THEN 'coupang-predict' ELSE ${seedSource} END`,
  };
}

/**
 * 🔴 **수집 끝에 한 번 계산해 두는 화면 요약** — 화면(과 Rust 서버 `/api/v2/summary/{key}`)은 `screen_summary` 를 읽기만 한다.
 *    실측(2026-09-23, keyword_daily 3,155,635행): 서버를 다시 켤 때마다 dbStatus 57.9초(전수 COUNT DISTINCT) ·
 *    계보 트리 8.9초 · 카테고리 리포트 2.0초를 다시 셌고, 그동안 Node 가 멈춰 두 사람 화면이 함께 섰다(첫 /sourcing 107초).
 *    표는 수집기가 쓴다(lib/sourcingCollector.ts storeScreenSummaries) — 계산식은 아래 compute* 한 곳뿐이다.
 *    수집 사이에 바뀌는 관심 상태(watchlist)·상품 대조(product_match)는 다음 수집 때 카드에 반영된다(요약에 computed_at 을 함께 둔다).
 */
export const SCREEN_SUMMARY_KEYS = ["dbStatus", "activeSeedTree", "categoryReport"] as const;
export type ScreenSummaryKey = (typeof SCREEN_SUMMARY_KEYS)[number];
export const SCREEN_SUMMARY_NOT_READY = "요약 준비 중 — 오늘 수집이 끝나면 계산됩니다";

function readScreenSummary<T>(db: DB, key: ScreenSummaryKey): { data: T; computedAt: string } | null {
  if (!tableExists(db, "screen_summary")) return null;
  const row = db.prepare("SELECT computed_at, payload FROM screen_summary WHERE key = ?").get(key) as
    | { computed_at: string; payload: string }
    | undefined;
  return row ? { data: JSON.parse(row.payload) as T, computedAt: row.computed_at } : null;
}

function summaryResult<T>(key: ScreenSummaryKey): DbResult<T> {
  const res = withDb((db) => readScreenSummary<T>(db, key));
  if (!res.ok) return res;
  return res.data ? { ok: true, data: res.data.data } : { ok: false, reason: SCREEN_SUMMARY_NOT_READY };
}

export interface DbStatusSummary {
  days: { d: string; n: number }[];
  distinctKeywords: number;
  seeds: string[];
}

export function computeDbStatus(db: DB): DbStatusSummary {
  const days = db
    .prepare(
      "SELECT snapshot_date AS d, COUNT(*) AS n FROM keyword_daily GROUP BY snapshot_date ORDER BY snapshot_date",
    )
    .all() as { d: string; n: number }[];
  const distinct = db
    .prepare("SELECT COUNT(DISTINCT keyword) AS n FROM keyword_daily")
    .get() as { n: number };
  const seeds = db
    .prepare(
      "SELECT DISTINCT seed FROM keyword_daily WHERE snapshot_date=(SELECT MAX(snapshot_date) FROM keyword_daily)",
    )
    .all() as { seed: string }[];
  return { days, distinctKeywords: distinct.n, seeds: seeds.map((s) => s.seed) };
}

export function dbStatus():
  | { exists: false; path: string; reason?: string }
  | ({ exists: true; path: string; computedAt: string } & DbStatusSummary) {
  const db = open();
  if (!db)
    return { exists: false, path: DB_PATH, reason: `저장소 파일이 없습니다 — ${DB_PATH}` };
  try {
    const summary = readScreenSummary<DbStatusSummary>(db, "dbStatus");
    if (!summary) return { exists: false, path: DB_PATH, reason: SCREEN_SUMMARY_NOT_READY };
    return { exists: true, path: DB_PATH, computedAt: summary.computedAt, ...summary.data };
  } catch (e) {
    // 🔴 스키마가 어긋났는데 "적재 없음"으로 보이면 원인을 못 찾는다 — 사유를 올린다
    return { exists: false, path: DB_PATH, reason: reasonFor(e) };
  } finally {
    db.close();
  }
}

export interface SourcingFilter {
  minVolume: number;
  depthMin: number;
  depthMax: number;
  commercialOnly: boolean;
  seed?: string;
  /** 키워드 부분일치 검색어 — 있으면 프리셋 조건보다 우선해 넓게 찾는다 */
  q?: string;
  limit: number;
}

/**
 * 소싱 후보 조회.
 * 기본 필터는 SOURCING.md §2.2.1 의 **교정된** 신호다 —
 * 광고 깊이 0 은 기회가 아니라 비상업 키워드이므로 제외한다.
 */
export function sourcingCandidates(
  f: SourcingFilter,
): DbResult<(KeywordDaily & { gap_score: number })[]> {
  return withDb((db) => {
    // 🔴 직접 검색(q)일 때는 프리셋의 깊이·검색량 조건을 걸지 않는다 —
    //    사용자가 이름으로 찾는 키워드가 필터에 걸려 "없음"으로 보이면 검색이 아니다.
    const searching = Boolean(f.q?.trim());
    const where = searching
      ? ["snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)", "keyword LIKE @q"]
      : [
          "snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)",
          "total_qc >= @minVolume",
          "pl_avg_depth BETWEEN @depthMin AND @depthMax",
        ];
    // ⚠️ SQL 에 없는 named 파라미터·boolean 을 넘기지 않는다 — 명시적으로만 바인딩한다
    const params: Record<string, string | number> = searching
      ? { q: `%${f.q!.trim().replace(/\s+/g, "%")}%`, limit: f.limit }
      : {
          minVolume: f.minVolume,
          depthMin: f.depthMin,
          depthMax: f.depthMax,
          limit: f.limit,
        };
    if (!searching && f.commercialOnly) where.push("(mobile_clk > 0 OR pc_clk > 0)");
    if (!searching && f.seed) {
      // 소주제 필터 = 재배정(topic_seed) 우선 — "말랑이키링"은 발굴 시드가 무엇이든 키링에 뜬다
      where.push(`${topicSeedExpr(db, "keyword_daily")} = @seed`);
      params.seed = f.seed;
    }
    return db
      .prepare(
        `SELECT keyword, total_qc, pc_qc, mobile_qc, comp_idx, pl_avg_depth,
                ${topicSeedExpr(db, "keyword_daily")} AS seed,
                mobile_clk, pc_clk,
                CAST(total_qc AS REAL) / NULLIF(pl_avg_depth, 0) AS gap_score
         FROM keyword_daily
         WHERE ${where.join(" AND ")}
         ORDER BY gap_score DESC
         LIMIT @limit`,
      )
      .all(params) as unknown as (KeywordDaily & { gap_score: number })[];
  });
}

/**
 * 워치리스트 2단 게이트 통과분 + 공급·매입가 + 손익분기가.
 *
 * 손익분기가 = (중앙 매입가 + 셀러부담 배송비) / (1 - 실효수수료)
 * 판매가는 도매꾹이 최소재판매가를 준 10% 에만 존재한다 — 없으면 null 로 두고
 * 추정하지 않는다(SOURCING §2.8.6).
 */
export interface SupplyRow {
  keyword: string;
  base_qc: number;
  supply_count: number;
  min_cost: number;
  median_cost: number;
  ship_fee: number | null;
  ship_bearer: string | null;
  resale_min: number | null;
  /** watchlist 판정 — starred(사용자 확정)는 confirmed처럼 카드에 오른다 */
  watch_status?: string;
  gate_note: string;
  snapshot_date: string;
  /** 가격비교 사이트에서 잰 대표 시장가(절사 중앙값). 미수집이면 null */
  market_median: number | null;
  market_p25: number | null;
  market_n: number | null;
  /** 이 시장가를 어느 스냅샷에서 가져왔는지 — "언제 값인가"를 화면이 말할 수 있게 */
  market_date: string | null;
  market_source: string | null;
  /** 어느 도매 시장의 행인가: supply(위탁) | dome(사입) */
  supply_market: string;
  /** 이 키워드를 발굴한 소주제(시드) — 카테고리 필터·소주제 칩의 근거. 직접 추가 키워드는 null */
  seed: string | null;
}

/**
 * 워치리스트 confirmed × 최신 공급 × **키워드별 최신** 쇼핑 검색 시장가.
 *
 * 🔴 시장가 조인은 반드시 **키워드별 최신**이어야 한다. 전역 MAX(snapshot_date) 로 걸면
 *    라이브 조회 1건이 새 날짜를 만드는 순간 나머지 39건의 시장가가 전부 NULL 이 된다
 *    (적대 검수 B-1). 키워드별 최신 스냅샷과 출처 우선순위를 함께 적용한다.
 * 🔴 supply_daily 는 market('supply'|'dome') 별로 행이 있어 키워드당 2행이 나올 수 있다.
 *    그대로 두면 React key 중복 + 매입가가 실행마다 달라진다(적대 검수 B-8).
 *    위탁(supply)을 우선하고 없으면 사입(dome)을 쓰되 어느 쪽인지 라벨로 남긴다.
 */
/** 키워드별 최신 경쟁 강도 — 추천 카드의 "왜 이 상품인가" 근거 줄(설계 C7)이 읽는다. */
export function latestCompetition(): DbResult<Record<string, { value: number; note: string }>> {
  return withDb((db) => {
    if (!tableExists(db, "signal_daily")) return {};
    const rows = db
      .prepare(
        `SELECT keyword, value, note FROM (
           SELECT s.*, ROW_NUMBER() OVER (PARTITION BY keyword ORDER BY date DESC) AS rn
           FROM signal_daily s WHERE kind='competition'
         ) WHERE rn = 1`,
      )
      .all() as unknown as { keyword: string; value: number; note: string }[];
    const out: Record<string, { value: number; note: string }> = {};
    for (const row of rows) out[row.keyword] = { value: row.value, note: row.note };
    return out;
  });
}

/**
 * 핫한 주제 TOP — 최신 스냅샷의 후보를 seed(쿠팝 공식 카테고리)로 묶은 집계(설계 D10).
 * 주제=LLM 군집이 아니라 사람이 아는 공식 카테고리 구조라 새 인프라가 필요 없다.
 */
export function topicStats(): DbResult<
  { seed: string; candidates: number; totalQc: number; trendPct: number | null }[]
> {
  return withDb((db) => {
    if (!tableExists(db, "watchlist") || !tableExists(db, "keyword_daily")) return [];
    // 스냅샷 2개 — 최신과 직전. 하나뿐이면 추세는 null(모름)로 둔다.
    const snaps = db
      .prepare(
        `SELECT DISTINCT snapshot_date FROM keyword_daily ORDER BY snapshot_date DESC LIMIT 2`,
      )
      .all() as unknown as { snapshot_date: string }[];
    if (snaps.length === 0) return [];
    const latestDate = snaps[0].snapshot_date;
    const prevDate = snaps[1]?.snapshot_date ?? null;
    const statuses = "('candidate','confirmed','starred')";
    const rows = db
      .prepare(
        `SELECT w.seed AS seed, COUNT(*) AS candidates, SUM(k.total_qc) AS total_qc
         FROM watchlist w JOIN keyword_daily k
           ON k.keyword=w.keyword AND k.snapshot_date=@latest
         WHERE w.active=1 AND w.status IN ${statuses}
         GROUP BY w.seed ORDER BY total_qc DESC`,
      )
      .all({ latest: latestDate }) as unknown as {
      seed: string;
      candidates: number;
      total_qc: number;
    }[];
    const prevRows = prevDate
      ? (db
          .prepare(
            `SELECT COALESCE(NULLIF(w.seed,''),'미지정') AS seed, SUM(k.total_qc) AS total_qc
             FROM watchlist w JOIN keyword_daily k
               ON k.keyword=w.keyword AND k.snapshot_date=@prev
             WHERE w.active=1 AND w.status IN ${statuses}
             GROUP BY w.seed`,
          )
          .all({ prev: prevDate }) as unknown as { seed: string; total_qc: number }[])
      : [];
    const prevMap = new Map(prevRows.map((row) => [row.seed || "미지정", row.total_qc]));
    return rows.map((row) => {
      const key = row.seed || "미지정";
      const prev = prevMap.get(key);
      return {
        seed: key,
        candidates: row.candidates,
        totalQc: row.total_qc ?? 0,
        trendPct: prev != null && prev > 0 ? ((row.total_qc - prev) / prev) * 100 : null,
      };
    });
  });
}

/** 주제 안의 세부 키워드 — 2단 드릴다운 화면이 읽는다(설계 D11). */
export interface TopicKeywordRow {
  keyword: string;
  status: string | null;
  gate_note: string | null;
  baseQc: number;
  compIdx: string;
  depth: number;
  /** 최근 스냅샷들의 월 노출수 — 스파크라인 재료 */
  series: number[];
}

export function topicKeywords(seed: string): DbResult<TopicKeywordRow[]> {
  return withDb((db) => {
    if (!tableExists(db, "watchlist") || !tableExists(db, "keyword_daily")) return [];
    const latestDate = (
      db
        .prepare("SELECT MAX(snapshot_date) AS d FROM keyword_daily")
        .get() as { d: string | null }
    ).d;
    if (!latestDate) return [];
    // 소주제 판정 = 재배정 우선, 없으면 발굴 시드(watchlist.seed) — '미지정' 라벨 유지
    const wTopic = columnExists(db, "keyword_category", "topic_seed")
      ? `COALESCE(NULLIF((SELECT tc.topic_seed FROM keyword_category tc WHERE tc.keyword = w.keyword), ''), NULLIF(w.seed,''), '미지정')`
      : `COALESCE(NULLIF(w.seed,''),'미지정')`;
    const kwRows = db
      .prepare(
        `SELECT w.keyword, w.status, w.gate_note,
                k.total_qc AS base_qc, k.comp_idx, k.pl_avg_depth
         FROM watchlist w JOIN keyword_daily k
           ON k.keyword=w.keyword AND k.snapshot_date=@latest
         WHERE ${wTopic} = @seed
           AND w.active = 1 AND w.status IN ('candidate','confirmed','starred')
         ORDER BY k.total_qc DESC LIMIT 60`,
      )
      .all({ seed, latest: latestDate }) as unknown as {
      keyword: string;
      status: string | null;
      gate_note: string | null;
      base_qc: number;
      comp_idx: string;
      pl_avg_depth: number;
    }[];

    const seriesRows = db
      .prepare(
        `SELECT kd.keyword, kd.snapshot_date, kd.total_qc
         FROM keyword_daily kd
         JOIN watchlist w ON w.keyword = kd.keyword
         WHERE ${wTopic} = @seed
         ORDER BY kd.snapshot_date ASC`,
      )
      .all({ seed }) as unknown as { keyword: string; snapshot_date: string; total_qc: number }[];
    const seriesMap = new Map<string, number[]>();
    for (const row of seriesRows) {
      const list = seriesMap.get(row.keyword) ?? [];
      list.push(row.total_qc);
      seriesMap.set(row.keyword, list);
    }

    return kwRows.map((row) => ({
      keyword: row.keyword,
      status: row.status,
      gate_note: row.gate_note,
      baseQc: row.base_qc,
      compIdx: row.comp_idx,
      depth: row.pl_avg_depth,
      series: seriesMap.get(row.keyword) ?? [],
    }));
  });
}

/** 내 확정(starred) 포트폴리오 — 주제 분포와 집중도 경고(설계 E3). */
export function starredPortfolio(): DbResult<{ topic: string; n: number }[]> {
  return withDb((db) => {
    if (!tableExists(db, "watchlist")) return [];
    return db
      .prepare(
        `SELECT COALESCE(NULLIF(seed,''),'미지정') AS topic, COUNT(*) AS n
         FROM watchlist WHERE status='starred' GROUP BY 1 ORDER BY n DESC`,
      )
      .all() as unknown as { topic: string; n: number }[];
  });
}

export function confirmedSupply(limit = 60): DbResult<SupplyRow[]> {  return withDb((db) => {
    // market_price 는 선택 테이블 — 없다고 "공급 데이터 없음"이라는 거짓 사유를 띄우지 않는다
    const hasMarket = tableExists(db, "market_price");
    const marketCols = hasMarket
      ? `m.median AS market_median, m.p25 AS market_p25, m.sample_n AS market_n,
         m.snapshot_date AS market_date, m.source AS market_source`
      : `NULL AS market_median, NULL AS market_p25, NULL AS market_n, NULL AS market_date,
         NULL AS market_source`;
    const marketJoin = hasMarket
      ? `LEFT JOIN (
           SELECT * FROM (
             SELECT mp.*, ROW_NUMBER() OVER (
               PARTITION BY keyword
               ORDER BY snapshot_date DESC,
                        CASE source WHEN 'brightdata_naver' THEN 0 WHEN 'serpapi_naver' THEN 1
                                    WHEN 'danawa_live' THEN 2 WHEN 'naver_shopping' THEN 3
                                    WHEN 'danawa' THEN 4 ELSE 5 END
             ) AS rn
             FROM market_price mp
             WHERE source IN ('brightdata_naver','serpapi_naver','danawa_live','naver_shopping','danawa','enuri')
           ) WHERE rn=1
         ) m ON m.keyword=ls.keyword`
      : "";

    return db
      .prepare(
        `WITH ls AS (
           SELECT * FROM (
             SELECT s.*, ROW_NUMBER() OVER (
                      PARTITION BY s.keyword
                      ORDER BY CASE s.market WHEN 'supply' THEN 0 ELSE 1 END
                    ) AS rn
             FROM supply_daily s
             WHERE s.snapshot_date = (SELECT MAX(snapshot_date) FROM supply_daily)
               AND s.min_cost > 0
           ) WHERE rn = 1
         )
         SELECT ls.keyword, w.base_qc, ls.supply_count, ls.min_cost, ls.median_cost,
                ls.ship_fee, ls.ship_bearer, ls.resale_min, w.gate_note, ls.snapshot_date,
                ls.market AS supply_market, w.status AS watch_status,
                ${topicSeedExpr(db, "kd")} AS seed,
                ${marketCols}
         FROM ls
         JOIN watchlist w ON w.keyword = ls.keyword
           AND w.status IN ('confirmed','starred')
         LEFT JOIN (
           SELECT keyword, seed FROM keyword_daily
           WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)
         ) kd ON kd.keyword = ls.keyword
         ${marketJoin}
         ${
           /* 비상품·소싱 부적합은 공급건수가 있어도 소싱 카드에 올리지 않는다.
              분류 테이블/컬럼이 아직 없으면 필터를 아예 생략 — 리포트를 죽이지 않는다. */
           (() => {
             const gate = unfitExists(db, "ls.keyword");
             return gate ? `WHERE ${gate}` : "";
           })()
         }
         ORDER BY w.base_qc DESC
         LIMIT @limit`,
      )
      .all({ limit }) as unknown as SupplyRow[];
  });
}

/**
 * 2단 게이트 집계 — 무엇이 왜 걸러졌는지 화면에 그대로 보여준다.
 *
 * 🔴 B-2 와 같은 병: 예전에는 어떤 실패든 null 을 돌려 화면이 "저장소를 열지 못했습니다"라는
 *    **틀린 사유**를 띄웠다(실제로는 watchlist 테이블만 없는 상태였다). 사유를 그대로 올린다.
 */
export function gateSummary(): DbResult<{
  counts: Record<string, number>;
  rejected: { keyword: string; base_qc: number; gate_note: string }[];
  supplyDays: number;
}> {
  return withDb((db) => {
    if (!tableExists(db, "watchlist")) {
      // 워치리스트가 아직 없다 — 실패가 아니라 "선별 전"이다. 0으로 두고 화면이 안내한다.
      return { counts: {}, rejected: [], supplyDays: 0 };
    }
    const rows = db
      .prepare("SELECT COALESCE(status,'candidate') AS status, COUNT(*) AS n FROM watchlist GROUP BY 1")
      .all() as { status: string; n: number }[];
    const rejected = db
      .prepare(
        `SELECT keyword, base_qc, gate_note FROM watchlist
         WHERE status='rejected' ORDER BY base_qc DESC LIMIT 6`,
      )
      .all() as { keyword: string; base_qc: number; gate_note: string }[];
    // supply_daily 가 아직 없다고 게이트 요약 전체를 null 로 돌려주면 화면이
    // "저장소를 열지 못했습니다"라는 **틀린 사유**를 띄운다(실측 2026-08-03). 0일로 둔다.
    const supplyDays = tableExists(db, "supply_daily")
      ? (db
          .prepare("SELECT COUNT(DISTINCT snapshot_date) AS n FROM supply_daily")
          .get() as { n: number })
      : { n: 0 };
    return {
      counts: Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>,
      rejected,
      supplyDays: supplyDays.n,
    };
  });
}

/** supply_daily 한 행 — `SELECT *` 를 SupplyRow 로 캐스팅하면 없는 필드를
 *  있다고 주장하게 된다(base_qc·market_median 등은 조인으로만 생긴다). 실제 컬럼만 담는다. */
export interface SupplyDailyRow {
  snapshot_date: string;
  keyword: string;
  market: string;
  supply_count: number;
  min_cost: number;
  median_cost: number;
  top_item_no: string | null;
  resale_min: number | null;
  ship_fee: number | null;
  ship_bearer: string | null;
}

export interface KeywordDetail {
  latest: KeywordDaily & { pc_ctr: number; mobile_ctr: number };
  history: { snapshot_date: string; total_qc: number; pl_avg_depth: number }[];
  supply: SupplyDailyRow | undefined;
  supplyHistory: {
    snapshot_date: string;
    supply_count: number;
    min_cost: number;
    median_cost: number;
  }[];
  market: {
    source: string;
    sample_n: number;
    median: number;
    p25: number;
    p75: number;
    low: number;
    high: number;
    snapshot_date: string;
  }[];
  siblings: { keyword: string; total_qc: number; pl_avg_depth: number; comp_idx: string }[];
  watch: { status: string; gate_note: string; added_date: string } | undefined;
}

/**
 * 키워드 1개의 전체 지형 — 상세 페이지용. 없는 것은 null 로 두고 지어내지 않는다.
 *
 * 🔴 반환이 `DbResult<KeywordDetail | null>` 인 이유: 예전에는 어떤 실패든 null 을 돌려
 *    호출부가 notFound() 를 띄웠다 — **schema drift 가 404 로 둔갑**해 원인을 못 찾는다
 *    (적대 검수 B-15). data === null 은 "keyword_daily 에 그 키워드가 없다" 하나뿐이고,
 *    나머지 실패는 ok:false + 사유로 화면에 뜬다.
 */
export function keywordDetail(keyword: string): DbResult<KeywordDetail | null> {
  return withDb((db) => {
    const latest = db
      .prepare(
        `SELECT * FROM keyword_daily WHERE keyword=?
         ORDER BY snapshot_date DESC LIMIT 1`,
      )
      .get(keyword) as (KeywordDaily & { pc_ctr: number; mobile_ctr: number }) | undefined;
    if (!latest) return null;

    const history = db
      .prepare(
        `SELECT snapshot_date, total_qc, pl_avg_depth FROM keyword_daily
         WHERE keyword=? ORDER BY snapshot_date`,
      )
      .all(keyword) as { snapshot_date: string; total_qc: number; pl_avg_depth: number }[];

    // 🔴 공급·시장가·워치리스트는 **선택** 테이블이다. 하나가 없다고 전체를 null 로
    //    돌려주면 호출부가 notFound() 를 띄워 **수요 데이터가 멀쩡한 키워드가 404 로 사라진다**
    //    (실측 2026-08-03: 신규 DB 에서 상세 페이지 전체가 404). 없으면 그 칸만 비운다.
    const hasSupply = tableExists(db, "supply_daily");
    const hasMarket = tableExists(db, "market_price");
    const hasWatch = tableExists(db, "watchlist");

    // 위탁(supply) 우선 · 없으면 사입(dome). 화면은 supply.market 으로 어느 쪽인지 밝힌다.
    const supply = hasSupply
      ? (db
          .prepare(
            `SELECT snapshot_date, keyword, market, supply_count, min_cost, median_cost,
                    top_item_no, resale_min, ship_fee, ship_bearer
             FROM supply_daily WHERE keyword=?
             ORDER BY snapshot_date DESC, CASE market WHEN 'supply' THEN 0 ELSE 1 END
             LIMIT 1`,
          )
          .get(keyword) as SupplyDailyRow | undefined)
      : undefined;

    const supplyHistory = hasSupply
      ? (db
          .prepare(
            `SELECT snapshot_date, supply_count, min_cost, median_cost FROM supply_daily
             WHERE keyword=? ORDER BY snapshot_date`,
          )
          .all(keyword) as {
          snapshot_date: string;
          supply_count: number;
          min_cost: number;
          median_cost: number;
        }[])
      : [];

    const market: {
      source: string;
      sample_n: number;
      median: number;
      p25: number;
      p75: number;
      low: number;
      high: number;
      snapshot_date: string;
    }[] = hasMarket
      ? (db
          .prepare(
            `SELECT source, sample_n, median, p25, p75, low, high, snapshot_date
             FROM market_price WHERE keyword=?
             ORDER BY snapshot_date DESC, source`,
          )
          .all(keyword) as typeof market)
      : [];

    // 같은 시드에서 나온 형제 키워드 — "비슷한 상품"의 실데이터 근사
    const siblings = db
      .prepare(
        `SELECT keyword, total_qc, pl_avg_depth, comp_idx FROM keyword_daily
         WHERE seed = ? AND keyword <> ?
           AND snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)
         ORDER BY total_qc DESC LIMIT 24`,
      )
      .all(latest.seed, keyword) as {
      keyword: string;
      total_qc: number;
      pl_avg_depth: number;
      comp_idx: string;
    }[];

    const watch = hasWatch
      ? (db
          .prepare("SELECT status, gate_note, added_date FROM watchlist WHERE keyword=?")
          .get(keyword) as
          | { status: string; gate_note: string; added_date: string }
          | undefined)
      : undefined;

    return { latest, history, supply, supplyHistory, market, siblings, watch };
  });
}

/** 수집 실행 이력 — 조용한 실패를 화면에 드러낸다(CLAUDE.md §2.6). */
export function collectRuns(limit = 5) {
  const db = open();
  if (!db) return [];
  try {
    return db
      .prepare(
        `SELECT run_id, tier, snapshot_date, seeds_total, seeds_ok, seeds_failed,
                rows_written, finished_at
         FROM collect_run ORDER BY run_id DESC LIMIT ?`,
      )
      .all(limit) as {
      run_id: number;
      tier: string;
      snapshot_date: string;
      seeds_total: number;
      seeds_ok: number;
      seeds_failed: number;
      rows_written: number;
      finished_at: string | null;
    }[];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 카테고리 리포트 — 키워드 10만개를 사람이 읽을 수 있는 단위로 접는다.
// ─────────────────────────────────────────────────────────────────────────

export interface CategoryNode {
  name: string;
  /** 이 분류에 속한 키워드 수 [실측] */
  keywords: number;
  /** 월간검색수 합 [실측 합산] */
  totalQc: number;
  /** watchlist status='confirmed' 수 [실측] */
  confirmed: number;
  /** 평균 광고 깊이 [계산] */
  avgDepth: number;
  /** 동일상품으로 확인된 상품 매칭 건수. 키워드 마진이 아니라 상품 검증 커버리지다. */
  matched: number | null;
  /** 🔴 유력 후보 = confirmed AND is_product≠0 [실측 카운트] — 카드의 주인공 숫자 */
  strong: number;
  /** 광고 깊이 5~7(포화 전) 키워드 수 [실측 카운트] */
  room: number;
}

export interface CategoryGroup extends CategoryNode {
  cat2: CategoryNode[];
  /** 검색량 상위 5 — 이 분류가 무엇인지 한눈에 알려주는 대표 키워드 */
  top: { keyword: string; total_qc: number }[];
}

export interface CategoryReport {
  snapshotDate: string | null;
  groups: CategoryGroup[];
  /** 리포트에 실제로 들어간 키워드 수(범위 필터 통과분) */
  inScope: number;
  /** 분류가 붙은 키워드 수 — 전체 */
  classified: number;
  /** 최신 스냅샷의 전체 키워드 수 */
  totalKeywords: number;
  /** 범위 안에서 소속을 정한 출처별 건수 — 쿠팡 판정 / 수집 계보(keywordLineageSql) */
  bySource: Record<string, number>;
  /** product_match 를 못 읽은 사유. null 이면 matched 수치가 유효하다 */
  matchReason: string | null;
}

const NO_CAT2 = "(중분류 없음)";

/**
 * 🔴 리포트 범위 — SOURCING §2.2.1 **교정 신호**. `sourcingCandidates` 의 기본 프리셋과
 *    같은 조건이고, 화면에는 `REPORT_SCOPE_LABEL` 로 반드시 표기한다.
 *
 * 왜 전수가 아닌가(실측 2026-08-03):
 *   ① 성능 — 분류 380,986개 × 스냅샷 386,650행을 매 요청 조인하면 **집계 24초 ·
 *      대표키워드 64초**가 걸려 화면이 사실상 열리지 않는다. 필터를 걸면 대상이
 *      16,683행으로 줄어 1.9초(cold) / 0.09초(warm)다.
 *   ② 의미 — 광고 깊이 0·검색량 0 키워드는 이미 반증된 신호다(SOURCING §2.2.1).
 *      집계에 넣으면 카드 숫자가 팔 수 없는 키워드로 부풀려진다.
 * 카테고리 상세(`categoryKeywords`)도 **같은 범위**를 쓴다 — 카드와 목록이 어긋나면 안 된다.
 */
export const REPORT_SCOPE_LABEL = `월 ${KEYWORD_POLICY.intakeMinMonthlyQc.toLocaleString("ko-KR")}회 이상 · 광고 클릭이 있는 탐색 키워드`;
const SCOPE_SQL = `k.total_qc >= ${KEYWORD_POLICY.intakeMinMonthlyQc} AND (k.pc_clk > 0 OR k.mobile_clk > 0)`;

/**
 * 상위 × 중위 집계 + 대표 키워드. 소속은 keywordLineageSql(쿠팡 판정 → 수집 계보) — 목록(categoryKeywords)과 같은 식이라
 * 카드 숫자와 목록 수가 어긋나지 않는다. 계보가 없는 키워드(사용자 추가 시드, 예측 전)는 카드에 들어가지 않는다.
 */
export function categoryReport(): DbResult<CategoryReport> {
  return summaryResult<CategoryReport>("categoryReport");
}

export function computeCategoryReport(db: DB): CategoryReport {
  const snap = latestSnapshot(db);
  const hasWatch = tableExists(db, "watchlist");
  const watchJoin = hasWatch ? "LEFT JOIN watchlist w ON w.keyword = k.keyword" : "";
  const confirmedExpr = hasWatch ? "w.status='confirmed'" : "0";
  const lin = keywordLineageSql(db, "k");

  // ⚠️ 반드시 keyword_daily 를 주 테이블로 둔다 — idx_date_qc(snapshot_date,total_qc)
  //    범위 스캔 후 keyword_category·계보 표 PK 를 찍는 순서라야 빠르다(실측: 반대 순서 24초).
  //    keyword_category 는 비상품 필터(is_product·sourcing_fit)에만 쓴다 — 소속은 계보 식이 정한다.
  const agg = db
    .prepare(
      `SELECT ${lin.top} AS c1,
              COALESCE(NULLIF(TRIM(${lin.mid}),''), @nocat2) AS c2,
              COUNT(*) AS n,
              SUM(COALESCE(k.total_qc,0)) AS qc,
              SUM(CASE WHEN ${confirmedExpr} THEN 1 ELSE 0 END) AS confirmed,
              SUM(CASE WHEN ${confirmedExpr} AND COALESCE(c.is_product,1) <> 0
                       THEN 1 ELSE 0 END) AS strong,
              SUM(CASE WHEN k.pl_avg_depth BETWEEN 5 AND 7 THEN 1 ELSE 0 END) AS room,
              AVG(COALESCE(k.pl_avg_depth,0)) AS depth
       FROM keyword_daily k
       LEFT JOIN keyword_category c ON c.keyword = k.keyword
       ${lin.joins}
       ${watchJoin}
       WHERE k.snapshot_date = @snap AND ${SCOPE_SQL}
         AND ${lin.top} IS NOT NULL${productFilter(db, "c")}
       GROUP BY 1, 2`,
    )
    .all({ snap, nocat2: NO_CAT2 }) as {
    c1: string;
    c2: string;
    n: number;
    qc: number;
    confirmed: number;
    strong: number;
    room: number;
    depth: number;
  }[];

  const tops = db
    .prepare(
      `SELECT c1, keyword, total_qc FROM (
         SELECT ${lin.top} AS c1, k.keyword AS keyword, k.total_qc AS total_qc,
                ROW_NUMBER() OVER (PARTITION BY ${lin.top} ORDER BY k.total_qc DESC) AS rn
         FROM keyword_daily k
         LEFT JOIN keyword_category c ON c.keyword = k.keyword
         ${lin.joins}
         WHERE k.snapshot_date = @snap AND ${SCOPE_SQL}
           AND ${lin.top} IS NOT NULL${productFilter(db, "c")}
       ) WHERE rn <= 5`,
    )
    .all({ snap }) as { c1: string; keyword: string; total_qc: number }[];

  // product_match 는 다른 수집 주기라 없을 수 있다 — 없으면 리포트를 죽이지 않고
  // 그 칸만 null 로 두고 사유를 함께 올린다.
  let matchReason: string | null = MISSING_TABLE_HINT.product_match;
  const matchMap = new Map<string, number>();
  if (tableExists(db, "product_match")) {
    try {
      // 소속은 카드와 같은 계보 식 — 계보는 최신 스냅샷의 발굴 시드에서 읽으므로 그 스냅샷에 있는 키워드만 센다.
      const rows = db
        .prepare(
          `SELECT ${lin.top} AS c1,
                  COALESCE(NULLIF(TRIM(${lin.mid}),''), @nocat2) AS c2,
                  COUNT(*) AS n
           FROM product_match pm
           JOIN keyword_daily k ON k.keyword = pm.keyword AND k.snapshot_date = @snap
           ${lin.joins}
           WHERE pm.verdict = 'matched' AND ${lin.top} IS NOT NULL
           GROUP BY 1, 2`,
        )
        .all({ snap, nocat2: NO_CAT2 }) as { c1: string; c2: string; n: number }[];
      for (const r of rows) matchMap.set(`${r.c1}\u001F${r.c2}`, r.n);
      matchReason = null;
    } catch (e) {
      matchReason = reasonFor(e);
    }
  }

  const byCat1 = new Map<string, CategoryGroup>();
  for (const r of agg) {
    const g: CategoryGroup = byCat1.get(r.c1) ?? {
      name: r.c1,
      keywords: 0,
      totalQc: 0,
      confirmed: 0,
      avgDepth: 0,
      matched: matchReason ? null : 0,
      strong: 0,
      room: 0,
      cat2: [],
      top: [],
    };
    const m = matchMap.get(`${r.c1}\u001F${r.c2}`) ?? 0;
    g.cat2.push({
      name: r.c2,
      keywords: r.n,
      totalQc: r.qc,
      confirmed: r.confirmed,
      avgDepth: r.depth,
      matched: matchReason ? null : m,
      strong: r.strong,
      room: r.room,
    });
    g.keywords += r.n;
    g.totalQc += r.qc;
    g.confirmed += r.confirmed;
    g.strong += r.strong;
    g.room += r.room;
    // 가중평균 — 키워드 수로 가중해야 중분류 크기가 반영된다
    g.avgDepth += r.depth * r.n;
    if (!matchReason) g.matched = (g.matched ?? 0) + m;
    byCat1.set(r.c1, g);
  }
  for (const g of byCat1.values()) {
    g.avgDepth = g.keywords > 0 ? g.avgDepth / g.keywords : 0;
    g.cat2.sort((a, b) => b.strong - a.strong || b.totalQc - a.totalQc);
    g.top = tops
      .filter((t) => t.c1 === g.name)
      .map((t) => ({ keyword: t.keyword, total_qc: t.total_qc }));
  }

  const classified = (
    db.prepare("SELECT COUNT(*) AS n FROM keyword_category").get() as { n: number }
  ).n;
  const totalKeywords = (
    db
      .prepare("SELECT COUNT(*) AS n FROM keyword_daily WHERE snapshot_date=?")
      .get(snap) as { n: number }
  ).n;
  // 출처는 **화면에 오른 키워드 기준**으로 센다 — 전수 스캔(380k)을 피하면서
  // "지금 보고 있는 소속이 쿠팡 판정인지 수집 계보인지"에 답한다.
  const srcRows = db
    .prepare(
      `SELECT ${lin.source} AS s, COUNT(*) AS n
       FROM keyword_daily k
       LEFT JOIN keyword_category c ON c.keyword = k.keyword
       ${lin.joins}
       WHERE k.snapshot_date = @snap AND ${SCOPE_SQL}
         AND ${lin.top} IS NOT NULL${productFilter(db, "c")}
       GROUP BY 1`,
    )
    .all({ snap }) as { s: "coupang-predict" | "seed"; n: number }[];

  // 🔴 정렬도 기회 강도 순 — 검색량 큰 순은 "팔 수 있나"와 무관하다(대표님 2026-08-03).
  //    유력 후보 → 매칭 기회 → 검색량 순으로 tie-break.
  const groups = [...byCat1.values()].sort(
    (a, b) =>
      b.strong - a.strong || (b.matched ?? 0) - (a.matched ?? 0) || b.totalQc - a.totalQc,
  );

  return {
    snapshotDate: snap,
    groups,
    inScope: groups.reduce((n, g) => n + g.keywords, 0),
    classified,
    totalKeywords,
    bySource: Object.fromEntries(srcRows.map((r) => [LINEAGE_SOURCE_LABEL[r.s], r.n])),
    matchReason,
  };
}

export interface CategoryKeywordRow {
  keyword: string;
  /** 중위 — keywordLineageSql(쿠팡 판정 → 수집 계보). 목록의 구역이자 표의 중위 칸 */
  cat2: string | null;
  /** 소속 경로 전체 — 쿠팡 판정 경로 또는 발굴 시드의 큐레이션 경로 */
  cat_path: string | null;
  /** 소속 출처 */
  source: "coupang-predict" | "seed";
  total_qc: number;
  pl_avg_depth: number;
  comp_idx: string;
  status: string | null;
  gate_note: string | null;
  /** 동일상품으로 확인된 상품 수. 키워드 자체의 마진은 계산하지 않는다. */
  match_n: number | null;
}

export interface KeywordScoreRow {
  score: number;
  coverage: number;
  verdict: string | null;
  reason: string | null;
  top: string | null;
  mid: string | null;
  supplyCount: number | null;
  legalBlocked: boolean;
  blockedReason: string | null;
  /** 쿠팡 예측 카테고리가 켜진 큐레이션 밖이거나 제외 하위 — 추천과 같은 규칙으로 제외 */
  scopeBlocked: boolean;
  scopeReason: string | null;
}

/**
 * 저장된 채점 결과(keyword_score) 조회 — **화면은 점수를 다시 계산하지 않는다**(2026-09-22).
 * 카테고리 화면이 오늘 추천·키워드 검색과 **같은 열**(공급·근거·점수·판정)을 보여주려면 같은 저장분을 읽어야 한다.
 * 표가 없거나(수집 전) 해당 스냅샷 채점이 없으면 빈 map 을 주고, 화면은 그 칸을 "모름(—)"으로 둔다.
 */
export function keywordScores(keywords: string[]): DbResult<Record<string, KeywordScoreRow>> {
  return withDb((db) => {
    if (keywords.length === 0 || !tableExists(db, "keyword_score")) return {};
    const snap = (db.prepare("SELECT MAX(snapshot_date) AS d FROM keyword_score").get() as { d?: string } | undefined)?.d;
    if (!snap) return {};
    const out: Record<string, KeywordScoreRow> = {};
    // scope_* 는 카테고리 판정(2026-09-23)이 더한 열이다 — 그 전 DB 에는 없으므로 열이 있을 때만 읽는다.
    const hasScope = (db.prepare("PRAGMA table_info(keyword_score)").all() as { name: string }[]).some(
      (column) => column.name === "scope_blocked",
    );
    const read = db.prepare(
      `SELECT keyword, score, coverage, verdict_screen, reason_screen, top_category, mid_category,
              supply_count, legal_blocked, blocked_reason,
              ${hasScope ? "scope_blocked, scope_reason" : "0 AS scope_blocked, NULL AS scope_reason"}
         FROM keyword_score WHERE snapshot_date = ? AND keyword = ?`,
    );
    for (const keyword of keywords) {
      const row = read.get(snap, keyword) as
        | {
            score: number; coverage: number; verdict_screen: string | null; reason_screen: string | null;
            top_category: string | null; mid_category: string | null; supply_count: number | null;
            legal_blocked: number; blocked_reason: string | null;
            scope_blocked: number; scope_reason: string | null;
          }
        | undefined;
      if (!row) continue;
      out[keyword] = {
        score: row.score,
        coverage: row.coverage,
        verdict: row.verdict_screen,
        reason: row.reason_screen,
        top: row.top_category,
        mid: row.mid_category,
        supplyCount: row.supply_count,
        legalBlocked: row.legal_blocked === 1,
        blockedReason: row.blocked_reason,
        scopeBlocked: row.scope_blocked === 1,
        scopeReason: row.scope_reason,
      };
    }
    return out;
  });
}

// ── 사유 카드(keyword_score.reasons) ────────────────────────────────────
// 쓰는 곳 = 수집 끝 채점(lib/keywordSignals.ts). 읽는 곳 = 이 두 함수 하나뿐 — 키워드 표(검색 행)·키워드 상세·매일 소싱 보고·
// 승인대기 문서가 모두 여기서 읽는다(Rust #10 은 rust/server/src/keywords.rs parse_reasons — 같은 규칙).

/** 계약 SignalKind 전부 — Record 라 계약에 이름이 늘면 여기서 타입 오류가 난다 */
const SIGNAL_KINDS: Readonly<Record<SignalKind, true>> = {
  salesVelocity: true,
  searchMomentum: true,
  seasonality: true,
  overheat: true,
  supplyStability: true,
  myResults: true,
};
const REASON_TONES: Readonly<Record<KeywordReason["tone"], true>> = { good: true, caution: true, unknown: true };
/**
 * 폐기한 신호 — 옛 채점 행의 사유 카드에 남아 있어도 읽을 때 뺀다(손상이 아니다). 다음 채점부터는 아예 쓰지 않는다.
 * priceRoom(가격 여유) 2026-10-11: 키워드 시장가 중앙값 − 도매 목록 중앙가 기준 최소마진가 — 같은 상품끼리의 비교가 아니라 근거가 안 된다(대표님).
 */
const RETIRED_SIGNALS: ReadonlySet<string> = new Set(["priceRoom"]);

/**
 * keyword_score.reasons 한 칸 → 사유 목록. NULL(옛 행) = 빈 배열.
 * 🔴 JSON·모양이 계약(ui/src/lib/api/contract/keywords.ts KeywordReason)과 다르면 던진다 — 빈 카드로 보이면
 *    "사유 기록 없음"(옛 행)과 구분되지 않는다. 쓰는 쪽이 우리 채점 하나라 손상 = 결함이다.
 */
export function parseKeywordReasons(keyword: string, raw: string | null): KeywordReason[] {
  if (raw === null) return [];
  const fail = (why: string) => new Error(`${keyword} 사유 카드(keyword_score.reasons) 해석 실패 — ${why}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw fail(`JSON 아님: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed)) throw fail("배열이 아닙니다");
  return parsed.flatMap((item: unknown, i): KeywordReason[] => {
    const r = item as Record<string, unknown> | null;
    if (typeof r !== "object" || r === null || Array.isArray(r)) throw fail(`${i}번째 줄이 객체가 아닙니다`);
    const extra = Object.keys(r).filter((k) => !["signal", "tone", "text", "asOf"].includes(k));
    if (extra.length) throw fail(`${i}번째 줄에 계약 밖 필드 ${extra.join(", ")}`);
    if (typeof r.signal === "string" && RETIRED_SIGNALS.has(r.signal)) return [];
    if (typeof r.signal !== "string" || !Object.hasOwn(SIGNAL_KINDS, r.signal)) throw fail(`${i}번째 줄 signal 모름: ${String(r.signal)}`);
    if (typeof r.tone !== "string" || !Object.hasOwn(REASON_TONES, r.tone)) throw fail(`${i}번째 줄 tone 모름: ${String(r.tone)}`);
    if (typeof r.text !== "string") throw fail(`${i}번째 줄 text 가 글자가 아닙니다`);
    if (r.asOf !== null && typeof r.asOf !== "string") throw fail(`${i}번째 줄 asOf 가 날짜 글자·null 이 아닙니다`);
    return [{ signal: r.signal as SignalKind, tone: r.tone as KeywordReason["tone"], text: r.text, asOf: r.asOf }];
  });
}

/** 사유를 읽는 채점 스냅샷 — keyword_score MAX(snapshot_date). 표·행이 없으면 null. 승인대기 문서가 "M/D 채점 사유"라고 밝힐 때도 이것을 쓴다 */
export function latestScoreSnapshot(db: DatabaseSync): string | null {
  if (!tableExists(db, "keyword_score")) return null;
  return (db.prepare("SELECT MAX(snapshot_date) AS d FROM keyword_score").get() as { d: string | null }).d;
}

/** 한 키워드의 사유 — 손상이면 ok:false + 사유(부르는 쪽이 표·상세에서는 던지고, 여러 키워드 보고에서는 그 키워드 줄에 싣는다) */
export type StoredReasons = { ok: true; reasons: KeywordReason[] } | { ok: false; reason: string };

/**
 * 키워드들의 사유 카드 — 최신 채점 스냅샷(keyword_score MAX(snapshot_date) — S2 표·S3 머리·keywordScores 와 같은 스냅샷).
 * 요청한 키워드마다 한 항목. 표·열·채점 행이 없으면 빈 배열(옛 행과 같은 "사유 기록 없음"). SELECT 만 — 읽기 전용 핸들로도 부른다.
 */
export function readKeywordReasons(db: DatabaseSync, keywords: readonly string[]): Map<string, StoredReasons> {
  const out = new Map<string, StoredReasons>();
  const empty = () => {
    for (const keyword of keywords) out.set(keyword, { ok: true, reasons: [] });
    return out;
  };
  if (keywords.length === 0 || !columnExists(db, "keyword_score", "reasons")) return empty();
  const snap = latestScoreSnapshot(db);
  if (!snap) return empty();
  const read = db.prepare("SELECT reasons FROM keyword_score WHERE snapshot_date = ? AND keyword = ?");
  for (const keyword of keywords) {
    const row = read.get(snap, keyword) as { reasons: string | null } | undefined;
    try {
      out.set(keyword, { ok: true, reasons: parseKeywordReasons(keyword, row?.reasons ?? null) });
    } catch (error) {
      out.set(keyword, { ok: false, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return out;
}

/** 표·상세용 — 손상이면 던진다(Rust #10 의 500 과 같은 규칙) */
export function keywordReasonsOrThrow(db: DatabaseSync, keyword: string): KeywordReason[] {
  const stored = readKeywordReasons(db, [keyword]).get(keyword);
  if (!stored) throw new Error(`${keyword} 사유 카드 조회 결과가 없습니다`);
  if (!stored.ok) throw new Error(stored.reason);
  return stored.reasons;
}

/**
 * 상위(+선택 중위)에 속한 키워드 목록. 소속은 카드(categoryReport)와 같은 keywordLineageSql —
 * 쿠팡 판정이 있으면 그 경로, 없으면 발굴 시드의 큐레이션 계보. 구역(중위)과 표의 상위·중위 칸이 같은 값이다.
 */
export function categoryKeywords(
  cat1: string,
  cat2?: string,
  limit = 400,
): DbResult<{
  rows: CategoryKeywordRow[];
  snapshotDate: string | null;
  matchReason: string | null;
  cat2s: string[];
}> {
  return withDb((db) => {
    const snap = latestSnapshot(db);
    const hasMatch = tableExists(db, "product_match");
    const hasWatch = tableExists(db, "watchlist");
    const lin = keywordLineageSql(db, "k");
    const matchCols = hasMatch
      ? `(SELECT COUNT(*) FROM product_match pm
           WHERE pm.keyword = k.keyword AND pm.verdict='matched') AS match_n`
      : `NULL AS match_n`;

    // 카드 숫자와 같은 범위를 쓴다 — 카드가 500개라는데 목록이 3만개면 둘 다 못 믿는다.
    const where = [
      `${lin.top} = @cat1`,
      "k.snapshot_date = @snap",
      SCOPE_SQL,
      // 카드 집계와 동일한 비상품 제외 — 빠지면 카드 수와 목록 수가 어긋난다(적대 검수 B-4)
      `1=1${productFilter(db, "c")}`,
    ];
    // SQL 조건과 바인딩을 같은 분기에서 추가해 파라미터 계약을 일치시킨다.
    const params: Record<string, string | number | null> = { cat1, snap, limit };
    if (cat2 !== undefined) {
      if (cat2 === NO_CAT2) {
        where.push(`TRIM(COALESCE(${lin.mid},'')) = ''`);
      } else {
        where.push(`TRIM(COALESCE(${lin.mid},'')) = @cat2`);
        params.cat2 = cat2;
      }
    }

    const rows = db
      .prepare(
        `SELECT k.keyword AS keyword, ${lin.mid} AS cat2, ${lin.path} AS cat_path, ${lin.source} AS source,
                COALESCE(k.total_qc,0) AS total_qc,
                COALESCE(k.pl_avg_depth,0) AS pl_avg_depth,
                COALESCE(k.comp_idx,'—') AS comp_idx,
                ${hasWatch ? "w.status, w.gate_note" : "NULL AS status, NULL AS gate_note"},
                ${matchCols}
         FROM keyword_daily k
         LEFT JOIN keyword_category c ON c.keyword = k.keyword
         ${lin.joins}
         ${hasWatch ? "LEFT JOIN watchlist w ON w.keyword = k.keyword" : ""}
         WHERE ${where.join(" AND ")}
         ORDER BY total_qc DESC
         LIMIT @limit`,
      )
      .all(params) as unknown as CategoryKeywordRow[];

    const cat2s = (
      db
        .prepare(
          // 범위 안에 실제로 키워드가 있는 중분류만 — 눌러도 빈 화면인 칩을 만들지 않는다
          `SELECT DISTINCT COALESCE(NULLIF(TRIM(${lin.mid}),''), @nocat2) AS c2
           FROM keyword_daily k
           LEFT JOIN keyword_category c ON c.keyword = k.keyword
           ${lin.joins}
           WHERE ${lin.top} = @cat1
             AND k.snapshot_date = @snap AND ${SCOPE_SQL}${productFilter(db, "c")}
           ORDER BY 1`,
        )
        .all({ cat1, snap, nocat2: NO_CAT2 }) as { c2: string }[]
    ).map((r) => r.c2);

    return {
      rows,
      snapshotDate: snap,
      matchReason: hasMatch ? null : MISSING_TABLE_HINT.product_match,
      cat2s,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────
// 상품단위 매칭 — 키워드 대조(5배 게이트)를 대체할 실물 근거
// ─────────────────────────────────────────────────────────────────────────

export interface ProductMatch {
  id: number;
  matched_date: string;
  keyword: string;
  dome_no: string | null;
  dome_market: string | null;
  dome_name: string | null;
  dome_price: number | null;
  deli_fee: number | null;
  deli_who: string | null;
  market_source: string | null;
  market_name: string | null;
  market_price: number | null;
  similarity: number | null;
  verdict: string;
  verdict_note: string | null;
  breakeven: number | null;
  margin: number | null;
  margin_rate: number | null;
  /** 원가 출처 — 'detail'(도매꾹 상세 확정)만 판정에 쓴다. NULL·'list' = 원가 미확인(2026-09-24 이전 행 포함) */
  cost_source?: string | null;
  /** 판매가 예측(같은 종류 상품군 중앙값)·표본 수·대표 표본 JSON. 없으면 NULL */
  predicted_price?: number | null;
  predicted_n?: number | null;
  predicted_samples?: string | null;
  /** 예측 표본 중 판매 흔적(리뷰 1건 이상) 수. NULL = 모름(2026-09-26 이전 행) */
  predicted_sold_n?: number | null;
  /**
   * 대조한 시장 상품의 링크(광고·중계 주소 아님 — lib/marketLinks.ts marketLink 로 읽는다)·판매처·배송비(0 = 무료)·리뷰 수.
   * NULL = 모름(2026-09-26 이전 행 · 공급자 미제공). 리뷰 수 NULL 이면 동일상품가는 판매가 근거가 아니다(lib/margin.ts judgeSale).
   */
  market_link?: string | null;
  market_mall?: string | null;
  market_shipping_fee?: number | null;
  market_review_count?: number | null;
}

/**
 * 원가 출처·판매가 예측 열(2026-09-24 가산). 읽기 전용으로 연 옛 DB 에는 아직 없을 수 있다 —
 * 없으면 NULL 로 읽는다 = 원가 미확인·예측 없음(판정을 내지 않는 쪽이라 거짓 흑자가 나지 않는다).
 */
function matchJudgeCols(db: DB): string {
  const col = (name: string) => (columnExists(db, "product_match", name) ? name : `NULL AS ${name}`);
  return [
    "cost_source", "predicted_price", "predicted_n", "predicted_samples", "predicted_sold_n",
    "market_link", "market_mall", "market_shipping_fee", "market_review_count",
  ].map(col).join(", ");
}

/** 키워드 1개의 최신 매칭 회차 전량 — verdict 가 matched 가 아닌 것도 사유와 함께 보여준다. */
export function productMatches(
  keyword: string,
): DbResult<{ rows: ProductMatch[]; matchedDate: string | null }> {
  return withDb((db) => {
    const d = db
      .prepare("SELECT MAX(matched_date) AS d FROM product_match WHERE keyword=?")
      .get(keyword) as { d: string | null };
    if (!d?.d) return { rows: [], matchedDate: null };
    const rows = db
      .prepare(
        `SELECT * FROM product_match
         WHERE keyword=@k AND matched_date=@d
         ORDER BY CASE verdict WHEN 'matched' THEN 0 WHEN 'ambiguous' THEN 1 ELSE 2 END,
                  COALESCE(margin, -999999999) DESC`,
      )
      .all({ k: keyword, d: d.d }) as unknown as ProductMatch[];
    return { rows, matchedDate: d.d };
  });
}

/**
 * 메인 소싱 화면용 최신 **상품(SKU)** 목록.
 * 같은 SKU가 여러 키워드에서 발견돼도 한 상품으로 합치고, 키워드는 발견 문맥으로만 남긴다.
 * 마진·가격 정렬은 이 SKU 목록 안에서만 허용한다 — 키워드 점수/키워드 카드에는 올리지 않는다.
 *
 * 포함 기준 = 판매가 근거가 있는 행 — 동일상품 짝(verdict='matched') 또는 판매가 예측(predicted_price)이 있는 행.
 * 키워드 상세 SKU 표(app/api/v2/_lib/skus.ts applyMatch)가 판정("검토" = 판매가 예측 추천)을 내는 행과 같은 기준이다.
 * matched 만 고르던 때는 예측을 가진 ambiguous 행이 목록에 오지 않아, 키워드 상세에선 "검토"인 SKU 가 목록엔 없었다.
 * 🔴 market_price(동일상품가)는 matched 행만 싣는다 — 짝 미확정 행의 market_price 는 단건 대조가 남긴 "가장 닮은 후보" 값이라
 *    판매가가 아니다(skus.ts applyMatch 와 같은 규칙). 예측 열이 없는 옛 DB 는 matched 만 고른다.
 */
export function latestMatchedProducts(limit = 160): DbResult<ProductMatch[]> {
  return withDb((db) => {
    if (!tableExists(db, "product_match")) return [];
    const priced = columnExists(db, "product_match", "predicted_price")
      ? "(pm.verdict='matched' OR COALESCE(pm.predicted_price,0) > 0)"
      : "pm.verdict='matched'";
    return db
      .prepare(
        `SELECT id, matched_date, keyword, dome_no, dome_market, dome_name, dome_price,
                deli_fee, deli_who, market_source, market_name,
                CASE WHEN verdict='matched' THEN market_price END AS market_price, similarity,
                verdict, verdict_note, breakeven, margin, margin_rate, ${matchJudgeCols(db)}
         FROM (
           SELECT pm.*, ROW_NUMBER() OVER (
                    PARTITION BY CASE WHEN pm.dome_market='dome' THEN 'dome' ELSE 'supply' END, pm.dome_no
                    ORDER BY pm.matched_date DESC, pm.id DESC
                  ) AS rn
           FROM product_match pm
           WHERE pm.dome_no IS NOT NULL
         ) pm
         WHERE rn=1 AND ${priced}
         ORDER BY matched_date DESC, id DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as ProductMatch[];
  });
}

export interface MatchSummary {
  byVerdict: Record<string, number>;
  /** matched 중 마진 > 0 */
  profitable: number;
  /** 매칭이 붙은 키워드 수 */
  keywords: number;
  latestDate: string | null;
}

export function matchSummary(): DbResult<MatchSummary> {
  return withDb((db) => {
    const v = db
      .prepare("SELECT COALESCE(verdict,'(미상)') AS v, COUNT(*) AS n FROM product_match GROUP BY 1")
      .all() as { v: string; n: number }[];
    const p = db
      .prepare(
        "SELECT COUNT(*) AS n FROM product_match WHERE verdict='matched' AND COALESCE(margin,0) > 0",
      )
      .get() as { n: number };
    const k = db
      .prepare("SELECT COUNT(DISTINCT keyword) AS n FROM product_match")
      .get() as { n: number };
    const d = db.prepare("SELECT MAX(matched_date) AS d FROM product_match").get() as {
      d: string | null;
    };
    return {
      byVerdict: Object.fromEntries(v.map((r) => [r.v, r.n])),
      profitable: p.n,
      keywords: k.n,
      latestDate: d?.d ?? null,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────
// 오늘 주목 키워드 — 대시보드에서 "지금 뭘 볼까"에 답한다
// ─────────────────────────────────────────────────────────────────────────

export interface Notable {
  keyword: string;
  /** 왜 주목인가 — 사유 없이는 목록에 올리지 않는다 */
  reason: string;
  /** 키워드 단계 신호만 허용한다. 상품 마진/상품 매칭은 상품 단계에서만 다룬다. */
  kind: "supply_change" | "demand_change" | "gap" | "fallback";
  /** 이 숫자가 실측인지 계산인지(CLAUDE.md §6) */
  basis: "실측" | "계산";
}

const SIGNAL_LABEL: Record<string, string> = {
  supply_change: "공급 변화",
  demand_change: "수요 변화",
  gap: "수요·공급 격차",
};

/**
 * signal_daily 최신일의 **키워드 변화 신호만** 섞어 상위 n개.
 * 상품 매칭·상품 마진은 키워드 주목도에 섞지 않는다 — SKU가 정해진 뒤 상품 단계에서만 본다.
 * 신호가 아직 없으면 gap_score 상위로 폴백하되 **그 사실을 label 에 명시**한다
 * (조용히 다른 값으로 갈아끼우지 않는다 — CLAUDE.md §3.4).
 */
export function notableKeywords(n = 8): DbResult<{ items: Notable[]; label: string }> {
  return withDb((db) => {
    const items: Notable[] = [];
    const parts: string[] = [];
    // 폴백 사유를 정확히 말하기 위해 "테이블이 없다"와 "행이 없다"를 구분한다(적대 검수 B-22)
    let signalState: "missing" | "empty" | "ok" = "missing";

    if (tableExists(db, "signal_daily")) {
      const latest = db.prepare(`SELECT MAX("date") AS d FROM signal_daily`).get() as {
        d: string | null;
      };
      signalState = latest?.d ? "ok" : "empty";
      if (latest?.d) {
        const rows = db
          .prepare(
            `SELECT keyword, kind, value, note FROM signal_daily
             WHERE "date" = @d AND kind IN ('supply_change','demand_change')
             ORDER BY ABS(COALESCE(value,0)) DESC LIMIT @n`,
          )
          .all({ d: latest.d, n }) as {
          keyword: string;
          kind: string;
          value: number | null;
          note: string | null;
        }[];
        for (const r of rows) {
          // note 가 있으면 그대로 쓴다. 없으면 값의 **단위를 지어내지 않고** 값만 적는다
          // (0.12 가 12% 인지 12 인지 화면이 알 수 없다 — 추정 금지).
          const reason =
            r.note?.trim() ||
            `${SIGNAL_LABEL[r.kind] ?? r.kind} 값 ${r.value ?? "—"} (단위 미기재)`;
          items.push({
            keyword: r.keyword,
            reason,
            kind: r.kind === "supply_change" ? "supply_change" : "demand_change",
            basis: "계산",
          });
        }
        parts.push(`신호 ${latest.d}`);
      }
    }

    if (items.length === 0) {
      // 폴백 — 무엇으로 대체했는지 반드시 라벨로 말한다
      const snap = latestSnapshot(db);
      // 비상품 판정(is_product=0)은 폴백에서도 제외 — 판정 전에는 gap 상위에
      // 금시세·로또 류가 올라오는 것이 실측됐다(2026-08-03). 판정이 쌓일수록 정화된다.
      const pf = tableExists(db, "keyword_category")
        ? `AND NOT EXISTS (SELECT 1 FROM keyword_category c
                           WHERE c.keyword = keyword_daily.keyword${
                             columnExists(db, "keyword_category", "is_product")
                               ? " AND c.is_product = 0"
                               : " AND 1=0"
                           })`
        : "";
      const rows = db
        .prepare(
          `SELECT keyword, total_qc, pl_avg_depth,
                  CAST(total_qc AS REAL) / NULLIF(pl_avg_depth,0) AS gap
           FROM keyword_daily
           WHERE snapshot_date=@snap AND total_qc >= ${KEYWORD_POLICY.intakeMinMonthlyQc}
             AND pl_avg_depth BETWEEN ${KEYWORD_POLICY.minAdDepth} AND ${KEYWORD_POLICY.maxAdDepth}
             AND (mobile_clk > 0 OR pc_clk > 0)
             ${pf}
           ORDER BY gap DESC LIMIT @more`,
        )
        .all({ snap, more: n * 2 }) as {
        keyword: string;
        total_qc: number;
        pl_avg_depth: number;
        gap: number;
      }[];
      // 대소문자·공백만 다른 중복(챗GPT/CHATGPT)은 하나만 남긴다
      const seen = new Set<string>();
      for (const r of rows) {
        const key = r.keyword.replace(/\s+/g, "").toUpperCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (items.length >= n) break;
        items.push({
          keyword: r.keyword,
          reason: `월 ${r.total_qc.toLocaleString("ko-KR")}회 검색 · 광고 깊이 ${r.pl_avg_depth} (gap ${Math.round(r.gap).toLocaleString("ko-KR")})`,
          kind: "fallback",
          basis: "계산",
        });
      }
      const why =
        signalState === "missing"
          ? "신호 테이블 없음"
          : signalState === "empty"
            ? "신호 테이블은 있으나 적재된 날짜가 없음"
            : "오늘자 신호에 해당 키워드 없음";
      return {
        items,
        label: `${why} — 검색량÷광고깊이(gap) 상위로 대체했습니다 [계산]`,
      };
    }

    return { items: items.slice(0, n), label: `${parts.join(" · ")} 기준 [계산]` };
  });
}

export interface MarketBand {
  source: string;
  snapshot_date: string;
  median: number;
  p25: number;
  p75: number;
  low: number;
  high: number;
  sample_n: number;
}

/**
 * 키워드의 시장 가격 대역 — 매입 후보가 **같은 급 상품인지** 판정하는 자 역할.
 *
 * 🔴 왜 필요한가(실측 2026-08-03): "제습기" 상세에서 시장가는 41만원(진짜 제습기)인데
 *    매입처 후보 1위는 4,363원짜리 **제습제**였다. 급이 다른 물건이 한 화면에 아무 표시 없이
 *    섞이면 셀러는 "제습기를 4천원에 떼올 수 있다"고 오독한다.
 *    현재 공급자 체인과 기존 가격비교 저장분 중 최신을 쓴다.
 */
export function marketBand(keyword: string): DbResult<MarketBand | null> {
  return withDb((db) => {
    if (!tableExists(db, "market_price")) return null;
    const r = db
      .prepare(
        `SELECT source, snapshot_date, median, p25, p75, low, high, sample_n
         FROM market_price
         WHERE keyword = ? AND source IN ('brightdata_naver','serpapi_naver','danawa_live','naver_shopping','danawa','enuri')
         ORDER BY snapshot_date DESC,
                  CASE source WHEN 'brightdata_naver' THEN 0 WHEN 'serpapi_naver' THEN 1
                              WHEN 'danawa_live' THEN 2 WHEN 'naver_shopping' THEN 3
                              WHEN 'danawa' THEN 4 ELSE 5 END
         LIMIT 1`,
      )
      .get(keyword) as MarketBand | undefined;
    return r ?? null;
  });
}

export interface StoredMarketItem {
  snapshot_date: string;
  source: string;
  name: string;
  price: number;
  mall_name: string;
  link: string;
  product_id: string;
  channel: string;
}

/** 키워드의 최신 시장가 상품 목록. 컬럼이 없는 구 DB는 빈 문자열로 채운다. */
export function latestMarketItems(keyword: string): DbResult<StoredMarketItem[]> {
  return withDb((db) => {
    if (!tableExists(db, "market_item")) return [];
    const extra = columnExists(db, "market_item", "channel");
    const rows = extra
      ? (db
          .prepare(
            `SELECT snapshot_date, source, name, price, mall_name, link, product_id, channel
             FROM market_item
             WHERE keyword=? AND snapshot_date=(
               SELECT MAX(snapshot_date) FROM market_item WHERE keyword=?
             )
             ORDER BY price`,
          )
          .all(keyword, keyword) as unknown as StoredMarketItem[])
      : (db
          .prepare(
            `SELECT snapshot_date, source, name, price
             FROM market_item
             WHERE keyword=? AND snapshot_date=(
               SELECT MAX(snapshot_date) FROM market_item WHERE keyword=?
             )
             ORDER BY price`,
          )
          .all(keyword, keyword) as unknown as Array<
            Pick<StoredMarketItem, "snapshot_date" | "source" | "name" | "price">
          >).map((row) => ({
          ...row,
          mall_name: "",
          link: "",
          product_id: "",
          channel: "",
        }));
    // 🔴 옛 행의 광고·중계 링크(ader·cr3)는 읽을 때 상품명 검색 주소로 바꾼다(lib/marketLinks.ts) — 열리지 않는 링크를 내보내지 않는다
    return rows.map((row) => ({ ...row, link: marketLink(row.link, row.name)?.url ?? "" }));
  });
}

/** 가장 최근 스냅샷의 전체 시장가 상품. 엑셀 일괄 내보내기용. */
export function latestSnapshotMarketItems(limit = 5_000): DbResult<{
  snapshot_date: string | null;
  items: Array<StoredMarketItem & { keyword: string }>;
}> {
  return withDb((db) => {
    if (!tableExists(db, "market_item")) return { snapshot_date: null, items: [] };
    const latest = db.prepare("SELECT MAX(snapshot_date) AS d FROM market_item").get() as {
      d: string | null;
    };
    if (!latest.d) return { snapshot_date: null, items: [] };
    const extra = columnExists(db, "market_item", "channel");
    const items = extra
      ? (db
          .prepare(
            `SELECT snapshot_date, keyword, source, name, price, mall_name, link, product_id, channel
             FROM market_item WHERE snapshot_date=?
             ORDER BY keyword, price
             LIMIT ?`,
          )
          .all(latest.d, limit) as unknown as Array<StoredMarketItem & { keyword: string }>)
      : (
          db
            .prepare(
              `SELECT snapshot_date, keyword, source, name, price
               FROM market_item WHERE snapshot_date=?
               ORDER BY keyword, price
               LIMIT ?`,
            )
            .all(latest.d, limit) as unknown as Array<
            Pick<StoredMarketItem, "snapshot_date" | "source" | "name" | "price"> & { keyword: string }
          >
        ).map((row) => ({
          ...row,
          mall_name: "",
          link: "",
          product_id: "",
          channel: "",
        }));
    return { snapshot_date: latest.d, items: items.map((row) => ({ ...row, link: marketLink(row.link, row.name)?.url ?? "" })) };
  });
}

/** 키워드의 분류 — 카테고리별 수수료율 조회에 쓴다(lib/fees.ts) */
export function keywordCategory(
  keyword: string,
): DbResult<{ cat1: string; cat2: string | null; cat_path: string | null } | null> {
  return withDb((db) => {
    if (!tableExists(db, "keyword_category")) return null;
    const r = db
      .prepare("SELECT cat1, cat2, cat_path FROM keyword_category WHERE keyword = ?")
      .get(keyword) as { cat1: string; cat2: string | null; cat_path: string | null } | undefined;
    return r ?? null;
  });
}

export interface KeywordScreening {
  /** 검색 지문의 뉴스 비중. null = 아직 안 찍음 */
  newsShare: number | null;
  /** 네이버 성인 검색어 판정. null = 아직 안 물어봄 */
  adult: boolean | null;
  /** 소싱 대상 판정. null = 미판정(부적합과 다르다) */
  sourcingFit: boolean | null;
}

/**
 * 채점에 필요한 선별 신호 — 등급 산식(lib/grade.ts)이 하드 게이트로 쓴다.
 * 🔴 컬럼이 아직 없는 예전 설치본에서도 죽지 않아야 한다(전부 null 로 떨어진다).
 */
export function keywordScreening(keywords: string[]): DbResult<Map<string, KeywordScreening>> {
  return withDb((db) => {
    const out = new Map<string, KeywordScreening>();
    if (!keywords.length || !tableExists(db, "keyword_category")) return out;
    const hasNews = columnExists(db, "keyword_category", "news_share");
    const hasAdult = columnExists(db, "keyword_category", "adult");
    const hasFit = columnExists(db, "keyword_category", "sourcing_fit");
    const placeholders = keywords.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT keyword,
                ${hasNews ? "news_share" : "NULL"} AS news_share,
                ${hasAdult ? "adult" : "NULL"} AS adult,
                ${hasFit ? "sourcing_fit" : "NULL"} AS sourcing_fit
         FROM keyword_category WHERE keyword IN (${placeholders})`,
      )
      .all(...keywords) as {
      keyword: string;
      news_share: number | null;
      adult: number | null;
      sourcing_fit: number | null;
    }[];
    for (const row of rows) {
      out.set(row.keyword, {
        newsShare: typeof row.news_share === "number" ? row.news_share : null,
        adult: row.adult == null ? null : row.adult === 1,
        sourcingFit: row.sourcing_fit == null ? null : row.sourcing_fit === 1,
      });
    }
    return out;
  });
}

/** 실스키마 대조 완료(2026-08-04): created_at·coupang_product_id·dome_no·kind·detail·resolved */
export interface WatchAlert {
  created_at: string;
  coupang_product_id: string | null;
  dome_no: string;
  /** soldout | price_up | price_down | ship_change | gone */
  kind: string;
  detail: string | null;
  resolved: number | null;
}

/**
 * 공급사 감시 경보 — 품절·가격변동(SOURCING-REPORT §4-1 · §7 P2-5).
 *
 * 🔴 품절은 **위탁 1번 사망원인**이다. 재고를 내가 안 들고 있어서 품절을 모르고,
 *    품절 → 판매자점수 하락 → 아이템위너 박탈 → 판매중지로 이어진다.
 *    적재는 워처(파이썬)가 하고 앱은 읽어서 보여준다.
 */
export function watchAlerts(limit = 20): DbResult<WatchAlert[]> {
  return withDb((db) => {
    if (!tableExists(db, "watch_alert")) return [];
    return db
      .prepare(
        `SELECT created_at, coupang_product_id, dome_no, kind, detail, resolved
         FROM watch_alert
         ORDER BY COALESCE(resolved,0) ASC, created_at DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as WatchAlert[];
  });
}

/** 감시 대기 사유 — 테이블이 아직 없을 때 화면이 쓸 문구 */
export const WATCH_PENDING_NOTE =
  "감시 대기 — 등록 상품이 생기면 자동 감시합니다";

export interface KeywordProduct {
  /** 도매꾹 상품번호 — 상품 상세 라우트의 키 */
  dome_no: string;
  market: string;
  name: string | null;
  cost: number | null;
  deli_fee: number | null;
  deli_who: string | null;
  /** 매칭된 시장 상품 */
  market_source: string | null;
  market_name: string | null;
  market_price: number | null;
  similarity: number | null;
  verdict: string | null;
  verdict_note: string | null;
  margin: number | null;
  margin_rate: number | null;
  matched_date: string | null;
  cost_source?: string | null;
  predicted_price?: number | null;
  predicted_n?: number | null;
  predicted_samples?: string | null;
  /** ProductMatch 의 같은 열 설명 참고(2026-09-26 가산 — 옛 행 NULL = 모름) */
  predicted_sold_n?: number | null;
  market_link?: string | null;
  market_mall?: string | null;
  market_shipping_fee?: number | null;
  market_review_count?: number | null;
}

/** 상품 상세용 — 상품번호로 저장된 매칭 이력 전량(최신순). */
export function productByNo(no: string): DbResult<KeywordProduct[]> {
  return withDb((db) => {
    if (!tableExists(db, "product_match")) return [];
    return db
      .prepare(
        `SELECT dome_no, dome_market AS market, dome_name AS name, dome_price AS cost,
                deli_fee, deli_who, market_source, market_name, market_price, similarity,
                verdict, verdict_note, margin, margin_rate, matched_date, keyword, ${matchJudgeCols(db)}
         FROM product_match WHERE dome_no = ?
         ORDER BY matched_date DESC, id DESC`,
      )
      .all(no) as unknown as (KeywordProduct & { keyword: string })[];
  });
}

export interface MarketSegment {
  seg: number;
  label: string | null;
  low: number;
  high: number;
  median: number;
  n: number;
  source: string;
  snapshot_date: string;
}

/**
 * 키워드 시장의 **가격 급(세그먼트)** — 단일 중앙값이 숨기는 것을 드러낸다.
 *
 * 🔴 왜 필요한가(실측 2026-08-03): "제습기" 시장 중앙값 41만원 하나만 보면
 *    6만원짜리 소형 제습기도 4천원짜리 제습제도 전부 "대역 아래"로 뭉개진다.
 *    실제로는 압축기식/미니/소모품이 **다른 시장**이고, 셀러는 그중 하나를 고르는 것이다.
 *
 * ⚠️ market_segment 는 데이터 쪽에서 채우는 중이라 **테이블은 있어도 행이 0**일 수 있다.
 *    그때는 빈 배열을 돌려주고 화면이 폴백(단일 대역 4상태 라벨)으로 내려간다.
 */
export function marketSegments(keyword: string): DbResult<MarketSegment[]> {
  return withDb((db) => {
    if (!tableExists(db, "market_segment")) return [];
    // 최신 스냅샷 우선 — 같은 날짜면 **LLM 라벨이 있는 출처**를 우선한다.
    // 라이브 조회는 응답 속도 때문에 라벨을 생략하므로(수집기 설계),
    // 최신순만 보면 무라벨 danawa_live 가 라벨 있는 배치분을 가린다(실측 2026-08-03:
    // "고급형 제습기" 라벨이 있는데 화면엔 가격대 문자열만 떴다).
    const head = db
      .prepare(
        `SELECT snapshot_date, source,
                SUM(CASE WHEN label IS NOT NULL AND TRIM(label) <> ''
                          AND label NOT LIKE '%~%원' THEN 1 ELSE 0 END) AS labeled
         FROM market_segment
         WHERE keyword = ?
         GROUP BY snapshot_date, source
         ORDER BY snapshot_date DESC, labeled DESC, source ASC
         LIMIT 1`,
      )
      .get(keyword) as { snapshot_date: string; source: string } | undefined;
    if (!head) return [];
    return db
      .prepare(
        `SELECT seg, label, low, high, median, n, source, snapshot_date
         FROM market_segment
         WHERE keyword = @k AND snapshot_date = @d AND source = @s
         ORDER BY seg`,
      )
      .all({ k: keyword, d: head.snapshot_date, s: head.source }) as unknown as MarketSegment[];
  });
}

/**
 * 🔴 **퇴화 세그먼트 판정** — 급 분리가 거짓말이 되는 것을 막는다.
 *
 * 실측(2026-08-03): "제습기" market_segment 가 `8,970~1,682,520원` **한 구간**으로 들어왔다.
 * 급 분리가 아니라 분포 전체를 통째로 담은 것이다. 그대로 쓰면
 *   "중앙 410,700원 − 최저 원가구성 62,486원 = +348,214원/개"
 * 라는 숫자가 나오는데, 41만원(압축기식) 시장가에 6만원(소형기) 원가를 붙인 **가짜 마진**이다.
 *
 * 구간이 1개뿐인데 상/하한이 10배를 넘으면 "아직 안 나뉜 것"으로 본다.
 */
export function isDegenerateSegments(segs: MarketSegment[]): boolean {
  if (segs.length === 0) return true;
  if (segs.length > 1) return false;
  const s = segs[0];
  return s.low > 0 && s.high / s.low > 10;
}

/**
 * 화면·API 가 함께 쓰는 세그먼트 진입점 — 퇴화 판정까지 끝난 값을 준다.
 * 두 곳이 각자 판정하면 한쪽만 고쳐져 화면과 API 가 어긋난다(SSOT).
 */
export function usableSegments(keyword: string): {
  segs: MarketSegment[];
  reason: string | null;
} {
  const res = marketSegments(keyword);
  if (!res.ok) return { segs: [], reason: res.reason };
  const raw = res.data;
  if (!isDegenerateSegments(raw)) return { segs: raw, reason: null };
  return {
    segs: [],
    reason:
      raw.length === 0
        ? "가격 급 분석 중 — 시장가 조회가 끝나면 표시됩니다"
        : `가격대가 연속적이라 급이 나뉘지 않았습니다 (${raw[0].low.toLocaleString(
            "ko-KR",
          )}~${raw[0].high.toLocaleString("ko-KR")}원) — 이 시장은 가격 구간이 끊기지 않아 급별 수익을 따로 내지 않습니다`,
  };
}

export interface DomeMatch {
  dome_no: string;
  market_name: string | null;
  market_price: number | null;
  verdict: string;
  similarity: number | null;
  verdict_note: string | null;
  matched_date: string;
}

/**
 * 도매꾹 상품번호 → 상품단위 매칭 결과.
 * 매입 후보 카드에 "이 상품의 시장 매칭"을 붙여, 후보별로 급이 맞는지 바로 보이게 한다.
 */
export function matchesByDomeNo(keyword: string): DbResult<Record<string, DomeMatch>> {
  return withDb((db) => {
    if (!tableExists(db, "product_match")) return {};
    const rows = db
      .prepare(
        `SELECT dome_no, market_name, market_price, verdict, similarity, verdict_note, matched_date
         FROM (
           SELECT *, ROW_NUMBER() OVER (
                    PARTITION BY dome_no ORDER BY matched_date DESC
                  ) AS rn
           FROM product_match WHERE keyword = ?
         ) WHERE rn = 1`,
      )
      .all(keyword) as unknown as DomeMatch[];
    return Object.fromEntries(rows.map((r) => [String(r.dome_no), r]));
  });
}

/**
 * 시장가 확보 현황 — 화면 문구를 **실데이터에서 파생**시키기 위한 것.
 * 하드코딩된 "시장가를 못 가져온다"가 실제로는 가져오고 있는데도 계속 떠서
 * 같은 화면 안에서 모순이 났다(적대 검수 B-7).
 */
export function marketCoverage(): DbResult<{
  keywords: number;
  latestDate: string | null;
  sources: string[];
}> {
  return withDb((db) => {
    if (!tableExists(db, "market_price"))
      return { keywords: 0, latestDate: null, sources: [] };
    const k = db.prepare("SELECT COUNT(DISTINCT keyword) AS n FROM market_price").get() as {
      n: number;
    };
    const d = db.prepare("SELECT MAX(snapshot_date) AS d FROM market_price").get() as {
      d: string | null;
    };
    const s = db.prepare("SELECT DISTINCT source AS s FROM market_price").all() as {
      s: string;
    }[];
    return { keywords: k.n, latestDate: d?.d ?? null, sources: s.map((x) => x.s) };
  });
}

/**
 * 마지막 수집 실행 상태 — 온디맨드 갱신(/api/refresh)의 판단 근거.
 * 스케줄러를 쓰지 않으므로(2026-08-03 방향 결정) "언제 마지막으로 돌았나"를
 * collect_run 에서 직접 읽어 자동 실행 여부를 정한다.
 */
export function lastCollectRun(): DbResult<{
  finishedAt: string | null;
  startedAt: string | null;
  running: boolean;
  tier: string | null;
  seedsTotal: number;
  seedsOk: number;
  seedsFailed: number;
  rowsWritten: number;
  errorText: string | null;
}> {
  return withDb((db) => {
    const r = db
      .prepare(
        `SELECT started_at, finished_at, tier, seeds_total, seeds_ok, seeds_failed,
                rows_written, error_text FROM collect_run
         ORDER BY (finished_at IS NULL) DESC, run_id DESC LIMIT 1`,
      )
      .get() as
      | {
          started_at: string;
          finished_at: string | null;
          tier: string;
          seeds_total: number;
          seeds_ok: number;
          seeds_failed: number;
          rows_written: number;
          error_text: string | null;
        }
      | undefined;
    return {
      finishedAt: r?.finished_at ?? null,
      startedAt: r?.started_at ?? null,
      running: Boolean(r && !r.finished_at),
      tier: r?.tier ?? null,
      seedsTotal: r?.seeds_total ?? 0,
      seedsOk: r?.seeds_ok ?? 0,
      seedsFailed: r?.seeds_failed ?? 0,
      rowsWritten: r?.rows_written ?? 0,
      errorText: r?.error_text ?? null,
    };
  });
}

// lastCompletedCollectTier 는 참조 0건이라 제거했다(2026-09-02 grep 확인).
// 유일한 소비자였던 /api/refresh 의 `auto=1` 하루 1회 가드가 사라졌고,
// 지금 수집은 사용자가 버튼으로만 시작한다(RefreshControls.tsx onClick).

// depthDistribution 은 참조 0건이라 제거했다(2026-08-03 grep 확인).
// 광고 깊이 분포는 셀러가 그것으로 할 행동이 없는 진단 지표이고 근거는
// docs/SOURCING.md 에 남아 있다 — 화면에는 판단에 쓰이는 것만 둔다(CLAUDE.md §5).

// ─────────────────────────────────────────────────────────────────────────
// 카테고리 → 소주제(시드) 트리 — 키워드 검색 탭 드릴다운과 추천 후보 필터의 SSOT
// ─────────────────────────────────────────────────────────────────────────

export interface SeedTreeRow {
  seed: string;
  source: "d2" | "d3" | "custom";
  /** 쿠팡 대분류(대주제) — 없으면 "기타" 로 묶는다(빈 그룹 라벨 금지) */
  cat1: string | null;
  /** 쿠팡 중분류(중주제) — 대주제 안을 한 번 더 묶는다(대표님 2026-08-26 3단 트리) */
  cat2: string | null;
  path: string;
  /** 마지막 수집 시도에 성공해 응답을 받은 로컬 달력일. null이면 아직 미수집이다. */
  lastTried: string | null;
  lastYield: number | null;
  /** 최신 스냅샷에서 이 소주제에 **배정된** 키워드 수(topic_seed 우선, 발굴 시드 폴백) */
  candidates: number;
  /** 그 키워드들의 월 노출수 합 */
  totalQc: number;
  /** 넓은 카테고리가 합계만으로 과대평가되지 않도록 쓰는 키워드당 평균 수요 */
  avgQc: number;
  avgDepth: number;
  totalClicks: number;
  commercialCount: number;
}

/** 수집 활성(seed_universe.active=1) 시드만 — 집중 수집 설정과 같은 범위다. 화면은 수집 끝에 저장한 요약을 읽는다. */
export function activeSeedTree(): DbResult<SeedTreeRow[]> {
  return summaryResult<SeedTreeRow[]>("activeSeedTree");
}

export function computeActiveSeedTree(db: DB): SeedTreeRow[] {
  if (!tableExists(db, "seed_universe")) return [];
  const expr = topicSeedExpr(db, "kd");
  return db
    .prepare(
      `SELECT su.seed, su.source, su.cat1, su.cat2, su.path,
              su.last_tried AS lastTried,
              su.last_yield AS lastYield,
              COALESCE(k.n, 0) AS candidates,
              COALESCE(k.qc, 0) AS totalQc,
              COALESCE(k.avgQc, 0) AS avgQc,
              COALESCE(k.avgDepth, 0) AS avgDepth,
              COALESCE(k.clicks, 0) AS totalClicks,
              COALESCE(k.commercial, 0) AS commercialCount
       FROM seed_universe su
       LEFT JOIN (
         SELECT ${expr} AS topic,
                COUNT(*) AS n,
                SUM(kd.total_qc) AS qc,
                AVG(kd.total_qc) AS avgQc,
                AVG(COALESCE(kd.pl_avg_depth,0)) AS avgDepth,
                SUM(COALESCE(kd.mobile_clk,0) + COALESCE(kd.pc_clk,0)) AS clicks,
                SUM(CASE WHEN COALESCE(kd.mobile_clk,0) + COALESCE(kd.pc_clk,0) > 0 THEN 1 ELSE 0 END) AS commercial
         FROM keyword_daily kd
         WHERE kd.snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)
         GROUP BY topic
       ) k ON k.topic = su.seed
       WHERE su.active = 1
       ORDER BY su.cat1, su.cat2, COALESCE(k.qc, 0) DESC`,
    )
    .all() as unknown as SeedTreeRow[];
}
