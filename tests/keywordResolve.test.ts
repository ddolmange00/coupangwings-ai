import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import { ensureCategoryPredictTable } from "../lib/sourcingCollector.ts";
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
  // 🔴 실제 스키마는 ensureSourcingDb 의 addColumn 들이 만든다. 여기 정의가 그것과 갈라지면
  //    "라이브에서는 되는데 테스트에서만 깨지거나" 그 반대가 된다 — 컬럼을 늘릴 때 양쪽을 같이 본다.
  //    (실측 2026-09-02: bid1/bid3 를 여기에 안 넣어 읽기 배선 테스트가 no such column 으로 죽었다.)
  database.exec(`
    CREATE TABLE keyword_daily (
      snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL,
      pc_qc INTEGER, mobile_qc INTEGER, total_qc INTEGER, comp_idx TEXT,
      pl_avg_depth REAL, mobile_clk REAL, pc_clk REAL, seed TEXT,
      bid1 INTEGER, bid3 INTEGER, bid_at TEXT,
      PRIMARY KEY (snapshot_date, keyword));
    CREATE TABLE keyword_category (
      keyword TEXT PRIMARY KEY, cat1 TEXT, cat2 TEXT, cat_path TEXT, source TEXT,
      news_share REAL, adult INTEGER, sourcing_fit INTEGER, screened_at TEXT);
    CREATE TABLE seed_universe (
      seed TEXT PRIMARY KEY, source TEXT NOT NULL, path TEXT NOT NULL DEFAULT '', cat1 TEXT, cat2 TEXT,
      first_seen TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO seed_universe(seed, source, path, cat1, cat2) VALUES
      ('차량매트', 'd3', '자동차용품 > 매트/시트/쿠션 > 바닥매트/카매트', '자동차용품', '매트/시트/쿠션'),
      ('차량용거치대', 'd3', '자동차용품 > 차량용디지털기기 > 차량용거치대', '자동차용품', '차량용디지털기기'),
      ('주방장갑', 'd3', '주방용품 > 조리용품 > 주방장갑', '주방용품', '조리용품'),
      ('캠핑랜턴', 'custom', '사용자 추가', NULL, NULL);
  `);
  ensureSourcingSchema(database);
  return database;
}

