import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { persistClassifications, storeKeywordScores } from "../lib/sourcingCollector.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";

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

  // 같은 스냅샷을 다시 채점하면 갈아 끼운다 — 사라진 키워드가 남지 않는다.
  database.prepare("DELETE FROM keyword_daily WHERE keyword=?").run("칼꽂이");
  const again = storeKeywordScores(database, "2026-09-20");
  assert.equal(again.stored, 1);
  const rows = database.prepare("SELECT keyword FROM keyword_score WHERE legal_blocked=0").all() as unknown as { keyword: string }[];
  assert.deepEqual(rows.map((r) => r.keyword), ["수저통"]);
  database.close();
});

void row;
