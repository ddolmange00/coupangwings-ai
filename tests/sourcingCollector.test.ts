import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { persistClassifications } from "../lib/sourcingCollector.ts";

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

void row;
