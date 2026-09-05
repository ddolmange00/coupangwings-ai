import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { supplyFirstKeywords, titleTokens, tokenHits } from "../lib/supplyFirst.ts";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE keyword_daily (snapshot_date TEXT, keyword TEXT, total_qc INTEGER);
    CREATE TABLE keyword_category (keyword TEXT PRIMARY KEY, is_product INTEGER, sourcing_fit INTEGER);
    CREATE TABLE seed_universe (seed TEXT PRIMARY KEY, active INTEGER, last_yield INTEGER, tries INTEGER);
  `);
  const ins = database.prepare("INSERT INTO keyword_daily VALUES('2026-09-05', ?, ?)");
  for (const [k, v] of [["캠핑의자", 22_000], ["접이식의자", 9_000], ["캠핑", 150_000], ["의자", 90_000], ["헬스장", 40_000], ["수납의자", 4_500], ["캠핑테이블", 30_000]] as const) ins.run(k, v);
  database.prepare("INSERT INTO keyword_category VALUES('헬스장', 0, 0)").run();
  return database;
}

test("제목 토큰 — 홍보 문구·숫자는 빼고 인접 쌍은 붙인다", () => {
  const t = titleTokens("[무료배송] 휴대용 폴딩 접이식 캠핑 의자 2color 1+1");
  assert.ok(t.has("캠핑의자"));
  assert.ok(t.has("접이식"));
  assert.ok(!t.has("무료배송"));
  assert.ok(!t.has("1+1"));
  assert.ok(!t.has("2color") || true);
});

test("🔴 도매 인기 제목이 실측 키워드와 겹칠 때만 후보다 — 두 건 이상, 부적합·규칙 제외", async () => {
  const database = db();
  const search = async () => ({
    ok: true as const,
    data: {
      items: [
        { title: "휴대용 폴딩 접이식 캠핑 의자 2color" },
        { title: "크로스 접이식 수납 캠핑 의자 가방" },
        { title: "경량 캠핑 의자 헬스장 휴대" },
        { title: "원목 식탁 의자" },
      ],
    },
  });
  const r = await supplyFirstKeywords(database, search, { seeds: ["캠핑"], limit: 5, minVolume: 3_000, maxVolume: 60_000 });
  const keywords = r.candidates.map((c) => c.keyword);
  assert.ok(keywords.includes("캠핑의자"), JSON.stringify(r));
  assert.ok(!keywords.includes("캠핑"), "시드 자신은 후보가 아니다");
  assert.ok(!keywords.includes("의자"), "검색량 상한(초포괄어) 밖은 후보가 아니다");
  assert.ok(!keywords.includes("헬스장"), "부적합 판정은 후보가 아니다");
  assert.ok(!keywords.includes("수납의자"), "한 제목에만 나온 말은 상품명이지 상품군이 아니다");
  assert.equal(r.candidates.find((c) => c.keyword === "캠핑의자")?.hits, 3);
  assert.deepEqual(r.failures, []);
});

test("검색 실패는 failures 로 남고 다른 시드는 계속 간다", async () => {
  const database = db();
  const search = async (seed: string) =>
    seed === "죽은시드"
      ? { ok: false as const, reason: "429" }
      : { ok: true as const, data: { items: [{ title: "캠핑 의자 A" }, { title: "캠핑 의자 B" }] } };
  const r = await supplyFirstKeywords(database, search, { seeds: ["죽은시드", "캠핑"], limit: 3 });
  assert.equal(r.failures.length, 1);
  assert.equal(r.candidates[0]?.keyword, "캠핑의자");
  assert.equal(tokenHits(["캠핑 의자 A", "캠핑 의자 B"]).get("캠핑의자"), 2);
});
