import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import type { CoupangResult } from "../lib/coupang.ts";
import type { CategoryPrediction } from "../lib/coupangOps.ts";
import { judge } from "../lib/legalGate.ts";
import {
  applyPredictedCategories,
  CATEGORY_PREDICT_RETRY_DAYS,
  persistClassifications,
  predictKeywordCategories,
  predictKeywordCategory,
  storeKeywordScores,
  type CategoryPredictDeps,
} from "../lib/sourcingCollector.ts";
import { recommendKeywords } from "../lib/sourcingRun.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import { buildCuratedTree, CURATED_MARKETS, type CoupangCategoryNode } from "../lib/sourcingSeeds.ts";

/** ensureSourcingDb 와 같은 컬럼 제약 — cat1 이 NOT NULL 인 것이 이 테스트의 요점이다. */
function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE keyword_category (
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
  `);
  return database;
}

const row = (keyword: string) =>
  db().prepare("SELECT * FROM keyword_category WHERE keyword=?").get(keyword);

test("🔴 규칙 판정 행이 시드 분류를 지우지도, NOT NULL 제약에 죽지도 않는다 (2026-09-05 실사고)", () => {
  const database = db();
  database
    .prepare("INSERT INTO keyword_category(keyword, cat1, cat_path, source) VALUES(?,?,?,?)")
    .run("티셔츠주문제작", "의류", "패션 > 의류", "seed:d3");
  const written = persistClassifications(database, [
    { keyword: "티셔츠주문제작", cat1: null, cat2: null, source: "rule:service", confidence: 1, isProduct: false, sourcingFit: false },
    // 처음 보는 키워드는 cat1 이 비어 있어도 들어가야 한다 — 다음 배치가 또 집지 않게.
    { keyword: "거북이분양", cat1: null, cat2: null, source: "rule:service", confidence: 1, isProduct: false, sourcingFit: false },
  ]);
  assert.equal(written, 2);
  const kept = database.prepare("SELECT cat1, cat_path, sourcing_fit, is_product, source FROM keyword_category WHERE keyword=?").get("티셔츠주문제작") as Record<string, unknown>;
  assert.equal(kept.cat1, "의류", "빈 판정이 시드 분류를 지웠다");
  assert.equal(kept.cat_path, "패션 > 의류");
  assert.equal(kept.sourcing_fit, 0);
  assert.equal(kept.is_product, 0);
  assert.equal(kept.source, "rule:service");
  const fresh = database.prepare("SELECT cat1, sourcing_fit FROM keyword_category WHERE keyword=?").get("거북이분양") as Record<string, unknown>;
  assert.equal(fresh.cat1, "");
  assert.equal(fresh.sourcing_fit, 0);
});

test("LLM 판정은 분류를 갱신하고, 분류가 비면 기존 것을 남긴다", () => {
  const database = db();
  database
    .prepare("INSERT INTO keyword_category(keyword, cat1, source) VALUES(?,?,?)")
    .run("캠핑의자", "스포츠/레저", "seed:d2");
  persistClassifications(database, [
    { keyword: "캠핑의자", cat1: "캠핑용품", cat2: "의자", source: "ollama:gemma4:12b", confidence: 0.98, isProduct: true, sourcingFit: true },
    { keyword: "수저통", cat1: "", cat2: null, source: "ollama:gemma4:12b", confidence: 0.9, isProduct: true, sourcingFit: true },
  ]);
  const camp = database.prepare("SELECT cat1, cat2, cat_path, sourcing_fit FROM keyword_category WHERE keyword=?").get("캠핑의자") as Record<string, unknown>;
  assert.deepEqual([camp.cat1, camp.cat2, camp.cat_path, camp.sourcing_fit], ["캠핑용품", "의자", "캠핑용품 > 의자", 1]);
  const spoon = database.prepare("SELECT cat1, cat_path, is_product FROM keyword_category WHERE keyword=?").get("수저통") as Record<string, unknown>;
  assert.equal(spoon.cat1, "");
  assert.equal(spoon.cat_path, null);
  assert.equal(spoon.is_product, 1);
});

/**
 * 수집 끝 채점 저장 — `runSourcingCollection` 이 마지막에 부르는 그 함수다.
 * 화면·자동 선택은 이 표만 읽으므로, **저장 건수와 뺀 수**가 여기서 맞아야 한다.
 */
function scoringDb(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  database.exec(`
    CREATE TABLE keyword_daily (snapshot_date TEXT, keyword TEXT, total_qc INTEGER, pl_avg_depth REAL DEFAULT 8,
      mobile_clk REAL DEFAULT 10, pc_clk REAL DEFAULT 1, bid1 INTEGER, bid3 INTEGER DEFAULT 1500, seed TEXT DEFAULT '주방');
    CREATE TABLE keyword_category (keyword TEXT PRIMARY KEY, is_product INTEGER, sourcing_fit INTEGER, news_share REAL, adult INTEGER);
    CREATE TABLE seed_universe (seed TEXT PRIMARY KEY, cat1 TEXT, cat2 TEXT, active INTEGER, path TEXT);
    INSERT INTO seed_universe VALUES ('주방', '주방용품', '조리용품', 1, '주방용품 > 조리용품 > 조리도구');
  `);
  const day = database.prepare("INSERT INTO keyword_daily(snapshot_date, keyword, total_qc) VALUES('2026-09-20', ?, 12000)");
  const cat = database.prepare("INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES(?, 1, 1)");
  const supply = database.prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES('2026-09-20', ?, 'supply', 30)");
  for (const keyword of ["수저통", "칼꽂이", "맥세이프보조배터리"]) {
    day.run(keyword);
    cat.run(keyword);
    supply.run(keyword);
  }
  // 분류를 못 받은 키워드 — 풀 조인에서 사라지므로 수를 따로 센다.
  day.run("아직분류전");
  database.prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES('2026-09-20', ?, 'supply', 30)").run("아직분류전");
  return database;
}

test("🔴 수집이 끝나면 점수를 저장한다 — 건수·법무 제외·미분류를 숨기지 않는다", () => {
  const database = scoringDb();
  const first = storeKeywordScores(database, "2026-09-20");
  assert.equal(first.stored, 2, "수저통·칼꽂이");
  assert.equal(first.legalExcluded, 1, "맥세이프보조배터리(전기용품 인증)");
  assert.equal(first.unclassified, 1, "아직분류전");
  const run = database.prepare("SELECT stored, legal_excluded, unclassified, scored_at FROM keyword_score_run WHERE snapshot_date=?").get("2026-09-20") as Record<string, unknown>;
  assert.deepEqual([run.stored, run.legal_excluded, run.unclassified], [2, 1, 1]);
  assert.ok(String(run.scored_at).length > 0);
  const stored = database.prepare("SELECT keyword, score, coverage, verdict_auto, verdict_screen, components FROM keyword_score WHERE legal_blocked=0 ORDER BY keyword").all() as unknown as Record<string, unknown>[];
  assert.deepEqual(stored.map((row) => row.keyword), ["수저통", "칼꽂이"]);
  assert.ok((stored[0].score as number) > 0, "점수가 굳어 있다");
  assert.ok((stored[0].coverage as number) > 0, "근거 비율이 굳어 있다");
  assert.ok(JSON.parse(String(stored[0].components)).length > 0, "성분 근거가 함께 저장된다");
  // 🔴 채점 직전에 추천 풀(법무 제외 뺀 2개)의 신호 7종을 굳히고, 사유 카드를 reasons 열에 계약 모양(필드 4개)으로 적는다
  assert.deepEqual(first.signals.ok ? first.signals.stored.keywords : first.signals.reason, 2);
  const signalRows = database.prepare("SELECT keyword, signal, score, evidence FROM keyword_signal WHERE snapshot_date=? ORDER BY keyword, signal").all("2026-09-20") as unknown as { keyword: string; signal: string; score: number | null; evidence: string }[];
  assert.equal(signalRows.length, 12, "키워드 2 × 신호 6(가격 여유 2026-10-11 폐기)");
  assert.ok(signalRows.every((row) => row.evidence.length > 0), "모름이어도 무엇이 없는지 문장이 있다");
  const reasonsOf = (keyword: string) =>
    JSON.parse(String((database.prepare("SELECT reasons FROM keyword_score WHERE keyword=?").get(keyword) as { reasons: string }).reasons)) as Record<string, unknown>[];
  const spoon = reasonsOf("수저통");
  assert.ok(spoon.length > 0);
  assert.ok(spoon.every((r) => Object.keys(r).sort().join(",") === "asOf,signal,text,tone"), JSON.stringify(spoon));
  // 재료가 한 스냅샷뿐인 픽스처 — 판매 기록 없음은 모름 줄로 남는다
  assert.ok(spoon.some((r) => r.signal === "myResults" && r.tone === "unknown" && /판매 기록 없음/.test(String(r.text))));
  assert.deepEqual(reasonsOf("맥세이프보조배터리"), [], "법무 제외는 풀 밖이라 사유 카드가 없다");

  // 같은 스냅샷을 다시 채점하면 갈아 끼운다 — 사라진 키워드가 남지 않는다.
  database.prepare("DELETE FROM keyword_daily WHERE keyword=?").run("칼꽂이");
  const again = storeKeywordScores(database, "2026-09-20");
  assert.equal(again.stored, 1);
  const rows = database.prepare("SELECT keyword FROM keyword_score WHERE legal_blocked=0").all() as unknown as { keyword: string }[];
  assert.deepEqual(rows.map((r) => r.keyword), ["수저통"]);
  const signalKeywords = database.prepare("SELECT DISTINCT keyword FROM keyword_signal WHERE snapshot_date=?").all("2026-09-20") as unknown as { keyword: string }[];
  assert.deepEqual(signalKeywords.map((r) => r.keyword), ["수저통"], "신호도 스냅샷째 갈아 끼운다");
  database.close();
});

test("🔴 신호 계산이 실패해도 그날 채점은 계속한다 — 풀 키워드는 '계산했으나 실패'(미확인 + 사유)로 채점·저장, 사유는 결과에", () => {
  const database = scoringDb();
  // 주문 장부 표가 옛 모양(열 없음) — 신호 계산(내 판매 결과)의 준비 단계에서 던진다. 채점 자체는 이 표를 읽지 않는다.
  database.exec("CREATE TABLE ops_order_line (x INTEGER)");
  const result = storeKeywordScores(database, "2026-09-20");
  assert.equal(result.signals.ok, false);
  assert.match(result.signals.ok ? "" : result.signals.reason, /no such column/);
  assert.equal(result.stored, 2, "채점은 신호 없이 진행됐다");
  // 실패 신호를 저장해 검색 행(keywordLookup)도 같은 판정을 받는다
  const signalRows = database.prepare("SELECT keyword, score, evidence FROM keyword_signal WHERE snapshot_date='2026-09-20'").all() as unknown as { keyword: string; score: number | null; evidence: string }[];
  assert.equal(signalRows.length, 12);
  assert.ok(signalRows.every((r) => r.score == null && /^신호 계산 실패 — no such column/.test(r.evidence)));
  const stored = database.prepare("SELECT reasons, components FROM keyword_score WHERE keyword='수저통'").get() as { reasons: string; components: string };
  const reasons = JSON.parse(stored.reasons) as { tone: string; text: string }[];
  assert.equal(reasons.length, 6);
  assert.ok(reasons.every((r) => r.tone === "unknown" && /신호 계산 실패/.test(r.text)));
  // 풀 키워드는 계산 대상이었으므로 신호 성분이 미확인으로 분모에 남는다(신호 행 없음 = 계산 대상 아님과 다르다)
  const components = JSON.parse(stored.components) as { key: string; value: number | null; raw: string }[];
  const velocity = components.find((c) => c.key === "salesVelocity");
  assert.ok(velocity && velocity.value === null && /신호 계산 실패/.test(velocity.raw));
  database.close();
});

void row;

// ─────────────────────────────────────────────────────────────────────────
// 실제 카테고리 예측 — 채점 저장 뒤 쿠팡 카테고리 추천으로 계보를 바로잡는다(쿠팡 실호출 없음, 가짜 예측기)
// ─────────────────────────────────────────────────────────────────────────

const DAY = "2026-09-23";
const AT = new Date("2026-09-23T09:00:00.000Z");

const cat = (code: number, name: string, child: CoupangCategoryNode[] = []): CoupangCategoryNode => ({
  displayItemCategoryCode: code,
  name,
  status: "ACTIVE",
  child,
});

/** 쿠팡 전체 트리 축소판 — 예측 id 를 경로로 푸는 데 쓴다 */
const COUPANG_TREE = cat(0, "ROOT", [
  cat(1, "자동차용품", [
    cat(2, "매트/시트/쿠션", [cat(3, "바닥매트/카매트")]),
    cat(4, "차량용디지털기기", [cat(5, "후방카메라/감지기", [cat(6, "후방카메라")]), cat(7, "차량용거치대")]),
  ]),
  cat(10, "주방용품", [cat(11, "주방수납/정리", [cat(12, "수저통/수저집")]), cat(13, "조리용품", [cat(14, "칼/가위/칼꽂이")])]),
  cat(20, "생활용품", [cat(21, "생활잡화", [cat(22, "매트", [cat(23, "층간소음매트")])])]),
  cat(30, "가전디지털", [cat(31, "조명", [cat(32, "캠핑랜턴")])]),
]);

/** 수집 시드 계보 — 층간소음매트·후방카메라는 차량 매트 시드에서 발견됐다(네이버 연관어). 캠핑랜턴은 사용자 추가 시드. */
function predictDb(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  database.exec(`
    CREATE TABLE keyword_daily (snapshot_date TEXT, keyword TEXT, total_qc INTEGER, pl_avg_depth REAL DEFAULT 8,
      mobile_clk REAL DEFAULT 10, pc_clk REAL DEFAULT 1, bid1 INTEGER, bid3 INTEGER DEFAULT 1500, seed TEXT);
    CREATE TABLE keyword_category (keyword TEXT PRIMARY KEY, is_product INTEGER, sourcing_fit INTEGER, news_share REAL, adult INTEGER);
    CREATE TABLE seed_universe (seed TEXT PRIMARY KEY, source TEXT NOT NULL, cat1 TEXT, cat2 TEXT, active INTEGER, path TEXT);
    INSERT INTO seed_universe VALUES
      ('차량매트', 'd3', '자동차용품', '매트/시트/쿠션', 1, '자동차용품 > 매트/시트/쿠션 > 바닥매트/카매트'),
      ('주방', 'd3', '주방용품', '조리용품', 1, '주방용품 > 조리용품 > 조리도구'),
      ('캠핑랜턴', 'custom', NULL, NULL, 1, '사용자 추가');
  `);
  const add = (keyword: string, seed: string, qc: number) => {
    database.prepare("INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, seed) VALUES(?, ?, ?, ?)").run(DAY, keyword, qc, seed);
    database.prepare("INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES(?, 1, 1)").run(keyword);
    database
      .prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES(?, ?, 'supply', 30)")
      .run(DAY, keyword);
  };
  add("층간소음매트", "차량매트", 30_000);
  add("후방카메라", "차량매트", 25_000);
  add("수저통", "주방", 20_000);
  add("칼꽂이", "주방", 15_000);
  add("주방매트", "주방", 12_000);
  add("캠핑랜턴", "캠핑랜턴", 10_000);
  add("맥세이프보조배터리", "주방", 9_000); // 법무 차단(전기용품) — 예측 대상이 아니다
  return database;
}

const PREDICTIONS: Record<string, CoupangResult<CategoryPrediction>> = {
  층간소음매트: { ok: true, data: { id: "23", name: "층간소음매트" } },
  후방카메라: { ok: true, data: { id: "6", name: "후방카메라" } },
  수저통: { ok: true, data: { id: "12", name: "수저통/수저집" } },
  칼꽂이: { ok: false, status: 500, reason: "일시 장애" },
  주방매트: { ok: true, data: { id: "999", name: "트리에없는분류" } },
  캠핑랜턴: { ok: true, data: { id: "32", name: "캠핑랜턴" } },
};

function fakeDeps(over: Partial<CategoryPredictDeps> = {}) {
  const asked: string[] = [];
  const waits: number[] = [];
  const deps: CategoryPredictDeps = {
    predict: async (name) => {
      asked.push(name);
      return PREDICTIONS[name] ?? { ok: false, status: 200, reason: `테스트 표에 없는 키워드 ${name}` };
    },
    tree: COUPANG_TREE,
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
    throttleMs: 7,
    now: () => AT,
    ...over,
  };
  return { deps, asked, waits };
}

const predictRow = (database: DatabaseSync, keyword: string) =>
  database
    .prepare(
      `SELECT category_id, category_path, top_category, mid_category, status, reason, predicted_at, retry_after
         FROM keyword_category_predict WHERE keyword=?`,
    )
    .get(keyword) as Record<string, unknown> | undefined;

const DAY_MS = 86_400_000;

test("🔴 카테고리 예측은 키워드당 한 번 — 확정은 재사용, 일시 오류는 다음 수집, 확정 실패는 30일 뒤에 다시 묻는다", async () => {
  const database = predictDb();
  storeKeywordScores(database, DAY);
  const { deps, asked, waits } = fakeDeps();

  const first = await predictKeywordCategories(database, DAY, deps);
  assert.deepEqual(
    [...asked].sort(),
    ["수저통", "주방매트", "층간소음매트", "칼꽂이", "캠핑랜턴", "후방카메라"].sort(),
    "법무 차단(맥세이프보조배터리)은 묻지 않는다",
  );
  assert.deepEqual([first.targets, first.predicted, first.failed, first.stopped], [6, 4, 2, null]);
  assert.deepEqual(waits, [7, 7, 7, 7, 7], "호출 사이마다 간격을 둔다(첫 호출 앞은 없음)");
  assert.match(first.note, /확정 4건 · 실패 2건/);

  assert.deepEqual(
    { ...predictRow(database, "수저통") },
    {
      category_id: "12",
      category_path: "주방용품 > 주방수납/정리 > 수저통/수저집",
      top_category: "주방용품",
      mid_category: "주방수납/정리",
      status: "ok",
      reason: null,
      predicted_at: AT.toISOString(),
      retry_after: null,
    },
  );
  const transient = predictRow(database, "칼꽂이")!;
  assert.deepEqual([transient.status, transient.reason, transient.retry_after], ["failed", "HTTP 500 — 일시 장애", null]);
  const unknownId = predictRow(database, "주방매트")!;
  assert.deepEqual([unknownId.status, unknownId.category_id, unknownId.category_path], ["failed", "999", null]);
  assert.match(String(unknownId.reason), /999\(트리에없는분류\)가 쿠팡 카테고리 트리에 없어/);
  assert.equal(unknownId.retry_after, new Date(AT.getTime() + CATEGORY_PREDICT_RETRY_DAYS * DAY_MS).toISOString());

  // 두 번째 수집 — 확정분은 다시 묻지 않는다. 일시 오류(5xx)만 다시 묻고, 확정 실패(트리에 없음)는 기다린다.
  asked.length = 0;
  const second = await predictKeywordCategories(database, DAY, deps);
  assert.deepEqual(asked, ["칼꽂이"]);
  assert.equal(second.targets, 1);

  // 30일이 지나면 확정 실패도 다시 묻는다.
  asked.length = 0;
  const later = new Date(AT.getTime() + (CATEGORY_PREDICT_RETRY_DAYS + 1) * DAY_MS);
  await predictKeywordCategories(database, DAY, { ...deps, now: () => later });
  assert.deepEqual([...asked].sort(), ["주방매트", "칼꽂이"]);
  database.close();
});

test("🔴 검색 키워드 1건 카테고리 — 수집과 같은 캐시·규칙: 확정은 재사용, 확정 실패는 재질문 전까지 저장분, 트리는 예측 성공 때만", async () => {
  const database = new DatabaseSync(":memory:");
  const asked: string[] = [];
  let treeLoads = 0;
  const deps = {
    predict: async (name: string) => {
      asked.push(name);
      return PREDICTIONS[name] ?? { ok: false as const, status: 200, reason: `쿠팡이 카테고리를 추천하지 못했습니다(FAILURE) — ${name}` };
    },
    loadTree: async () => {
      treeLoads += 1;
      return COUPANG_TREE;
    },
    now: () => AT,
  };

  // 수집된 적 없는 키워드도 묻고 적는다(keyword_score 에 없어도)
  const first = await predictKeywordCategory(database, "층간소음매트", deps);
  assert.equal(first.cached, false);
  assert.deepEqual(
    { ...first.row },
    {
      keyword: "층간소음매트",
      status: "ok",
      categoryId: "23",
      categoryPath: "생활용품 > 생활잡화 > 매트 > 층간소음매트",
      top: "생활용품",
      mid: "생활잡화",
      predictedAt: AT.toISOString(),
      reason: null,
      retryAfter: null,
    },
  );
  assert.equal(predictRow(database, "층간소음매트")?.status, "ok", "수집과 같은 표에 적는다");
  assert.equal(treeLoads, 1);

  // 확정분은 다시 묻지 않는다
  const again = await predictKeywordCategory(database, "층간소음매트", deps);
  assert.equal(again.cached, true);
  assert.deepEqual({ ...again.row }, { ...first.row });
  assert.deepEqual(asked, ["층간소음매트"]);

  // 추천 못 함(확정 실패) — 트리를 읽지 않고, 재질문 시각 전에는 저장분(사유 그대로)을 돌려준다
  const miss = await predictKeywordCategory(database, "원피스", deps);
  assert.equal(miss.row.status, "failed");
  assert.match(String(miss.row.reason), /HTTP 200 — 쿠팡이 카테고리를 추천하지 못했습니다/);
  assert.equal(miss.row.retryAfter, new Date(AT.getTime() + CATEGORY_PREDICT_RETRY_DAYS * DAY_MS).toISOString());
  assert.equal(treeLoads, 1, "예측이 실패하면 전체 트리를 읽지 않는다");
  const missAgain = await predictKeywordCategory(database, "원피스", deps);
  assert.deepEqual([missAgain.cached, missAgain.row.reason], [true, miss.row.reason]);
  const later = new Date(AT.getTime() + (CATEGORY_PREDICT_RETRY_DAYS + 1) * DAY_MS);
  assert.equal((await predictKeywordCategory(database, "원피스", { ...deps, now: () => later })).cached, false, "재질문 시각이 지나면 다시 묻는다");

  // 일시 오류는 저장분으로 막지 않는다 — 다음 검색에서 다시 묻는다
  asked.length = 0;
  await predictKeywordCategory(database, "칼꽂이", deps);
  const retry = await predictKeywordCategory(database, "칼꽂이", deps);
  assert.equal(retry.cached, false);
  assert.deepEqual(asked, ["칼꽂이", "칼꽂이"]);
  assert.equal(retry.row.reason, "HTTP 500 — 일시 장애");
  database.close();
});

test("일시 오류(네트워크·429·5xx)와 확정 실패(추천 못 함·그 밖의 4xx)를 가른다", async () => {
  const database = predictDb();
  storeKeywordScores(database, DAY);
  const answers: Record<string, CoupangResult<CategoryPrediction>> = {
    층간소음매트: { ok: false, status: null, reason: "fetch failed" },
    후방카메라: { ok: false, status: 429, reason: "Too Many Requests" },
    수저통: { ok: false, status: 503, reason: "Service Unavailable" },
    칼꽂이: { ok: false, status: 200, reason: "쿠팡이 카테고리를 추천하지 못했습니다(FAILURE)" },
    주방매트: { ok: false, status: 400, reason: "잘못된 요청" },
    캠핑랜턴: { ok: true, data: { id: "32", name: "캠핑랜턴" } },
  };
  const { deps } = fakeDeps({ predict: async (name) => answers[name] });
  await predictKeywordCategories(database, DAY, deps);
  const retryAfter = (keyword: string) => predictRow(database, keyword)?.retry_after ?? null;
  for (const keyword of ["층간소음매트", "후방카메라", "수저통"]) assert.equal(retryAfter(keyword), null, `${keyword} 는 일시 오류`);
  for (const keyword of ["칼꽂이", "주방매트"]) assert.ok(retryAfter(keyword), `${keyword} 는 확정 실패`);
  database.close();
});

test("🔴 1단계뿐인 예측은 계보로 쓰지 않는다 — 확정 실패로 남기고 분류 대기(소속 없음)로 둔다", async () => {
  const database = predictDb();
  storeKeywordScores(database, DAY);
  // id 10 = "주방용품" — 상위만 있고 중위가 없다.
  const { deps } = fakeDeps({
    predict: async (name) => (name === "수저통" ? { ok: true, data: { id: "10", name: "주방용품" } } : PREDICTIONS[name]),
  });
  await predictKeywordCategories(database, DAY, deps);
  const shallow = predictRow(database, "수저통")!;
  assert.deepEqual([shallow.status, shallow.top_category, shallow.mid_category], ["failed", null, null]);
  assert.match(String(shallow.reason), /1단계\(주방용품\)뿐이라 상위·중위를 정할 수 없음/);
  assert.ok(shallow.retry_after, "같은 답이 올 확정 실패 — 30일 뒤에 다시 묻는다");

  const markets = CURATED_MARKETS.filter((market) => ["주방용품", "차량용품"].includes(market.label));
  applyPredictedCategories(database, DAY, { markets, excluded: buildCuratedTree(COUPANG_TREE, markets, judge).excluded });
  const spoon = database
    .prepare("SELECT top_category, mid_category, category_source, scope_blocked FROM keyword_score WHERE snapshot_date=? AND keyword=?")
    .get(DAY, "수저통") as Record<string, unknown>;
  // 발굴 시드 '주방'의 계보(주방용품 › 조리용품)를 물려받지 않는다 — 키워드 자신이 시드가 아니다
  assert.deepEqual({ ...spoon }, { top_category: null, mid_category: null, category_source: null, scope_blocked: 0 });
  database.close();
});

test("🔴 채점 저장의 소속은 세 화면과 같은 식 — 쿠팡 판정 → 키워드 자신인 시드 계보 → 분류 대기. 분류 대기도 추천에 소속 없이 나온다", async () => {
  const database = predictDb();
  // 키워드 자신이 큐레이션 시드인 행(시드 '주방' 자신)
  database.prepare("INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, seed) VALUES(?, '주방', 11000, '주방')").run(DAY);
  database.prepare("INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES('주방', 1, 1)").run();
  database.prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES(?, '주방', 'supply', 30)").run(DAY);
  storeKeywordScores(database, DAY);
  const read = (keyword: string) =>
    ({ ...(database
      .prepare("SELECT top_category, mid_category, category_source FROM keyword_score WHERE snapshot_date=? AND keyword=?")
      .get(DAY, keyword) as Record<string, unknown>) });
  assert.deepEqual(read("주방"), { top_category: "주방용품", mid_category: "조리용품", category_source: "seed" });
  assert.deepEqual(read("층간소음매트"), { top_category: null, mid_category: null, category_source: null }, "발굴 시드 '차량매트'의 자동차용품을 물려받지 않는다");

  await predictKeywordCategories(database, DAY, fakeDeps().deps);
  const markets = CURATED_MARKETS.filter((market) => ["주방용품", "차량용품"].includes(market.label));
  const applied = applyPredictedCategories(database, DAY, { markets, excluded: buildCuratedTree(COUPANG_TREE, markets, judge).excluded });
  assert.deepEqual([applied.seed, applied.pending], [1, 2], "자기 시드 계보 = 주방 · 분류 대기 = 칼꽂이(일시 오류)·주방매트(트리에 없음)");
  // 분류 대기는 풀에서 빠지지 않는다(풀 판정은 발굴 시드 계보 그대로) — 소속 없이 추천에 나온다
  const recommended = recommendKeywords(database, { limit: 10, lane: "screen" });
  const knife = recommended.rows.find((row) => row.keyword === "칼꽂이");
  assert.ok(knife, "분류 대기 키워드가 추천에서 사라지면 안 된다");
  assert.deepEqual([knife.top, knife.mid], [null, null]);
  database.close();
});

test("예측 상한은 점수순 — 캐시가 없는 것만 위에서부터 N개", async () => {
  const database = predictDb();
  storeKeywordScores(database, DAY);
  const order = (
    database
      .prepare(
        `SELECT keyword FROM keyword_score WHERE snapshot_date=? AND legal_blocked=0
          ORDER BY score DESC, monthly_qc DESC, keyword ASC`,
      )
      .all(DAY) as { keyword: string }[]
  ).map((row) => row.keyword);
  const { deps, asked } = fakeDeps({ limit: 2 });
  await predictKeywordCategories(database, DAY, deps);
  assert.deepEqual(asked, order.slice(0, 2));
  asked.length = 0;
  await predictKeywordCategories(database, DAY, deps);
  // 확정된 것은 다시 묻지 않는다 — 다음 순번이 올라온다.
  const confirmed = order.slice(0, 2).filter((keyword) => predictRow(database, keyword)?.status === "ok");
  assert.ok(confirmed.length > 0);
  assert.ok(asked.every((keyword) => !confirmed.includes(keyword)), JSON.stringify(asked));
  database.close();
});

test("🔴 인증 오류(401)·키 없음이면 즉시 멈추고 사유를 남긴다 — 남은 키워드는 다음 수집이 묻는다", async () => {
  const database = predictDb();
  storeKeywordScores(database, DAY);
  let calls = 0;
  const { deps, asked } = fakeDeps();
  deps.predict = async (name) => {
    asked.push(name);
    calls += 1;
    return calls === 2 ? { ok: false, status: 401, reason: "Unauthorized" } : PREDICTIONS[name];
  };
  const result = await predictKeywordCategories(database, DAY, deps);
  assert.equal(asked.length, 2, "401 뒤로는 묻지 않는다");
  assert.equal(result.stopped, "HTTP 401 — Unauthorized");
  assert.match(result.note, /중단\(인증·키 오류, 남은 4건은 다음 수집\)/);
  assert.equal(predictRow(database, asked[1])?.reason, "HTTP 401 — Unauthorized");
  assert.equal((database.prepare("SELECT COUNT(*) AS n FROM keyword_category_predict").get() as { n: number }).n, 2);

  // 키가 없을 때도 남은 키워드가 전부 같은 이유로 실패한다 — 한 번에 멈춘다.
  const noKey = fakeDeps({ predict: async () => ({ ok: false, status: null, reason: "쿠팡 API 키가 .env 에 없습니다" }) });
  const stopped = await predictKeywordCategories(database, DAY, noKey.deps);
  assert.equal(stopped.targets > 1, true);
  assert.equal(stopped.stopped, "쿠팡 API 키가 .env 에 없습니다");
  assert.equal(stopped.predicted + stopped.failed, 1);
  database.close();
});

test("🔴 계보를 실제 카테고리로 갈아 끼우고, 큐레이션 밖·제외 하위는 사유와 함께 추천에서 뺀다", async () => {
  const database = predictDb();
  storeKeywordScores(database, DAY);
  await predictKeywordCategories(database, DAY, fakeDeps().deps);
  const markets = CURATED_MARKETS.filter((market) => ["주방용품", "차량용품"].includes(market.label));
  const scope = { markets, excluded: buildCuratedTree(COUPANG_TREE, markets, judge).excluded };

  const scores = () => database.prepare("SELECT keyword, score, coverage, verdict_screen FROM keyword_score ORDER BY keyword").all();
  const scoresBefore = scores();
  const applied = applyPredictedCategories(database, DAY, scope);
  assert.deepEqual(applied, { predicted: 4, seed: 0, pending: 2, scopeExcluded: 2 });
  assert.deepEqual(scores(), scoresBefore, "점수·판정은 건드리지 않는다");

  const read = (keyword: string) => ({
    ...(database
      .prepare(
        "SELECT top_category, mid_category, category_source, scope_blocked, scope_reason FROM keyword_score WHERE snapshot_date=? AND keyword=?",
      )
      .get(DAY, keyword) as Record<string, unknown>),
  });
  assert.deepEqual(read("수저통"), {
    top_category: "주방용품",
    mid_category: "주방수납/정리",
    category_source: "coupang-predict",
    scope_blocked: 0,
    scope_reason: null,
  });
  assert.deepEqual(read("층간소음매트"), {
    top_category: "생활용품",
    mid_category: "생활잡화",
    category_source: "coupang-predict",
    scope_blocked: 1,
    scope_reason: "실제 카테고리 생활용품 > 생활잡화 > 매트 > 층간소음매트 — 큐레이션 밖",
  });
  const camera = read("후방카메라");
  assert.deepEqual([camera.top_category, camera.mid_category, camera.scope_blocked], ["자동차용품", "차량용디지털기기", 1]);
  assert.match(String(camera.scope_reason), /^실제 카테고리가 제외 하위\(자동차용품 > 차량용디지털기기 > 후방카메라\/감지기 — 전파법/);
  // 사용자 추가 시드는 큐레이션 밖이어도 뺄 수 없다 — 계보만 실제 카테고리로 바뀐다.
  assert.deepEqual(read("캠핑랜턴"), {
    top_category: "가전디지털",
    mid_category: "조명",
    category_source: "coupang-predict",
    scope_blocked: 0,
    scope_reason: null,
  });
  // 예측이 실패한 키워드는 분류 대기(소속 없음) — 발굴 시드 계보를 물려받지 않는다.
  assert.deepEqual(read("칼꽂이"), {
    top_category: null,
    mid_category: null,
    category_source: null,
    scope_blocked: 0,
    scope_reason: null,
  });
  assert.equal(read("맥세이프보조배터리").category_source, null, "법무 차단 행은 계보가 없다");

  // 추천은 법무 차단과 같은 방식으로 뺀다 — 뺀 수를 따로 센다.
  const recommended = recommendKeywords(database, { limit: 10, lane: "screen" });
  assert.deepEqual(recommended.rows.map((row) => row.keyword).sort(), ["수저통", "주방매트", "칼꽂이", "캠핑랜턴"].sort());
  assert.equal(recommended.totals.scopeExcluded, 2);
  assert.equal(recommended.totals.legalExcluded, 1);
  assert.equal(recommended.poolSize, 4);
  const spoon = recommended.rows.find((row) => row.keyword === "수저통")!;
  assert.deepEqual([spoon.top, spoon.mid], ["주방용품", "주방수납/정리"], "추천 표의 상위·중위가 실제 카테고리다");

  // 다음 채점 저장은 같은 소속 식이라 확정된 쿠팡 판정을 바로 적는다(범위 판정은 계보 교체가 다시 잰다) — 추가 호출 없이.
  storeKeywordScores(database, DAY);
  assert.equal(read("수저통").category_source, "coupang-predict");
  assert.equal(read("층간소음매트").scope_blocked, 0, "범위 제외는 계보 교체 몫");
  assert.deepEqual(applyPredictedCategories(database, DAY, scope), applied);
  assert.equal(read("수저통").category_source, "coupang-predict");

  // 켜진 시장이 바뀌면 범위도 다시 잰다 — 차량용품을 끄면 차량 경로도 큐레이션 밖이다.
  const kitchenOnly = CURATED_MARKETS.filter((market) => market.label === "주방용품");
  const narrowed = applyPredictedCategories(database, DAY, {
    markets: kitchenOnly,
    excluded: buildCuratedTree(COUPANG_TREE, kitchenOnly, judge).excluded,
  });
  assert.equal(narrowed.scopeExcluded, 2);
  assert.equal(
    read("후방카메라").scope_reason,
    "실제 카테고리 자동차용품 > 차량용디지털기기 > 후방카메라/감지기 > 후방카메라 — 큐레이션 밖",
  );
  database.close();
});

import { classifyInBatches } from "../lib/sourcingCollector.ts";

test("🔴 LLM 분류 — 묶음 하나가 실패해도 나머지는 분류하고, 실패한 묶음은 한 번 다시 부른다(3일 연속 '분류 생략' 사고 2026-09-23~25)", async () => {
  const keywords = Array.from({ length: 35 }, (_, i) => `k${i}`);
  const calls: string[][] = [];
  const done: string[] = [];
  const result = (batch: readonly string[]) => ({ items: batch.map((keyword) => ({ keyword, isProduct: true, sourcingFit: true, category: "", subcategory: "", confidence: 1 })), provider: "ollama", model: "m" });
  const run = await classifyInBatches(
    keywords,
    {
      classify: async (batch) => {
        calls.push([...batch]);
        // 두 번째 묶음(k10~k19)은 늘 실패, 세 번째 묶음은 첫 시도만 실패
        if (batch[0] === "k10") throw new Error("Expected ',' or '}' after property value in JSON");
        if (batch[0] === "k20" && calls.filter((c) => c[0] === "k20").length === 1) throw new Error("Ollama 연결 실패 — fetch failed");
        return result(batch);
      },
      sleep: async () => undefined,
    },
    (r) => done.push(...r.items.map((i) => i.keyword)),
  );
  assert.equal(calls[0]?.length, 10, "묶음은 10개");
  assert.deepEqual(run, { failedBatches: 1, succeededBatches: 3, firstFailure: "Expected ',' or '}' after property value in JSON" });
  assert.equal(done.length, 25, "실패한 묶음 10개만 빠진다");
  assert.ok(!done.includes("k10") && done.includes("k20") && done.includes("k34"));
});

test("LLM 분류 — 처음 3묶음이 연달아 실패하면 남은 묶음을 부르지 않고 사유로 던진다", async () => {
  let n = 0;
  await assert.rejects(
    classifyInBatches(Array.from({ length: 100 }, (_, i) => `k${i}`), { classify: async () => { n += 1; throw new Error("Ollama 연결 실패"); }, sleep: async () => undefined }, () => undefined),
    /처음 3묶음 연속 실패 — Ollama 연결 실패/,
  );
  assert.equal(n, 6, "3묶음 × 2번 시도");
});
