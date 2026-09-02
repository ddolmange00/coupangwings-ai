import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import {
  applyGrades,
  collectLive,
  mergeEvidence,
  resolveKeywords,
  scoreCandidate,
  EMPTY_EVIDENCE,
  type ResolveDeps,
} from "../lib/keywordResolve.ts";

const DATE = "2026-09-02";
const AT = new Date("2026-09-02T09:00:00.000Z");

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE keyword_daily (
      snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL,
      pc_qc INTEGER, mobile_qc INTEGER, total_qc INTEGER, comp_idx TEXT,
      pl_avg_depth REAL, mobile_clk REAL, pc_clk REAL, seed TEXT,
      PRIMARY KEY (snapshot_date, keyword));
    CREATE TABLE keyword_category (
      keyword TEXT PRIMARY KEY, cat1 TEXT, cat_path TEXT,
      news_share REAL, adult INTEGER, sourcing_fit INTEGER);
  `);
  ensureSourcingSchema(database);
  return database;
}

function seedKeyword(
  database: DatabaseSync,
  keyword: string,
  over: Partial<{ qc: number; depth: number; clk: number; catPath: string; newsShare: number; fit: number }> = {},
) {
  database
    .prepare(
      `INSERT INTO keyword_daily(snapshot_date, keyword, pc_qc, mobile_qc, total_qc, comp_idx, pl_avg_depth, mobile_clk, pc_clk, seed)
       VALUES(?,?,?,?,?,?,?,?,?,'')`,
    )
    .run(DATE, keyword, 1000, 2000, over.qc ?? 8_200, "낮음", over.depth ?? 4, over.clk ?? 200, 50);
  database
    .prepare(
      "INSERT OR REPLACE INTO keyword_category(keyword, cat1, cat_path, news_share, adult, sourcing_fit) VALUES(?,?,?,?,?,?)",
    )
    .run(keyword, "생활", over.catPath ?? null, over.newsShare ?? null, null, over.fit ?? null);
}

function deps(over: Partial<ResolveDeps> = {}): ResolveDeps {
  return {
    now: () => AT,
    keywordTool: async () => ({
      ok: true,
      data: [
        {
          relKeyword: "생뚱맞은키워드",
          monthlyPcQcCnt: 3_100,
          monthlyMobileQcCnt: 9_400,
          compIdx: "중간",
          plAvgDepth: 5,
          monthlyAvePcClkCnt: 40,
          monthlyAveMobileClkCnt: 260,
        },
      ],
    }),
    averagePositionBid: async () => ({
      ok: true,
      data: [
        { keyword: "생뚱맞은키워드", position: 1, bid: 4_200 },
        { keyword: "생뚱맞은키워드", position: 3, bid: 1_900 },
      ],
    }),
    keywordFingerprint: async () => ({ ok: true, data: { newsShare: 0.004 } }),
    isAdultKeyword: async () => ({ ok: true, data: false }),
    searchSupply: async () => ({ ok: true, data: { totalCount: 312 } }),
    ...over,
  };
}

test("DB에 없는 검색어도 그 자리에서 수집해 등급까지 낸다", async () => {
  const database = db();
  const result = await resolveKeywords(database, { mode: "search", query: "생뚱맞은키워드" }, deps());
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const [row] = result.data;
  assert.equal(row.origin, "live", "스냅샷에 없으면 실시간 수집으로 표시한다");
  assert.equal(row.evidence.monthlyQc, 12_500, "PC 3,100 + 모바일 9,400");
  assert.equal(row.evidence.supplyCount, 312);
  assert.equal(row.evidence.bid3, 1_900);
  assert.ok(row.score > 0);
  assert.ok(row.grade, "단건이어도 참조 컷오프로 등급이 나온다");
  assert.equal(row.missing.length, 0);
  database.close();
});

test("수집 실패는 0으로 때우지 않고 사유로 남으며 근거 비율이 떨어진다", async () => {
  const database = db();
  const result = await resolveKeywords(
    database,
    { mode: "search", query: "생뚱맞은키워드" },
    deps({
      searchSupply: async () => ({ ok: false, reason: "도매꾹 키가 없습니다" }),
      keywordFingerprint: async () => ({ ok: false, reason: "일 한도 소진" }),
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;

  assert.equal(row.evidence.supplyCount, null, "실패를 0건으로 적으면 '매입처 없음'이 된다");
  assert.deepEqual(
    row.missing.map((m) => m.field).sort(),
    ["newsShare", "supplyCount"],
  );
  assert.ok(row.scored.evidence.coverage < 1, "미확인이 근거 비율에 반영된다");
  database.close();
});

test("검색량조차 못 얻으면 빈 결과가 아니라 사유를 돌려준다", async () => {
  const database = db();
  const result = await resolveKeywords(
    database,
    { mode: "search", query: "무엇" },
    deps({ keywordTool: async () => ({ ok: false, reason: "검색광고 키가 없습니다" }) }),
  );
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.reason, /검색광고 키가 없습니다/);
  database.close();
});

test("스냅샷에 있으면 그 값을 쓰고 비어 있는 축만 실시간으로 채운다", async () => {
  const database = db();
  seedKeyword(database, "주방장갑", { qc: 8_200, depth: 4, catPath: "생활 > 주방" });

  const result = await resolveKeywords(database, { mode: "search", query: "주방장갑" }, deps());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;

  assert.equal(row.origin, "snapshot");
  assert.equal(row.category?.path, "생활 > 주방", "분류 결과가 붙는다");
  // 도매 매물수는 스냅샷에 없는 축이라 실시간 값이 들어온다.
  assert.equal(row.evidence.supplyCount, 312);
  database.close();
});

test("분야 드릴다운은 소속이 확정된 채로 같은 계약을 낸다", async () => {
  const database = db();
  seedKeyword(database, "전동드릴", { qc: 22_000 });
  database
    .prepare("INSERT INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)")
    .run(DATE, "50001027", "생활/건강 > 공구 > 전동공구", 1, "전동드릴");
  database
    .prepare("INSERT INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)")
    .run(DATE, "50001027", "생활/건강 > 공구 > 전동공구", 2, "아직안본키워드");

  const result = await resolveKeywords(
    database,
    { mode: "category", cid: "50001027", snapshotDate: DATE },
    deps(),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.data.length, 2);
  for (const row of result.data) {
    assert.equal(row.origin, "category");
    assert.equal(row.category?.cid, "50001027");
    assert.match(row.category?.path ?? "", /전동공구/, "소속이 태생부터 확정돼 있다");
  }
  // 검색량을 아직 안 모은 키워드도 목록에서 사라지지 않고 사유가 붙는다.
  const unseen = result.data.find((r) => r.keyword === "아직안본키워드")!;
  assert.equal(unseen.evidence.monthlyQc, null);
  assert.equal(unseen.missing[0].field, "monthlyQc");
  // 🔴 "모름"에 D 를 주면 "나쁨"과 구별되지 않는다 — 등급을 만들지 않는다.
  assert.equal(unseen.grade, null, "근거가 없으면 등급도 없다");
  assert.equal(unseen.action, null);

  const seen = result.data.find((r) => r.keyword === "전동드릴")!;
  assert.ok(seen.grade, "근거가 있는 키워드는 등급이 나온다");
  database.close();
});

test("차단(나쁨)과 미조회(모름)는 다르게 표시된다", () => {
  const blocked = scoreCandidate(
    "추석",
    { ...EMPTY_EVIDENCE, monthlyQc: 454_200, sourcingFit: false },
    "snapshot",
    null,
    AT.toISOString(),
  );
  const unknown = scoreCandidate("아직안본것", { ...EMPTY_EVIDENCE }, "category", null, AT.toISOString());
  const [a, b] = applyGrades([blocked, unknown]);

  assert.equal(a.grade, "D", "차단된 것은 D 로 명확히 내린다");
  assert.match(a.scored.blocked ?? "", /소싱 대상 아님/);
  assert.equal(b.grade, null, "안 본 것은 등급 자체가 없다");
  assert.equal(b.scored.blocked, null, "차단된 게 아니다");
});

test("목록 모드는 스냅샷 상위를 같은 계약으로 낸다", async () => {
  const database = db();
  for (let i = 0; i < 5; i += 1) seedKeyword(database, `키워드${i}`, { qc: 10_000 - i * 1_000 });

  const result = await resolveKeywords(database, { mode: "list", snapshotDate: DATE, limit: 3 }, deps());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.length, 3);
  assert.equal(result.data[0].keyword, "키워드0", "검색량 순으로 나온다");
  for (const row of result.data) assert.equal(row.origin, "snapshot");
  database.close();
});

test("세 진입점이 같은 모양을 낸다 — 화면이 출처를 몰라도 된다", async () => {
  const database = db();
  seedKeyword(database, "전동드릴", { qc: 22_000 });
  database
    .prepare("INSERT INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)")
    .run(DATE, "50001027", "공구 > 전동공구", 1, "전동드릴");

  const shape = (row: unknown) => Object.keys(row as object).sort();
  const [search, category, list] = await Promise.all([
    resolveKeywords(database, { mode: "search", query: "전동드릴" }, deps()),
    resolveKeywords(database, { mode: "category", cid: "50001027", snapshotDate: DATE }, deps()),
    resolveKeywords(database, { mode: "list", snapshotDate: DATE }, deps()),
  ]);
  assert.ok(search.ok && category.ok && list.ok);
  if (!(search.ok && category.ok && list.ok)) return;
  assert.deepEqual(shape(search.data[0]), shape(category.data[0]));
  assert.deepEqual(shape(search.data[0]), shape(list.data[0]));
  // 성분 구성도 같아야 한 컴포넌트가 셋을 다 렌더한다.
  assert.deepEqual(
    search.data[0].scored.components.map((c) => c.key),
    category.data[0].scored.components.map((c) => c.key),
  );
  database.close();
});

test("차단된 키워드는 목록에서 사라지지 않고 D 등급과 사유로 남는다", async () => {
  const database = db();
  const row = scoreCandidate(
    "성인용품",
    { ...EMPTY_EVIDENCE, monthlyQc: 90_000, adult: true },
    "live",
    null,
    AT.toISOString(),
  );
  const [graded] = applyGrades([row]);
  assert.equal(graded.grade, "D");
  assert.equal(graded.action, "보류");
  assert.match(graded.scored.blocked ?? "", /성인 검색어/);
  database.close();
});

test("mergeEvidence 는 새로 확인한 값만 덮고 미확인은 기존 값을 지우지 않는다", () => {
  const base = { ...EMPTY_EVIDENCE, monthlyQc: 8_200, adDepth: 4 };
  const fresh = { ...EMPTY_EVIDENCE, supplyCount: 312 };
  const merged = mergeEvidence(base, fresh);
  assert.equal(merged.monthlyQc, 8_200, "실시간 조회가 실패한 축이 기존 값을 지우면 안 된다");
  assert.equal(merged.supplyCount, 312);
});

test("collectLive 는 다섯 축을 병렬로 긁고 실패 축만 사유로 남긴다", async () => {
  const called: string[] = [];
  const result = await collectLive(
    "테스트",
    deps({
      keywordTool: async (h) => { called.push("tool"); return { ok: true, data: [{ relKeyword: h[0], monthlyPcQcCnt: 100, monthlyMobileQcCnt: 200 }] }; },
      averagePositionBid: async () => { called.push("bid"); return { ok: false, reason: "입찰가 조회 실패" }; },
      keywordFingerprint: async () => { called.push("fp"); return { ok: true, data: { newsShare: 0.01 } }; },
      isAdultKeyword: async () => { called.push("adult"); return { ok: true, data: false }; },
      searchSupply: async () => { called.push("supply"); return { ok: true, data: { totalCount: 5 } }; },
    }),
  );
  assert.deepEqual(called.sort(), ["adult", "bid", "fp", "supply", "tool"]);
  assert.equal(result.evidence.monthlyQc, 300);
  assert.deepEqual(result.missing.map((m) => m.field), ["bid"]);
});
