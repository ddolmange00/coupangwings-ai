import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 카테고리 화면(카드·목록)의 소속 기준 — 추천·키워드 검색과 같은 식(lib/db.ts keywordLineageSql).
 * 대표님: "화면통일 매우 중요". 화면 계층(lib/db.ts)은 DB_PATH 를 읽으므로 임시 데이터 폴더에 실제 스키마(ensureSourcingDb)를 만든다.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-lineage-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

const { activeSeedTree, categoryKeywords, categoryReport, dbStatus, DB_PATH, SCREEN_SUMMARY_NOT_READY } = await import(
  "../lib/db.ts"
);
const { ensureSourcingDb, storeScreenSummaries } = await import("../lib/sourcingCollector.ts");

const DAY = "2026-09-23";

ensureSourcingDb();
{
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    INSERT INTO seed_universe(seed, source, path, cat1, cat2, first_seen) VALUES
      ('차량매트', 'd3', '자동차용품 > 매트/시트/쿠션 > 바닥매트/카매트', '자동차용품', '매트/시트/쿠션', '${DAY}'),
      ('차량용거치대', 'd3', '자동차용품 > 차량용디지털기기 > 차량용거치대', '자동차용품', '차량용디지털기기', '${DAY}'),
      ('주방', 'd3', '주방용품 > 조리용품 > 조리도구', '주방용품', '조리용품', '${DAY}'),
      ('캠핑랜턴', 'custom', '사용자 추가', NULL, NULL, '${DAY}');
  `);
  const day = db.prepare(
    `INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, mobile_clk, pl_avg_depth, seed) VALUES(?, ?, ?, 10, 6, ?)`,
  );
  const category = db.prepare(
    `INSERT INTO keyword_category(keyword, cat1, cat2, cat_path, source, is_product, sourcing_fit) VALUES(?, ?, ?, ?, ?, ?, ?)`,
  );
  const add = (keyword: string, seed: string, qc: number, llm?: [string, string | null, string], isProduct = 1) => {
    day.run(DAY, keyword, qc, seed);
    if (llm) category.run(keyword, llm[0], llm[1], llm[2], "ollama:gemma4:12b", isProduct, 1);
    else category.run(keyword, "", null, null, "seed:d3", isProduct, 1);
  };
  add("층간소음매트", "차량매트", 9_000);
  add("돗자리", "차량매트", 8_000);
  // LLM 분류가 다른 경로를 적어 두었다 — 소속은 수집 계보여야 한다.
  add("현관문도어락", "차량용거치대", 7_000, ["보안용품", "도어락", "보안용품 > 도어락"]);
  add("수저통", "주방", 6_000);
  // 사용자 추가 시드 — 계보가 없고 예측도 없다. LLM 분류가 있어도 카드에 들어가지 않는다.
  add("캠핑랜턴", "캠핑랜턴", 5_000, ["캠핑", "랜턴", "캠핑 > 랜턴"]);
  add("반도체", "주방", 5_000, undefined, 0); // 비상품 — 카드·목록 모두 빠진다
  add("검색적음", "주방", 500); // 범위(월 1,000회) 밖
  const predicted = db.prepare(
    `INSERT INTO keyword_category_predict(keyword, category_id, category_path, top_category, mid_category, predicted_at, status)
     VALUES(?, ?, ?, ?, ?, ?, ?)`,
  );
  predicted.run("층간소음매트", "23", "생활용품 > 생활잡화 > 매트 > 층간소음매트", "생활용품", "생활잡화", DAY, "ok");
  predicted.run("수저통", "12", "주방용품 > 주방수납/정리 > 수저통/수저집", "주방용품", "주방수납/정리", DAY, "ok");
  predicted.run("돗자리", null, null, null, null, DAY, "failed");
  db.close();
}

test("🔴 화면 요약은 수집 끝에 저장한 것만 읽는다 — 저장 전에는 빈 성공이 아니라 사유를 낸다", () => {
  const before = categoryReport();
  assert.equal(before.ok, false);
  if (!before.ok) assert.equal(before.reason, SCREEN_SUMMARY_NOT_READY);
  const status = dbStatus();
  assert.equal(status.exists, false);
  if (!status.exists) assert.equal(status.reason, SCREEN_SUMMARY_NOT_READY);

  const db = new DatabaseSync(DB_PATH);
  const written = storeScreenSummaries(db, DAY);
  db.close();
  assert.deepEqual(written.failed, []);
  assert.deepEqual(written.stored.map((s) => s.key), ["dbStatus", "activeSeedTree", "categoryReport"]);

  const after = dbStatus();
  assert.ok(after.exists, after.exists ? "" : after.reason);
  if (!after.exists) return;
  assert.deepEqual(after.days, [{ d: DAY, n: 7 }]);
  assert.equal(after.distinctKeywords, 7);
  assert.deepEqual([...after.seeds].sort(), ["주방", "차량매트", "차량용거치대", "캠핑랜턴"].sort());
  assert.ok(after.computedAt);

  const tree = activeSeedTree();
  assert.ok(tree.ok, tree.ok ? "" : tree.reason);
  if (!tree.ok) return;
  const kitchen = tree.data.find((row) => row.seed === "주방");
  assert.equal(kitchen?.candidates, 3, "주방 시드 아래 수저통·반도체·검색적음 3개");
});

test("🔴 카드 소속 — 쿠팡 판정이 있으면 그 상위·중위, 없으면 수집 계보. LLM 분류와 계보 없는 키워드는 소속을 만들지 않는다", () => {
  const report = categoryReport();
  assert.ok(report.ok, report.ok ? "" : report.reason);
  if (!report.ok) return;
  const groups = Object.fromEntries(
    report.data.groups.map((group) => [
      group.name,
      Object.fromEntries(group.cat2.map((mid) => [mid.name, mid.keywords])),
    ]),
  );
  assert.deepEqual(groups, {
    생활용품: { 생활잡화: 1 },
    자동차용품: { "매트/시트/쿠션": 1, 차량용디지털기기: 1 },
    주방용품: { "주방수납/정리": 1 },
  });
  assert.equal(report.data.inScope, 4);
  assert.deepEqual(report.data.bySource, { "쿠팡 판정": 2, "수집 계보": 2 });
});

test("🔴 목록은 카드와 같은 소속 — 층간소음매트는 자동차용품 구역이 아니라 생활용품 › 생활잡화에 있다", () => {
  const car = categoryKeywords("자동차용품");
  assert.ok(car.ok);
  if (!car.ok) return;
  assert.deepEqual(car.data.rows.map((row) => [row.keyword, row.cat2, row.source]), [
    ["돗자리", "매트/시트/쿠션", "seed"],
    ["현관문도어락", "차량용디지털기기", "seed"],
  ]);
  assert.deepEqual(car.data.cat2s, ["매트/시트/쿠션", "차량용디지털기기"]);

  const living = categoryKeywords("생활용품");
  assert.ok(living.ok);
  if (!living.ok) return;
  assert.deepEqual(
    living.data.rows.map((row) => [row.keyword, row.cat2, row.cat_path, row.source]),
    [["층간소음매트", "생활잡화", "생활용품 > 생활잡화 > 매트 > 층간소음매트", "coupang-predict"]],
  );

  const mats = categoryKeywords("자동차용품", "매트/시트/쿠션");
  assert.ok(mats.ok);
  if (!mats.ok) return;
  assert.deepEqual(mats.data.rows.map((row) => row.keyword), ["돗자리"]);

  const llmOnly = categoryKeywords("보안용품");
  assert.ok(llmOnly.ok);
  if (!llmOnly.ok) return;
  assert.deepEqual(llmOnly.data.rows, [], "LLM 분류 이름으로는 목록이 생기지 않는다");
});

test("카드 숫자와 목록 수가 같다 — 같은 식을 쓰므로 어긋나지 않는다", () => {
  const report = categoryReport();
  assert.ok(report.ok);
  if (!report.ok) return;
  for (const group of report.data.groups) {
    const list = categoryKeywords(group.name);
    assert.ok(list.ok);
    if (!list.ok) continue;
    assert.equal(list.data.rows.length, group.keywords, group.name);
  }
});