function seedKeyword(
  database: DatabaseSync,
  keyword: string,
  over: Partial<{
    qc: number; depth: number; clk: number; catPath: string; newsShare: number; fit: number;
    cat1: string; cat2: string; source: string; seed: string;
  }> = {},
) {
  database
    .prepare(
      `INSERT INTO keyword_daily(snapshot_date, keyword, pc_qc, mobile_qc, total_qc, comp_idx, pl_avg_depth, mobile_clk, pc_clk, seed)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(DATE, keyword, 1000, 2000, over.qc ?? 8_200, "낮음", over.depth ?? 4, over.clk ?? 200, 50, over.seed ?? "");
  database
    .prepare(
      `INSERT OR REPLACE INTO keyword_category(keyword, cat1, cat2, cat_path, source, news_share, adult, sourcing_fit)
       VALUES(?,?,?,?,?,?,?,?)`,
    )
    .run(
      keyword,
      over.cat1 ?? "생활",
      over.cat2 ?? null,
      over.catPath ?? null,
      over.source ?? null,
      over.newsShare ?? null,
      null,
      over.fit ?? null,
    );
}

function deps(over: Partial<ResolveDeps> = {}): ResolveDeps {
  return {
    now: () => AT,
    keywordTool: async ([keyword]) => ({
      ok: true,
      data: [
        {
          relKeyword: keyword,
          monthlyPcQcCnt: 3_100,
          monthlyMobileQcCnt: 9_400,
          compIdx: "중간",
          plAvgDepth: 5,
          monthlyAvePcClkCnt: 40,
          monthlyAveMobileClkCnt: 260,
        },
      ],
    }),
    averagePositionBid: async ([keyword]) => ({
      ok: true,
      data: [
        { keyword, position: 1, bid: 4_200 },
        { keyword, position: 3, bid: 1_900 },
      ],
    }),
    keywordFingerprint: async () => ({ ok: true, data: { newsShare: 0.004 } }),
    isAdultKeyword: async () => ({ ok: true, data: false }),
    searchSupply: async () => ({ ok: true, data: { totalCount: 312 } }),
    categoryRanks: async () => ({ ok: false, reason: "테스트에서는 데이터랩을 부르지 않는다" }),
    fetchTrends: async (kws) => ({
      ok: true,
      data: kws.map((keyword) => ({
        keyword,
        ratio: 1.1,
        // 마지막 달 지수 16 → 현재 절대 검색량으로 스케일된다.
        series: [
          { period: "2025-10-01", ratio: 32 },
          { period: "2025-11-01", ratio: 24 },
          { period: "2025-12-01", ratio: 16 },
        ],
      })),
    }),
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
  assert.equal(row.evidence.trendRatio, 1.1, "추이도 함께 붙는다");
  // 지수 16 이 절대 12,500 회로 스케일되면 32 는 그 두 배여야 한다.
  const series = row.evidence.trendSeries!;
  assert.equal(series.at(-1)!.estimatedQc, 12_500, "마지막 달은 현재 검색량과 맞아야 한다");
  assert.equal(series[0].estimatedQc, 25_000, "지수 2배면 추정 검색량도 2배");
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
  seedKeyword(database, "주방장갑", { qc: 8_200, depth: 4, catPath: "생활 > 주방", seed: "주방장갑" });

  const result = await resolveKeywords(database, { mode: "search", query: "주방장갑" }, deps());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;

  assert.equal(row.origin, "snapshot");
  assert.equal(row.category?.path, "주방용품 > 조리용품 > 주방장갑", "발굴 시드의 계보가 붙는다(LLM 분류 경로가 아니다)");
  // 도매 매물수는 스냅샷에 없는 축이라 실시간 값이 들어온다.
  assert.equal(row.evidence.supplyCount, 312);
  database.close();
});

test("🔴 키워드 상세의 관련 카테고리 — 추천·카테고리 화면과 같은 기준: ① 쿠팡 판정 ② 키워드 자신이 시드일 때 그 계보, LLM 분류는 쓰지 않는다", async () => {
  // 규칙 변경(lib/db.ts keywordLineageSql, 2026-09-24): 발굴 시드의 계보는 물려주지 않는다 — 연관어로 발견된 키워드는
  //    시드의 하위 상품이 아니다(실측: 시드 '필러' → 보톡스가 칼/가위/도마에). 쿠팡 판정이 없으면 분류 대기(null)다.
  const database = db();
  ensureCategoryPredictTable(database);
  // 시드 계보 — 네이버 연관어로 차량 매트 시드에서 발견됐다.
  seedKeyword(database, "층간소음매트", { seed: "차량매트" });
  seedKeyword(database, "돗자리", { seed: "차량매트" });
  // 키워드 자신이 큐레이션 시드다 — 쿠팡 판정이 실패해도 자기 계보가 있다.
  seedKeyword(database, "차량매트", { seed: "차량매트" });
  // LLM 분류가 다른 경로를 적어 두었어도 소속은 수집 계보다.
  seedKeyword(database, "현관문도어락", {
    seed: "차량용거치대", cat1: "보안용품", cat2: "도어락", catPath: "보안용품 > 도어락", source: "ollama:gemma4:12b",
  });
  // 사용자 추가 시드는 계보가 없다 — LLM 경로가 있어도 소속은 비어 있다(쿠팡 판정이 오면 그것).
  seedKeyword(database, "캠핑랜턴", { seed: "캠핑랜턴", cat1: "캠핑", catPath: "캠핑 > 랜턴", source: "ollama:gemma4:12b" });
  const predicted = database.prepare(
    `INSERT INTO keyword_category_predict(keyword, category_id, category_path, top_category, mid_category, predicted_at, status, reason)
     VALUES(?,?,?,?,?,?,?,?)`,
  );
  predicted.run("층간소음매트", "23", "생활용품 > 생활잡화 > 매트 > 층간소음매트", "생활용품", "생활잡화", AT.toISOString(), "ok", null);
  predicted.run("돗자리", null, null, null, null, AT.toISOString(), "failed", "HTTP 500 — 일시 장애");
  predicted.run("차량매트", null, null, null, null, AT.toISOString(), "failed", "HTTP 500 — 일시 장애");

  const list = await resolveKeywords(
    database,
    { mode: "list", snapshotDate: DATE, keywords: ["층간소음매트", "돗자리", "차량매트", "현관문도어락", "캠핑랜턴"], trends: false },
    deps(),
  );
  assert.ok(list.ok);
  if (!list.ok) return;
  const category = (keyword: string) => list.data.find((row) => row.keyword === keyword)?.category;
  assert.deepEqual(category("층간소음매트"), {
    cid: null,
    path: "생활용품 > 생활잡화 > 매트 > 층간소음매트",
    rank: null,
    source: "coupang-predict",
  });
  assert.equal(category("돗자리"), null, "예측이 실패했고 키워드 자신이 시드가 아니면 분류 대기 — 발굴 시드 계보를 물려받지 않는다");
  assert.deepEqual(
    category("차량매트"),
    { cid: null, path: "자동차용품 > 매트/시트/쿠션 > 바닥매트/카매트", rank: null, source: "seed" },
    "예측이 실패했어도 키워드 자신이 시드면 그 계보",
  );
  assert.equal(category("현관문도어락"), null, "LLM 분류(보안용품 > 도어락)도 발굴 시드 계보(차량용거치대)도 소속에 쓰지 않는다");
  assert.equal(category("캠핑랜턴"), null);

  // 직접 검색(키워드 상세 진입)도 같은 우선순위다.
  const search = await resolveKeywords(database, { mode: "search", query: "층간소음매트" }, deps());
  assert.ok(search.ok);
  if (!search.ok) return;
  assert.equal(search.data[0].category?.path, "생활용품 > 생활잡화 > 매트 > 층간소음매트");
  assert.equal(search.data[0].category?.source, "coupang-predict");
  database.close();
});

test("예측 캐시 표가 아직 없으면(수집 전 DB) 수집 계보 그대로 — 표 없음으로 죽지 않는다", async () => {
  const database = db();
  seedKeyword(database, "주방장갑", { seed: "주방장갑" });
  const list = await resolveKeywords(database, { mode: "list", snapshotDate: DATE, keywords: ["주방장갑"], trends: false }, deps());
  assert.ok(list.ok);
  if (!list.ok) return;
  assert.deepEqual(list.data[0].category, { cid: null, path: "주방용품 > 조리용품 > 주방장갑", rank: null, source: "seed" });
  assert.equal(list.data[0].exclusion, null, "채점 표가 없으면 아직 아무것도 빼지 않았다");
  database.close();
});

test("🔴 채점이 법무·범위로 뺀 키워드는 검색 화면에서도 '제외'와 사유로 보인다 — 추천·카테고리 화면과 같은 판정", async () => {
  const database = db();
  seedKeyword(database, "층간소음매트", { seed: "차량매트" });
  seedKeyword(database, "맥세이프보조배터리", { seed: "차량용거치대" });
  seedKeyword(database, "주방장갑", { seed: "주방장갑" });
  // 채점 표(수집기 소유)에서 이 함수가 읽는 열만 — 제외 판정과 사유
  database.exec(`
    CREATE TABLE keyword_score (snapshot_date TEXT, keyword TEXT, legal_blocked INTEGER NOT NULL DEFAULT 0,
      blocked_reason TEXT, scope_blocked INTEGER NOT NULL DEFAULT 0, scope_reason TEXT, PRIMARY KEY (snapshot_date, keyword));
    INSERT INTO keyword_score VALUES
      ('${DATE}', '층간소음매트', 0, NULL, 1, '실제 카테고리 생활용품 > 생활잡화 > 매트 > 층간소음매트 — 큐레이션 밖'),
      ('${DATE}', '맥세이프보조배터리', 1, '전기용품: KC 안전인증 확인 필수', 0, NULL),
      ('${DATE}', '주방장갑', 0, NULL, 0, NULL);
  `);
  const list = await resolveKeywords(
    database,
    { mode: "list", snapshotDate: DATE, keywords: ["층간소음매트", "맥세이프보조배터리", "주방장갑"], trends: false },
    deps(),
  );
  assert.ok(list.ok);
  if (!list.ok) return;
  const exclusion = (keyword: string) => list.data.find((row) => row.keyword === keyword)?.exclusion;
  assert.deepEqual(exclusion("층간소음매트"), {
    kind: "scope",
    reason: "실제 카테고리 생활용품 > 생활잡화 > 매트 > 층간소음매트 — 큐레이션 밖",
  });
  assert.deepEqual(exclusion("맥세이프보조배터리"), { kind: "legal", reason: "전기용품: KC 안전인증 확인 필수" });
  assert.equal(exclusion("주방장갑"), null);

  // 키워드 상세(직접 검색)도 같은 판정을 싣는다 — 추이를 붙여 다시 채점해도 사라지지 않는다.
  const search = await resolveKeywords(database, { mode: "search", query: "층간소음매트" }, deps());
  assert.ok(search.ok);
  if (!search.ok) return;
  assert.equal(search.data[0].exclusion?.kind, "scope");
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
    deps({ keywordTool: async () => ({ ok: true, data: [] }) }),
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

test("랭킹 날짜는 keyword_daily 와 따로 논다 — 오늘 크롤한 분야가 사라지지 않는다", async () => {
  const database = db();
  // 🔴 실측 회귀(2026-09-02): keyword_daily 최신 = 2026-09-01 인데 datalab_rank 는 2026-09-02.
  //    랭킹을 keyword_daily 날짜로 거르면 오늘 크롤한 분야가 통째로 "미수집"이 된다.
  database
    .prepare("INSERT INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)")
    .run("2099-12-31", "50001027", "공구 > 전동공구", 1, "전동드릴");
  seedKeyword(database, "전동드릴", { qc: 22_000 });

  const result = await resolveKeywords(
    database,
    { mode: "category", cid: "50001027", snapshotDate: DATE },
    deps(),
  );
  assert.equal(result.ok, true, "랭킹 날짜가 스냅샷 날짜보다 뒤여도 읽힌다");
  if (!result.ok) return;
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].keyword, "전동드릴");
  database.close();
});

test("수집 안 된 분야는 빈 화면 대신 그 자리에서 크롤한다", async () => {
  const database = db();
  let crawled: string | null = null;

  const result = await resolveKeywords(
    database,
    { mode: "category", cid: "50000008", snapshotDate: DATE },
    deps({
      categoryRanks: async (cid) => {
        crawled = cid;
        // 실제 categoryRanks 는 크롤한 뒤 datalab_rank 에 저장한다 — 그 부분만 흉내낸다.
        database
          .prepare("INSERT INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)")
          .run(DATE, cid, "디지털/가전", 1, "생뚱맞은키워드");
        return { ok: true, data: { category: "디지털/가전", date: DATE, rows: [{ rank: 1, keyword: "생뚱맞은키워드" }] } };
      },
    }),
  );

  assert.equal(crawled, "50000008", "저장된 랭킹이 없으면 데이터랩을 부른다");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;
  assert.equal(row.keyword, "생뚱맞은키워드");
  // 랭킹만 있고 지표가 없으면 전부 "미조회"라 순위표 말고는 쓸 데가 없다 — 수요 축을 채운다.
  assert.equal(row.evidence.monthlyQc, 12_500, "검색광고 키워드도구로 검색량을 일괄로 채운다");
  assert.equal(row.evidence.bid3, 1_900, "입찰가도 같은 배치에서 채운다");
  assert.ok(row.grade, "근거가 생겼으므로 등급이 나온다");
  database.close();
});

test("크롤해도 랭킹이 없으면 조용히 비우지 않고 사유를 말한다", async () => {
  const database = db();
  const result = await resolveKeywords(
    database,
    { mode: "category", cid: "50000000", snapshotDate: DATE },
    deps({ categoryRanks: async () => ({ ok: false, reason: "패션의류 분야는 인기검색어를 제공하지 않습니다" }) }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.reason, /인기검색어를 제공하지 않습니다/, "실패 사유가 그대로 화면까지 간다");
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

test("직접 검색은 첫 연관어의 검색량·입찰가를 원 검색어의 통계로 쓰지 않는다", async () => {
  const result = await collectLive("접이식쟁반", deps({
    keywordTool: async () => ({ ok: true, data: [{ relKeyword: "다른상품", monthlyPcQcCnt: 1_000, monthlyMobileQcCnt: 9_000 }] }),
    averagePositionBid: async () => ({ ok: true, data: [{ keyword: "다른상품", position: 3, bid: 9_000 }] }),
  }));
  assert.equal(result.evidence.monthlyQc, null);
  assert.equal(result.evidence.bid3, null);
  assert.deepEqual(result.missing.map((m) => m.field), ["monthlyQc", "bid"]);
  const same = await collectLive("usb 허브", deps({
    keywordTool: async () => ({ ok: true, data: [{ relKeyword: "USB허브", monthlyPcQcCnt: 100, monthlyMobileQcCnt: 200 }] }),
    averagePositionBid: async () => ({ ok: true, data: [{ keyword: "USB허브", position: 3, bid: 900 }] }),
  }));
  assert.equal(same.evidence.monthlyQc, 300, "띄어쓰기·영문 대소문자만 다른 동일어는 받는다");
  assert.equal(same.evidence.bid3, 900);
});

test("시장 통계는 채점 날짜 이후 자료와 다른 리뷰 척도를 섞지 않고 같은 상품을 한 번 센다", async () => {
  const { readMarketStats } = await import("../lib/marketStats.ts");
  const database = db();
  try {
    const item = database.prepare("INSERT INTO market_item(snapshot_date,keyword,source,name,price,product_id,review_count) VALUES(?,?,?,?,?,?,?)");
    item.run(DATE, "쟁반", "brightdata_naver", "A", 10_000, "a", 100);
    item.run(DATE, "쟁반", "brightdata_naver", "B", 10_000, "b", 10_000);
    item.run(DATE, "쟁반", "brightdata_naver", "B 다른 제목", 10_000, "b", 10_000);
    item.run(DATE, "쟁반", "danawa_live", "다른 리뷰 척도", 10_000, "x", 1_000_000);
    item.run("2026-10-01", "쟁반", "brightdata_naver", "나중 수집", 20_000, "a", 20_000);
    const quote = database.prepare("INSERT INTO market_price(snapshot_date,keyword,source,sample_n,median,p25,p75,low,high) VALUES(?,'쟁반','brightdata_naver',3,?,?,?,?,?)");
    quote.run(DATE, 10_000, 10_000, 10_000, 10_000, 10_000);
    quote.run("2026-10-01", 20_000, 20_000, 20_000, 20_000, 20_000);
    const historical = readMarketStats(database, ["쟁반"], DATE).get("쟁반")!;
    assert.equal(historical.medianPrice, 10_000);
    assert.equal(historical.reviewMedian, 5_050, "100·10,000의 중앙값, 중복 제목은 한 상품");
    assert.equal(historical.reviewSamples, 2);
    assert.equal(readMarketStats(database, ["쟁반"]).get("쟁반")!.medianPrice, 20_000, "현재 조회는 최신값을 읽는다");
  } finally { database.close(); }
});

test("절대 검색량 추정 — 데이터랩 상대 지수를 현재 검색량으로 되돌린다", async () => {
  const { estimateAbsoluteSeries } = await import("../lib/keywordResolve.ts");
  const series = [
    { period: "2026-06-01", ratio: 50 },
    { period: "2026-07-01", ratio: 75 },
    { period: "2026-08-01", ratio: 25 },
  ];
  const scaled = estimateAbsoluteSeries(series, 5_000);
  assert.equal(scaled.at(-1)!.estimatedQc, 5_000, "마지막 달이 기준점이다");
  assert.equal(scaled[0].estimatedQc, 10_000, "지수 2배 → 검색량 2배");
  assert.equal(scaled[1].estimatedQc, 15_000);

  // 현재 검색량을 모르면 추정하지 않는다 — 0 으로 때우지 않는다.
  for (const row of estimateAbsoluteSeries(series, null)) assert.equal(row.estimatedQc, null);
  // 마지막 달 지수가 0 이면 스케일을 만들 수 없다.
  for (const row of estimateAbsoluteSeries([{ period: "2026-08-01", ratio: 0 }], 5_000)) {
    assert.equal(row.estimatedQc, null);
  }
});

test("추이 조회가 실패해도 나머지 축은 살고 사유만 남는다", async () => {
  const database = db();
  const result = await resolveKeywords(
    database,
    { mode: "search", query: "생뚱맞은키워드" },
    deps({ fetchTrends: async () => ({ ok: false, reason: "데이터랩 월 한도 소진" }) }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;
  assert.equal(row.evidence.monthlyQc, 12_500, "검색량은 그대로 살아 있다");
  assert.equal(row.evidence.trendRatio, null);
  assert.ok(row.missing.some((m) => m.field === "trendRatio" && /한도/.test(m.reason)));
});

test("스냅샷의 입찰가를 읽어 온다 — 컬럼만 추가하고 SELECT 를 안 고치면 조용히 미확인이 된다", async () => {
  const database = db();
  database
    .prepare(
      `INSERT INTO keyword_daily(snapshot_date, keyword, pc_qc, mobile_qc, total_qc, comp_idx,
        pl_avg_depth, mobile_clk, pc_clk, seed, bid1, bid3)
       VALUES(?,?,?,?,?,?,?,?,?,'',?,?)`,
    )
    .run(DATE, "지퍼백", 5_000, 10_840, 15_840, "높음", 8, 300, 60, 24_100, 14_650);

  const result = await resolveKeywords(
    database,
    { mode: "list", snapshotDate: DATE, keywords: ["지퍼백"] },
    deps(),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;
  assert.equal(row.evidence.bid3, 14_650, "collectBids 가 채운 값이 그대로 읽혀야 한다");
  assert.equal(row.evidence.bid1, 24_100);
  // 입찰가는 가중 25 라 이게 빠지면 근거 비율이 크게 떨어진다.
  const bidPart = row.scored.components.find((c) => c.key === "bidHeat")!;
  assert.ok(bidPart.value !== null, "입찰가 성분이 채워져야 한다");
  assert.match(bidPart.raw, /14,650원/);
  database.close();
});

test("스냅샷의 도매 매물 수를 읽어 온다 — 추천 판정(recommendKeywords)과 화면 채점의 근거가 같아야 한다", async () => {
  const database = db();
  seedKeyword(database, "지퍼백");
  database
    .prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES(?,?,?,?)")
    .run("2026-08-30", "지퍼백", "supply", 7);
  database
    .prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES(?,?,?,?)")
    .run(DATE, "지퍼백", "supply", 41);
  database
    .prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES(?,?,?,?)")
    .run("2026-10-01", "지퍼백", "supply", 0);

  const result = await resolveKeywords(database, { mode: "list", snapshotDate: DATE, keywords: ["지퍼백"] }, deps());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data;
  assert.equal(row.evidence.supplyCount, 41, "그 채점 날짜까지의 최신 공급 스냅샷을 읽는다 — 미래 품절은 과거 판정을 바꾸지 않는다");
  const supplyPart = row.scored.components.find((c) => c.key === "sourceability")!;
  assert.ok(supplyPart.value !== null, "매입 가능성(가중 20) 성분이 채워져야 한다");
  database.close();
});

test("상세도 오래된 공급은 현재 개수와 점수에서 빼고 마지막 관측 사유를 남긴다", async () => {
  const database = db();
  try {
    seedKeyword(database, "지퍼백");
    database.prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES('2026-08-03','지퍼백','supply',41)").run();
    const result = await resolveKeywords(database, { mode: "list", snapshotDate: DATE, keywords: ["지퍼백"], trends: false }, deps());
    assert.ok(result.ok);
    const row = result.data[0];
    assert.equal(row.evidence.supplyCount, null);
    assert.equal(row.evidence.supplyObservedCount, 41);
    assert.equal(row.evidence.supplyAsOf, "2026-08-03");
    assert.equal(row.scored.components.find((c) => c.key === "sourceability")?.value, null);
    assert.match(row.missing.find((m) => m.field === "supplyCount")?.reason ?? "", /2026-08-03.*28일.*미확인/);
  } finally { database.close(); }
});
