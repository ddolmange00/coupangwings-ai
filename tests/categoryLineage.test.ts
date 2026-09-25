import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 카테고리 화면(카드·목록)의 소속 기준 — 추천·키워드 검색과 같은 식(lib/db.ts keywordLineageSql).
 * 대표님: "화면통일 매우 중요". 화면 계층(lib/db.ts)은 DB_PATH 를 읽으므로 임시 데이터 폴더에 실제 스키마(ensureSourcingDb)를 만든다.
 * 소속 = ① 쿠팡 판정 ② 키워드 자신이 큐레이션 시드 ③ 없으면 분류 대기 — 발굴 시드의 계보는 물려주지 않는다(2026-09-24).
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-lineage-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

const { activeSeedTree, categoryKeywords, categoryReport, dbStatus, DB_PATH, SCREEN_SUMMARY_NOT_READY } = await import(
  "../lib/db.ts"
);
const { ensureSourcingDb, predictKeywordCategories, storeScreenSummaries } = await import("../lib/sourcingCollector.ts");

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
  // 시드 '차량매트'의 연관어 — 쿠팡 판정이 실패했다. 시드 계보(자동차용품)를 물려받지 않고 분류 대기.
  add("돗자리", "차량매트", 8_000);
  // 시드 자신 — 큐레이션 계보 그대로
  add("차량매트", "차량매트", 7_500);
  // LLM 분류가 다른 경로를 적어 두었다 — LLM 분류도, 발굴 시드(차량용거치대) 계보도 소속을 만들지 않는다.
  add("현관문도어락", "차량용거치대", 7_000, ["보안용품", "도어락", "보안용품 > 도어락"]);
  // 다른 시드(차량매트)가 발견했어도 키워드 자신이 큐레이션 시드면 자기 계보
  add("차량용거치대", "차량매트", 6_500);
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
  assert.deepEqual(after.days, [{ d: DAY, n: 9 }]);
  assert.equal(after.distinctKeywords, 9);
  assert.deepEqual([...after.seeds].sort(), ["주방", "차량매트", "차량용거치대", "캠핑랜턴"].sort());
  assert.ok(after.computedAt);

  const tree = activeSeedTree();
  assert.ok(tree.ok, tree.ok ? "" : tree.reason);
  if (!tree.ok) return;
  const kitchen = tree.data.find((row) => row.seed === "주방");
  assert.equal(kitchen?.candidates, 3, "주방 시드 아래 수저통·반도체·검색적음 3개");
});

test("🔴 카드 소속 — 쿠팡 판정 → 키워드 자신인 시드의 계보. 발굴 시드 계보·LLM 분류는 소속을 만들지 않는다", () => {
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

test("🔴 목록은 카드와 같은 소속 — 연관어(돗자리·현관문도어락)는 발굴 시드의 자동차용품에 들어가지 않는다(분류 대기)", () => {
  const car = categoryKeywords("자동차용품");
  assert.ok(car.ok);
  if (!car.ok) return;
  assert.deepEqual(car.data.rows.map((row) => [row.keyword, row.cat2, row.cat_path, row.source]), [
    ["차량매트", "매트/시트/쿠션", "자동차용품 > 매트/시트/쿠션 > 바닥매트/카매트", "seed"],
    ["차량용거치대", "차량용디지털기기", "자동차용품 > 차량용디지털기기 > 차량용거치대", "seed"],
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
  assert.deepEqual(mats.data.rows.map((row) => row.keyword), ["차량매트"]);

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

test("🔴 쿠팡 판정 대상 — 켜진 시장의 분류 대기 키워드부터, 카테고리 범위 전체에서 고른다(법무 차단·확정·범위 밖 제외)", async () => {
  const db = new DatabaseSync(DB_PATH);
  // 채점 표 — 수집에서는 storeKeywordScores 가 만든다. 여기서는 대상 선택이 읽는 열만 둔다.
  db.exec(`CREATE TABLE IF NOT EXISTS keyword_score (snapshot_date TEXT, keyword TEXT, score INTEGER, legal_blocked INTEGER,
             PRIMARY KEY (snapshot_date, keyword))`);
  db.prepare("INSERT INTO keyword_score(snapshot_date, keyword, score, legal_blocked) VALUES(?, ?, ?, ?)").run(DAY, "현관문도어락", 90, 1);
  db.prepare("INSERT INTO keyword_score(snapshot_date, keyword, score, legal_blocked) VALUES(?, ?, ?, ?)").run(DAY, "캠핑랜턴", 80, 0);
  const asked: string[] = [];
  const result = await predictKeywordCategories(db, DAY, {
    predict: async (name) => {
      asked.push(name);
      return { ok: false, status: 200, reason: `테스트 — ${name}` };
    },
    tree: { displayItemCategoryCode: 0, name: "ROOT", child: [] },
    wait: async () => {},
    now: () => new Date(`${DAY}T12:00:00.000Z`),
  });
  db.close();
  // 돗자리(켜진 시장·분류 대기, 실패 캐시지만 일시 오류라 재질문) → 차량매트·차량용거치대(켜진 시장이지만 자기 시드 계보가 있다)
  // → 캠핑랜턴(사용자 추가 시드 — 켜진 시장 밖). 현관문도어락(법무 차단)·층간소음매트·수저통(확정)·반도체(비상품)·검색적음(범위 밖)은 묻지 않는다.
  assert.deepEqual(asked, ["돗자리", "차량매트", "차량용거치대", "캠핑랜턴"]);
  assert.equal(result.targets, 4);
});
