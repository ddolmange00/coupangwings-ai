import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * `/api/v2/*` Node 어댑터(app/api/v2/_lib/*)의 모양 변환 — 임시 데이터 폴더에 실제 스키마(ensureSourcingDb)를 만들고 본다.
 * 🔴 운영 DB·외부 API 를 건드리지 않는다: KAIBRA_DATA_DIR = 임시 폴더, 조회 의존성은 전부 가짜.
 * 🔴 GET 어댑터(#12·#14)는 **읽기 전용 핸들**로 부른다 — 쓰기를 시도하면 SQLite 가 던져 테스트가 깨진다.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-v2-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

const { DB_PATH, readKeywordReasons, latestMatchedProducts, productByNo } = await import("../lib/db.ts");
const { ensureSourcingDb, storeKeywordScores } = await import("../lib/sourcingCollector.ts");
const { resolveKeywords } = await import("../lib/keywordResolve.ts");
const { gradeByPercentile, gradeForPool, DEFAULT_CUTOFFS } = await import("../lib/grade.ts");
const { readSearchRowContext, saveKeywordLookup, searchTableRow, UNCLASSIFIED_REASON } = await import("../lib/keywordLookup.ts");
const { poolExclusion } = await import("../lib/sourcingRun.ts");
const { startRun, finishRun, readRun } = await import("../lib/extractionRun.ts");
const { buildKeywordDetail, noExternalResolveDeps, NO_EXTERNAL_REASON } = await import("../app/api/v2/_lib/keywordDetail.ts");
const { buildSkus, skuVerdict } = await import("../app/api/v2/_lib/skus.ts");
const { calcMargin, judgeSale } = await import("../lib/margin.ts");
const { collectJob, dailyJob, opsJob, lastFinishedRun } = await import("../app/api/v2/_lib/status.ts");
const { RUN_INTERRUPTED_MARK } = await import("../lib/sourcingSchema.ts");
const { keywordJobStates, keywordJobs, startJob, finishJob } = await import("../app/api/v2/_lib/jobs.ts");
const { runLookup, startMatch } = await import("../app/api/v2/_lib/lookup.ts");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const DAY = "2026-09-23";
const NOW = new Date("2026-09-24T09:00:00.000Z");
const LEGAL_KEYWORD = "전자담배케이스";
const readOnly = () => new DatabaseSync(DB_PATH, { readOnly: true });

// ── 픽스처: 채점 스냅샷 1개(키워드 24 + 법무 1) ─────────────────────────────
ensureSourcingDb();
{
  const db = new DatabaseSync(DB_PATH);
  db.exec(`INSERT INTO seed_universe(seed, source, path, cat1, cat2, first_seen)
           VALUES('주방', 'd3', '주방용품 > 조리용품 > 조리도구', '주방용품', '조리용품', '${DAY}')`);
  const day = db.prepare(
    `INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, pc_qc, mobile_qc, mobile_clk, pc_clk, pl_avg_depth, seed, bid1, bid3)
     VALUES(?, ?, ?, 0, 0, ?, 0, ?, '주방', ?, ?)`,
  );
  const category = db.prepare(
    `INSERT INTO keyword_category(keyword, cat1, cat2, cat_path, source, is_product, sourcing_fit) VALUES(?, '주방용품', '조리용품', NULL, 'seed:d3', 1, 1)`,
  );
  const supply = db.prepare(
    `INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES(?, ?, 'supply', ?)`,
  );
  for (let i = 1; i <= 24; i += 1) {
    const keyword = `도마꽂이${String(i).padStart(2, "0")}`;
    // 근거 축을 섞는다 — 입찰가·도매 매물이 있고 없음에 따라 근거 비율이 기준(60%) 위아래로 갈린다
    const bid = i % 3 === 0 ? null : 300 + i * 150;
    day.run(DAY, keyword, 1_200 + i * 700, 20 + i, i % 5, bid, bid);
    category.run(keyword);
    if (i % 2 === 0) supply.run(DAY, keyword, i * 3);
    // 28일 전 스냅샷 — 검색 가속도 신호(lib/keywordSignals.ts)가 서는 키워드와 안 서는 키워드를 섞는다(신호 성분도 근거 비율에 든다)
    if (i % 2 === 0) day.run("2026-08-26", keyword, 1_000 + i * 700, 20 + i, i % 5, bid, bid);
    // 판매 흔적 가중치가 커진 현행 산식에서도 통과·대기 둘을 검증한다. 일부는 실제 시장 근거를 갖춘다.
    if (i % 2 === 0) {
      db.prepare("INSERT INTO market_price(snapshot_date,keyword,source,sample_n,median,p25,p75,low,high) VALUES(?,?,'brightdata_naver',3,15000,15000,15000,15000,15000)").run(DAY, keyword);
      for (let j = 0; j < 3; j += 1) {
        db.prepare("INSERT INTO market_item(snapshot_date,keyword,source,name,price,product_id,review_count) VALUES(?,?,'brightdata_naver',?,15000,?,1500)")
          .run(DAY, keyword, `표본${j}`, `${keyword}:${j}`);
      }
    }
  }
  day.run(DAY, LEGAL_KEYWORD, 5_000, 30, 3, 800, 800);
  category.run(LEGAL_KEYWORD);
  // 추천 풀 밖 — 채점 표에 들어가지 않는다(서비스형 검색어 · 도매 매물 0건 확인)
  day.run(DAY, "도마수리", 5_000, 30, 3, 800, 800);
  category.run("도마수리");
  day.run(DAY, "도마꽂이품절", 5_000, 30, 3, 800, 800);
  category.run("도마꽂이품절");
  supply.run(DAY, "도마꽂이품절", 0);
  db.close();
}
{
  const db = new DatabaseSync(DB_PATH);
  storeKeywordScores(db, DAY);
  db.close();
}

interface StoredScore {
  keyword: string;
  score: number;
  coverage: number;
  verdict_screen: string | null;
  reason_screen: string | null;
  legal_blocked: number;
  blocked_reason: string | null;
}

async function storedCandidate(db: DatabaseSync, keyword: string) {
  const r = await resolveKeywords(db, { mode: "list", snapshotDate: DAY, keywords: [keyword], trends: false }, noExternalResolveDeps(NOW));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const candidate = r.data[0];
  assert.ok(candidate, `${keyword} 저장분 행이 없습니다`);
  return candidate;
}

test("검색 행 = 저장 행 — 같은 키워드면 판정·사유·점수·근거 비율·등급이 같다(추이를 받아 와도)", async () => {
  const db = readOnly();
  try {
    const scores = db.prepare("SELECT * FROM keyword_score WHERE snapshot_date = ?").all(DAY) as unknown as StoredScore[];
    const pool = scores.filter((s) => s.legal_blocked === 0).map((s) => s.score);
    assert.ok(pool.length >= 20, `등급 모집단이 20건 이상이어야 백분위 규칙을 본다 — ${pool.length}`);
    const byPercentile = gradeByPercentile(pool, DEFAULT_CUTOFFS);
    const lanes = new Set<string>();
    for (const stored of scores.filter((s) => s.legal_blocked === 0)) {
      const candidate = await storedCandidate(db, stored.keyword);
      // 검색은 12개월 추이까지 받아 온다 — 그래도 판정은 수집 끝 채점과 같아야 한다
      candidate.evidence.trendRatio = 1.4;
      candidate.evidence.trendSeries = [{ period: "2026-08", ratio: 100, estimatedQc: 5_000 }];
      const row = searchTableRow(candidate, readSearchRowContext(db, stored.keyword));
      assert.equal(row.lane, stored.verdict_screen, stored.keyword);
      assert.equal(row.reason, stored.reason_screen, stored.keyword);
      assert.equal(row.score, stored.score, stored.keyword);
      assert.equal(row.coverage, stored.coverage, stored.keyword);
      assert.equal(row.grade, byPercentile(stored.score), stored.keyword);
      assert.equal(row.excludedKind, null);
      // 사유 카드는 다시 만들지 않는다 — 같은 채점 행의 reasons 그대로(S2 표 Rust #10 과 같은 출처)
      assert.deepEqual({ ok: true, reasons: row.reasons }, readKeywordReasons(db, [stored.keyword]).get(stored.keyword), stored.keyword);
      lanes.add(row.lane ?? "");
    }
    assert.deepEqual([...lanes].sort(), ["통과", "확인 대기"], "픽스처가 두 판정을 모두 만들어야 비교가 의미 있다");

    const legal = scores.find((s) => s.keyword === LEGAL_KEYWORD);
    assert.equal(legal?.legal_blocked, 1, "법무 키워드는 채점에서 법무 제외로 저장된다");
    const legalRow = searchTableRow(await storedCandidate(db, LEGAL_KEYWORD), readSearchRowContext(db, LEGAL_KEYWORD));
    assert.equal(legalRow.lane, "제외");
    assert.equal(legalRow.excludedKind, "legal");
    assert.equal(legalRow.reason, legal?.blocked_reason);
    assert.equal(legalRow.score, null, "법무 제외는 채점하지 않았으므로 0 이 아니라 null");
    assert.equal(legalRow.coverage, null);
    assert.equal(legalRow.grade, null);
  } finally {
    db.close();
  }
});

test("#12 키워드 상세 — 저장분만(외부 호출 0), 추이는 검색 저장분에서, 머리·근거에 돈 숫자 없음", async () => {
  const keyword = "도마꽂이04";
  {
    const db = new DatabaseSync(DB_PATH);
    const candidate = await storedCandidate(db, keyword);
    candidate.evidence.trendSeries = [
      { period: "2026-07", ratio: 80, estimatedQc: 3_200 },
      { period: "2026-08", ratio: 100, estimatedQc: 4_000 },
    ];
    saveKeywordLookup(db, candidate, "테스터", NOW);
    db.close();
  }
  const db = readOnly();
  try {
    const { asOf, body } = await buildKeywordDetail(db, keyword, NOW);
    assert.equal(body.collected, true);
    assert.equal(body.head.snapshotDate, DAY);
    // 🔴 규칙 변경(lib/db.ts keywordLineageSql, 2026-09-24): 발굴 시드('주방')의 계보는 물려주지 않는다 —
    //    키워드 자신이 시드가 아니고 쿠팡 판정도 없으면 분류 대기(소속 없음)다.
    assert.equal(body.head.lineageSource, null);
    assert.equal(body.head.lineageLabel, null);
    assert.equal(body.head.top, null, "분류 대기 — 상위 카테고리도 없다");
    const stored = db.prepare("SELECT verdict_screen, score FROM keyword_score WHERE keyword = ?").get(keyword) as {
      verdict_screen: string;
      score: number;
    };
    assert.equal(body.head.verdict, stored.verdict_screen, "머리 판정 = S2 표 판정");
    assert.equal(body.head.recommendScore, stored.score);
    assert.deepEqual({ ok: true, reasons: body.head.reasons }, readKeywordReasons(db, [keyword]).get(keyword), "머리 사유 = 표 행 사유");
    assert.deepEqual(body.trend.series?.map((p) => p.estimatedQc), [3_200, 4_000]);
    assert.equal(body.trend.estimated, true);
    assert.deepEqual(body.trend.history, [
      { snapshotDate: "2026-08-26", monthlyQc: 1_000 + 4 * 700 },
      { snapshotDate: DAY, monthlyQc: 1_200 + 4 * 700 },
    ]);
    assert.equal(body.candidate?.evidence.bid3, 300 + 4 * 150, "입찰가는 저장분(keyword_daily.bid3)");
    assert.equal(body.legal.blocked, false);
    assert.match(body.legal.summary, /규칙표 해당 없음/);
    const scoredAt = (db.prepare("SELECT scored_at FROM keyword_score WHERE keyword = ?").get(keyword) as { scored_at: string }).scored_at;
    assert.equal(asOf, [scoredAt, NOW.toISOString()].sort().at(-1), "기준 시각 = 채점·검색 저장 중 늦은 쪽");
    const text = JSON.stringify(body);
    assert.ok(!text.includes(NO_EXTERNAL_REASON), "GET 경로에서 외부 조회 의존성이 불렸다");
    assert.ok(!/margin|min_cost|median_cost|매입가/.test(text), "키워드 상세에 매입가·마진이 섞였다(S3 완료 조건 ②)");
  } finally {
    db.close();
  }
});

test("#12 상세의 성분·기여 합계·등급은 추천 표의 저장 점수와 같다", async () => {
  const db = readOnly();
  try {
    const keyword = "도마꽂이05";
    const stored = db.prepare("SELECT score, coverage, components FROM keyword_score WHERE keyword=?").get(keyword) as { score: number; coverage: number; components: string };
    const { body } = await buildKeywordDetail(db, keyword, NOW);
    const scored = body.candidate!.scored;
    assert.equal(body.candidate!.score, body.head.recommendScore);
    assert.equal(scored.score, stored.score);
    assert.equal(scored.evidence.coverage, stored.coverage);
    assert.deepEqual(scored.components, JSON.parse(stored.components));
    assert.equal(scored.components.length, 12, "기존 상세의 9개 성분에 추천 신호 3개(가격 여유는 2026-10-11 폐기)");
    const known = scored.components.filter((c) => c.value !== null);
    const weight = known.reduce((sum, c) => sum + c.weight, 0);
    assert.equal(Math.round(known.reduce((sum, c) => sum + c.value! * c.weight / weight * 100, 0)), body.head.recommendScore);
    assert.equal(body.candidate!.grade, gradeForPool(stored.score, readSearchRowContext(db, keyword).poolScores));
  } finally { db.close(); }
});

test("#12 최신 직접 조회가 채점보다 늦으면 머리와 성분 모두 같은 조회를 설명한다", async () => {
  const keyword = "도마꽂이24";
  const writer = new DatabaseSync(DB_PATH);
  try {
    const candidate = await storedCandidate(writer, keyword);
    candidate.evidence.bid3 = 7_000;
    candidate.evidence.supplyCount = 500;
    const at = (writer.prepare("SELECT scored_at FROM keyword_score WHERE keyword=?").get(keyword) as { scored_at: string }).scored_at;
    const later = new Date(Date.parse(at) + 1_000);
    const row = saveKeywordLookup(writer, candidate, "테스터", later);
    const db = readOnly();
    try {
      const { body } = await buildKeywordDetail(db, keyword, later);
      assert.equal(body.head.recommendScore, row.score);
      assert.equal(body.candidate!.score, row.score);
      assert.equal(body.candidate!.scored.evidence.coverage, row.coverage);
      assert.equal(body.candidate!.grade, row.grade);
      assert.match(body.candidate!.scored.components.find((c) => c.key === "bidHeat")!.raw, /7,000원/);
      assert.equal(body.candidate!.collectedAt, later.toISOString());
    } finally { db.close(); }
  } finally {
    writer.prepare("DELETE FROM keyword_lookup WHERE keyword=?").run(keyword);
    writer.close();
  }
});

test("#12 — 채점 표에 없는 키워드는 추천 풀 진입 조건(poolExclusion)으로 제외 사유를 낸다", async () => {
  const db = readOnly();
  try {
    const scored = db.prepare("SELECT keyword FROM keyword_score WHERE keyword IN ('도마수리','도마꽂이품절')").all();
    assert.deepEqual(scored, [], "풀 밖 키워드는 채점 표에 없다");
    const service = await buildKeywordDetail(db, "도마수리", NOW);
    assert.deepEqual(
      [service.body.head.verdict, service.body.head.excludedKind, service.body.head.verdictReason, service.body.head.recommendScore],
      ["제외", "nonProduct", "서비스·용역 검색어 — 상품을 등록할 말이 아닙니다", null],
    );
    const soldOut = await buildKeywordDetail(db, "도마꽂이품절", NOW);
    assert.deepEqual([soldOut.body.head.verdict, soldOut.body.head.excludedKind], ["제외", "noSupply"]);
  } finally {
    db.close();
  }
});

test("검색 행 — 풀 밖이면 제외+종류(점수 null), 분류 없으면 lane null + 분류 대기", async () => {
  const db = readOnly();
  try {
    const ctx = readSearchRowContext(db, "도마꽂이01");
    const noSupply = await storedCandidate(db, "도마꽂이01");
    noSupply.evidence.supplyCount = 0;
    const row = searchTableRow(noSupply, ctx);
    assert.deepEqual([row.lane, row.excludedKind, row.score, row.coverage, row.grade], ["제외", "noSupply", null, null, null]);

    const lowQc = await storedCandidate(db, "도마꽂이02");
    lowQc.evidence.monthlyQc = 500;
    assert.equal(searchTableRow(lowQc, readSearchRowContext(db, "도마꽂이02")).excludedKind, "outOfRange");

    const unclassified = searchTableRow(await storedCandidate(db, "도마꽂이04"), { ...readSearchRowContext(db, "도마꽂이04"), category: null });
    assert.deepEqual([unclassified.lane, unclassified.excludedKind, unclassified.reason, unclassified.score], [null, null, UNCLASSIFIED_REASON, null]);
  } finally {
    db.close();
  }
});

/**
 * poolExclusion 입력·출력 표 — Rust #10 이 같은 규칙을 이식하는 동등성 픽스처.
 * 🔴 rust/server/tests/fixtures/pool_exclusion_cases.json 의 cases 와 **같아야 한다**(아래 테스트가 대조한다).
 */
const NO_SEED = { seedPath: null, seedActive: null } as const;
const POOL_EXCLUSION_CASES = [
  ["풀 안", {}, null],
  ["분류 없음은 제외가 아니다", { ...NO_SEED, isProduct: null, sourcingFit: null, supplyCount: null }, null],
  ["꺼진 시드(검색량보다 먼저)", { seedActive: false, monthlyQc: 500 }, { kind: "scope", reason: "꺼진 수집 시장의 시드 — 수집 범위 밖" }],
  ["월 검색 창 아래", { ...NO_SEED, monthlyQc: 500 }, { kind: "outOfRange", reason: "월 검색 500회 — 추천 풀 창(1,000~60,000회) 밖" }],
  ["월 검색 창 위", { ...NO_SEED, monthlyQc: 80_000 }, { kind: "outOfRange", reason: "월 검색 80,000회 — 추천 풀 창(1,000~60,000회) 밖" }],
  ["월 검색 미확인", { ...NO_SEED, monthlyQc: null }, { kind: "outOfRange", reason: "월 검색량 미확인" }],
  ["광고 클릭 0", { ...NO_SEED, clicks: 0 }, { kind: "outOfRange", reason: "광고 클릭 0 — 탐색 키워드 범위 밖(정보성 의심)" }],
  ["비상품 판정(+사유)", { ...NO_SEED, isProduct: 0, productNote: "원자재" }, { kind: "nonProduct", reason: "비상품 판정 — 원자재" }],
  ["소싱 부적합", { ...NO_SEED, sourcingFit: 0 }, { kind: "nonProduct", reason: "소싱 부적합 판정" }],
  ["서비스형 검색어", { ...NO_SEED, keyword: "도마수리" }, { kind: "nonProduct", reason: "서비스·용역 검색어 — 상품을 등록할 말이 아닙니다" }],
  ["장소형 검색어", { ...NO_SEED, keyword: "도마꽂이매장" }, { kind: "nonProduct", reason: "장소 검색어 — 상품을 등록할 말이 아닙니다" }],
  ["정보 탐색형 검색어", { ...NO_SEED, keyword: "도마꽂이추천" }, { kind: "nonProduct", reason: "정보 탐색 검색어 — 상품을 등록할 말이 아닙니다" }],
  ["법무 차단(매물 0 보다 먼저)", { keyword: LEGAL_KEYWORD, supplyCount: 0 }, { kind: "legal", reason: "담배 — 통신판매 불가: 소싱 대상에서 제외하십시오." }],
  ["도매 매물 0건 확인", { ...NO_SEED, supplyCount: 0 }, { kind: "noSupply", reason: "도매 매물 0건 — 팔 물건이 없습니다" }],
  ["등급 하드 게이트", { ...NO_SEED, supplyCount: null, hardGate: "성인 검색어 — 취급 대상이 아닙니다" }, { kind: "hardGate", reason: "성인 검색어 — 취급 대상이 아닙니다" }],
] as const;

const POOL_BASE = {
  keyword: "도마꽂이",
  seedActive: true,
  monthlyQc: 5_000,
  clicks: 30,
  isProduct: 1,
  sourcingFit: 1,
  productNote: null,
  seedPath: "주방용품 > 조리용품 > 조리도구",
  supplyCount: 12,
  hardGate: null,
};

test("poolExclusion 표 — 각 종류 1건 이상, Rust 픽스처 JSON 과 같다", () => {
  const kinds = new Set<string>();
  const cases = POOL_EXCLUSION_CASES.map(([name, over, expected]) => {
    const input = { ...POOL_BASE, ...over };
    assert.deepEqual(poolExclusion(input), expected, name);
    if (expected) kinds.add(expected.kind);
    return { name, input, expected };
  });
  assert.deepEqual([...kinds].sort(), ["hardGate", "legal", "noSupply", "nonProduct", "outOfRange", "scope"]);
  const fixture = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "..", "rust", "server", "tests", "fixtures", "pool_exclusion_cases.json"), "utf8"),
  ) as { cases: unknown };
  assert.deepEqual(fixture.cases, cases, "rust/server/tests/fixtures/pool_exclusion_cases.json 이 이 표와 다르다");
});

test("#12 — 조회 이력 없는 키워드는 추이 null + 사유, 수집 안 된 키워드는 collected=false + 사유", async () => {
  const db = readOnly();
  try {
    const { body } = await buildKeywordDetail(db, "도마꽂이05", NOW);
    assert.equal(body.trend.series, null);
    assert.ok(body.missing.some((m) => m.field === "trendSeries" && /저장분이 없습니다/.test(m.reason)));
    const unknown = await buildKeywordDetail(db, "처음보는검색어", NOW);
    assert.equal(unknown.body.collected, false);
    assert.equal(unknown.body.candidate, null);
    assert.equal(unknown.body.head.verdict, null);
    assert.ok(unknown.body.missing.some((m) => /수집된 적 없는 키워드/.test(m.reason)));
    assert.equal(unknown.asOf, NOW.toISOString());
  } finally {
    db.close();
  }
});

// ── #14 SKU ────────────────────────────────────────────────────────────────
const SKU_KEYWORD = "스텐수저통";
{
  const db = new DatabaseSync(DB_PATH);
  // 원가는 도매꾹 상세로 확정한 값(cost_source='detail')만 판정에 쓴다. 1003 은 같은 종류 상품군 중앙값(판매가 예측)만 있다.
  const match = db.prepare(
    `INSERT INTO product_match(matched_date, keyword, dome_no, dome_market, dome_name, dome_price, deli_fee, deli_who,
       market_source, market_name, market_price, similarity, verdict, verdict_note, breakeven, margin, margin_rate,
       cost_source, predicted_price, predicted_n, predicted_samples, market_review_count)
     VALUES(?, ?, ?, 'supply', ?, ?, 0, 'C', 'serpapi_naver', ?, ?, ?, ?, ?, NULL, ?, ?, 'detail', ?, ?, ?, ?)`,
  );
  const five = JSON.stringify([9_000, 9_500, 9_900, 10_000, 11_000].map((price, i) => ({ title: "수저통 걸이형", price, mall: `판매처${i}` })));
  match.run(DAY, SKU_KEYWORD, "1001", "모벵스턴 스텐 수저통 원형", 5_000, "모벵스턴 스텐 수저통 원형", 12_000, 0.92, "matched", "확정 짝", 3_000, 0.25, null, null, null, 40);
  match.run(DAY, SKU_KEYWORD, "1002", "모벵스턴 스텐 수저통 사각", 9_000, "모벵스턴 스텐 수저통 사각", 11_000, 0.9, "matched", "확정 짝", 500, 0.05, null, null, null, 40);
  match.run(DAY, SKU_KEYWORD, "1003", "수저통 걸이형", 4_000, null, null, 0.5, "ambiguous", "비슷한 5건", null, null, 9_900, 5, five, null);
  match.run(DAY, SKU_KEYWORD, "1004", "사시미칼 꽂이 수저통", 4_500, null, null, 0, "no_match", "못 찾음", null, null, null, null, null, null);
  const item = db.prepare(
    `INSERT INTO market_item(snapshot_date, keyword, source, name, price, review_count) VALUES(?, ?, 'serpapi_naver', ?, ?, ?)`,
  );
  for (let i = 0; i < 10; i += 1) item.run(DAY, SKU_KEYWORD, `수저통 표본 ${i}`, 9_000 + i * 1_200, i % 2 === 0 ? 30 : 0);
  const at = "2026-09-23T10:00:00.000Z";
  const base = { currency: "KRW", priceMax: null, shippingPrice: 3_000, minOrderQty: 1, seller: "", rating: null, reviewCount: null, salesText: "", url: "", image: "", category: "", brand: "", maker: "", discountText: "", collectedAt: at };
  const payload = {
    ok: true,
    keyword: SKU_KEYWORD,
    overseasKeyword: "spoon holder",
    mode: "full",
    items: [
      { ...base, id: "2001", platform: "domeggook", title: "스텐 수저통 대형", priceMin: 6_000, priceKrw: 6_000, image: "https://img/2001.jpg", matchStatus: "matched", matchScore: 1, matchReason: "검색어 문구 포함" },
      { ...base, id: "x1", platform: "1688", title: "不锈钢筷子筒", priceMin: 15, currency: "CNY", priceKrw: 2_900, matchStatus: "weak", matchScore: 0, matchReason: "표기 언어가 달라 자동 대조 보류" },
      { ...base, id: "n1", platform: "naver", title: "수저통 전용 케이스", priceMin: 3_000, priceKrw: 3_000, matchStatus: "excluded", matchScore: 0, matchReason: "검색어에 없는 액세서리 '케이스'" },
    ],
    attempts: [
      { platform: "naver", ok: true, itemCount: 1, reason: "", elapsedMs: 10 },
      { platform: "coupang", ok: false, itemCount: 0, reason: "차단(403)", elapsedMs: 10 },
      { platform: "domeggook", ok: true, itemCount: 1, reason: "", elapsedMs: 10 },
    ],
    summaries: [],
    analytics: {},
    collectedAt: at,
    cached: false,
    fx: null,
    fxReason: null,
  };
  db.prepare(
    `INSERT INTO source_crawl_cache(cache_key, keyword, mode, payload_json, collected_at, expires_at) VALUES(?, ?, 'full', ?, ?, ?)`,
  ).run("k-full", SKU_KEYWORD, JSON.stringify(payload), at, "2026-09-24T08:00:00.000Z");
  db.prepare(
    `INSERT INTO product_draft(id, keyword, title, supply_source, supply_no, supply_url, supply_cost, price_basis,
       price_low, price_mid, price_high, price_floor, margin_rate, evidence_json, status, created_at, updated_at)
     VALUES('supply:1001@2026-09-23', ?, '스텐 수저통 원형', '도매매', '1001', '', 5000, 'confirmed', 12000, 12000, 12000, 7000, 0.25, '{}', 'ai_reviewed', ?, ?)`,
  ).run(SKU_KEYWORD, at, at);
  db.close();
}

test("#14 SKU 후보 — 저장분만으로 경로·매입처·판정·초안·소스 상태를 싣는다", async () => {
  const db = readOnly();
  try {
    const { body, asOf } = await buildSkus(db, SKU_KEYWORD, null, NOW);
    assert.equal(body.state, "looked-up");
    const byId = new Map(body.rows.map((r) => [r.id, r]));
    assert.deepEqual([...byId.keys()].sort(), ["1688:x1", "dome:2001", "supply:1001", "supply:1002", "supply:1003", "supply:1004"]);

    const exact = byId.get("supply:1001")!;
    assert.equal(exact.route, "EXACT");
    assert.equal(exact.buyVia, "위탁");
    assert.equal(exact.minMarginRate, 0.1);
    assert.equal(exact.margin.basis, "confirmed");
    assert.equal(exact.verdict, "S급");
    // 마진은 저장값(margin_rate 0.25)이 아니라 같은 계산기(lib/margin.ts judgeSale → calcMargin)로 다시 낸다
    const m1001 = calcMargin({ sellPrice: 12_000, costPrice: 5_000, shippingFee: 0, shippingBearer: "C" });
    assert.equal(exact.margin.rate, m1001.marginRate);
    assert.ok(Math.abs((exact.vsMin ?? 0) - (m1001.marginRate - 0.1)) < 1e-9);
    assert.deepEqual(exact.draft, { id: "supply:1001@2026-09-23", status: "ai_reviewed", updatedAt: "2026-09-23T10:00:00.000Z" });

    assert.equal(byId.get("supply:1002")!.verdict, "탈락", "최소마진 미달");
    assert.match(byId.get("supply:1002")!.verdictReason, /^비추천 — 동일상품가 11,000원 < 최소마진가 11,538원/);
    const band = byId.get("supply:1003")!;
    assert.equal(band.route, "신규등록");
    assert.equal(band.sale.basis, "band");
    assert.equal(band.sale.price, 9_900, "판매가 예측 = 같은 종류 상품군 중앙값");
    assert.equal(band.margin.basis, "suggested", "비슷한 상품만 있으면 판매가 예측 기준 마진");
    assert.equal(band.verdict, "검토");
    assert.equal(byId.get("supply:1004")!.verdict, "탈락", "상품명이 법무 BLOCK(사시미칼)");
    assert.equal(byId.get("supply:1004")!.legal.blocked, true);

    const dome = byId.get("dome:2001")!;
    assert.equal(dome.buyVia, "사입");
    assert.equal(dome.minMarginRate, 0.15);
    assert.equal(dome.image, "https://img/2001.jpg");
    assert.deepEqual(dome.from, ["source"]);

    const overseas = byId.get("1688:x1")!;
    assert.equal(overseas.buyVia, "해외");
    assert.equal(overseas.route, "신규등록");
    assert.equal(overseas.verdict, "관찰");
    assert.equal(overseas.cost.amount, 2_900);
    assert.equal(overseas.cost.currency, "CNY");
    assert.match(overseas.cost.costNote ?? "", /관세/);

    assert.deepEqual(body.otherProducts.map((o) => o.title), ["수저통 전용 케이스"]);
    const coupang = body.sources.find((s) => s.source === "coupang");
    assert.equal(coupang?.ok, false);
    assert.equal(coupang?.reason, "차단(403)");
    assert.equal(coupang?.stale, true, "유효기간이 지난 저장분은 stale");
    assert.equal(body.sources.find((s) => s.source === "match")?.count, 4);
    assert.equal(asOf, "2026-09-23T10:00:00.000Z");

    // 판정 순서: S급 → 검토 → 관찰 → 탈락
    const order = { S급: 0, 검토: 1, 관찰: 2, 탈락: 3 } as const;
    const ranks = body.rows.map((r) => order[r.verdict]);
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
    assert.ok(!JSON.stringify(body).includes(NO_EXTERNAL_REASON), "GET 경로에서 외부 조회 의존성이 불렸다");
  } finally {
    db.close();
  }
});

test("#14 저장 배송비는 총액 판단에 전달하고 휴지통 초안은 바로가기에 보이지 않는다", async () => {
  const writer = new DatabaseSync(DB_PATH);
  const before = writer.prepare("SELECT market_shipping_fee, predicted_samples FROM product_match WHERE keyword=? AND dome_no IN ('1001','1003') ORDER BY dome_no").all(SKU_KEYWORD) as { market_shipping_fee: number | null; predicted_samples: string | null }[];
  try {
    writer.prepare("UPDATE product_match SET market_shipping_fee=3000 WHERE keyword=? AND dome_no='1001'").run(SKU_KEYWORD);
    const samples = [9_000, 9_500, 9_900, 10_000, 11_000].map((price, i) => ({ title: `수저통 ${i}`, price, shippingFee: i === 2 ? 0 : 12_000 - price }));
    writer.prepare("UPDATE product_match SET predicted_samples=? WHERE keyword=? AND dome_no='1003'").run(JSON.stringify(samples), SKU_KEYWORD);
    writer.prepare("UPDATE product_draft SET status='trashed' WHERE id='supply:1001@2026-09-23'").run();
    const db = readOnly();
    try {
      const { body } = await buildSkus(db, SKU_KEYWORD, null, NOW);
      const exact = body.rows.find((r) => r.id === "supply:1001")!;
      assert.equal(exact.sale.price, 15_000, "시장 상품가 12,000 + 배송비 3,000");
      assert.equal(exact.margin.rate, calcMargin({ sellPrice: 15_000, costPrice: 5_000, shippingFee: 0, shippingBearer: "C" }).marginRate);
      assert.equal(exact.draft, null, "휴지통 초안 바로가기 제거");
      assert.equal(body.rows.find((r) => r.id === "supply:1003")!.sale.price, 12_000, "예측도 배송 포함 표본 중앙값");
    } finally { db.close(); }
  } finally {
    writer.prepare("UPDATE product_match SET market_shipping_fee=? WHERE keyword=? AND dome_no='1001'").run(before[0].market_shipping_fee, SKU_KEYWORD);
    writer.prepare("UPDATE product_match SET predicted_samples=? WHERE keyword=? AND dome_no='1003'").run(before[1].predicted_samples, SKU_KEYWORD);
    writer.prepare("UPDATE product_draft SET status='ai_reviewed' WHERE id='supply:1001@2026-09-23'").run();
    writer.close();
  }
});

test("#14 — 조회 전 키워드는 not-looked-up + 사유, 상세 확인 결과(메모리)는 행에 겹친다", async () => {
  const db = readOnly();
  try {
    const empty = await buildSkus(db, "아무도안본키워드", null, NOW);
    assert.equal(empty.body.state, "not-looked-up");
    assert.deepEqual(empty.body.rows, []);
    assert.ok(empty.body.missing.some((m) => /아직 상품을 조회하지 않았습니다/.test(m.reason)));

    const progress = {
      keyword: SKU_KEYWORD,
      running: false,
      phase: "완료" as const,
      scanned: 5,
      targets: 0,
      opened: 2,
      picked: 1,
      startedAt: "2026-09-24T08:30:00.000Z",
      finishedAt: "2026-09-24T08:40:00.000Z",
      current: null,
      reason: null,
      result: {
        picked: [],
        newListings: [
          { id: "supply:1003", title: "수저통 걸이형", grade: "B", score: 70, cost: 4_000, sellPrice: 9_900, marginRate: 0.22, basis: "비슷한 상품 12건 중앙", pricingMode: "new_listing" as const, pricingViability: "viable" as const, marketMedian: 10_000, marketP75: 12_000, marketSampleN: 12, soldSampleN: 3, image: null, marketImage: null, sellerCount: null, url: "" },
        ],
        watch: [],
        blockedBy: {},
        rejected: [],
        tookMs: 1,
        criteria: {} as never,
      },
    };
    const withDetail = await buildSkus(db, SKU_KEYWORD, progress, NOW);
    const row = withDetail.body.rows.find((r) => r.id === "supply:1003")!;
    assert.equal(row.verdict, "검토", "신규등록 + 최소마진 이상");
    assert.equal(row.margin.basis, "detail");
    assert.ok(row.from.includes("detail"));
    assert.ok(withDetail.body.missing.some((m) => m.field === "detail"), "상세 확인 결과가 저장되지 않는다는 사실을 알린다");
  } finally {
    db.close();
  }
});

test("🔴 #14 — 판매 흔적 없는 짝(matched · 리뷰 0) + 예측 판정은 신규등록 경로(unknown 아님) · 배치 문구의 근거 문장을 두 번 싣지 않는다", async () => {
  const KW = "회전컵홀더판매흔적";
  const samples = JSON.stringify([1_580, 2_000, 2_250, 2_250, 2_600, 3_000].map((price, i) => ({ title: "회전 컵홀더", price, mall: `판매처${i}`, reviewCount: 12 })));
  // 배치 대조(lib/sourcingPipeline.ts summarizeAutoMatch)가 남기는 모양 그대로 — "사실 · 근거 문구 · 판정 — 사유"
  const note =
    "확정 짝(유사도 0.90) — 브랜드·제목이 일치합니다 · 판매가 예측 · 같은 종류 상품 6건 중앙값 · 동일상품 brightdata_naver 회전 컵홀더 10,200원은 판매 흔적 없음(리뷰 0건) — 등록가일 뿐이라 판매가 근거가 아닙니다 · 추천 — 예측가 2,250원 ≥ 최소마진가 1,338원(최소마진 10%)";
  const w = new DatabaseSync(DB_PATH);
  w.prepare(
    `INSERT INTO product_match(matched_date, keyword, dome_no, dome_market, dome_name, dome_price, deli_fee, deli_who,
       market_source, market_name, market_price, similarity, verdict, verdict_note, breakeven, margin, margin_rate,
       cost_source, predicted_price, predicted_n, predicted_samples, market_review_count, predicted_sold_n)
     VALUES(?, ?, '3001', 'supply', '회전 컵홀더', 1000, 0, 'C', 'brightdata_naver', '회전 컵홀더', 10200, 0.9, 'matched', ?, NULL, NULL, NULL,
       'detail', 2250, 6, ?, 0, 6)`,
  ).run(DAY, KW, note, samples);
  w.close();
  const db = readOnly();
  try {
    const { body } = await buildSkus(db, KW, null, NOW);
    const row = body.rows.find((r) => r.id === "supply:3001")!;
    assert.equal(row.sale.basis, "band");
    assert.equal(row.sale.price, 2_250);
    assert.equal(row.route, "신규등록", "예측 판정이면 짝이 있어도 신규등록 경로");
    assert.equal(row.sale.label.split("판매 흔적 없음(리뷰 0건)").length - 1, 1, row.sale.label);
    assert.doesNotMatch(row.sale.label, /확정 짝\(유사도 0.90\)/, "과거 저장 판정 대신 현재 재검증 근거를 보인다");
  } finally {
    db.close();
  }
});

test("최신 no_match 뒤에 옛 matched를 되살리지 않고 같은 날짜는 저장 id 순서로 고른다", () => {
  const db = new DatabaseSync(DB_PATH);
  try {
    const put = db.prepare(`INSERT INTO product_match(matched_date,keyword,dome_no,dome_market,dome_name,dome_price,market_name,market_price,verdict,market_source)
      VALUES('2026-10-09','저장순서회귀','991991',?,'모벵스턴 원형 수저통',5000,?,12000,?,?)`);
    put.run("", "모벵스턴 원형 수저통", "matched", "naver-old");
    put.run("supply", null, "no_match", "naver-new");
    put.run("dome", "모벵스턴 원형 수저통", "matched", "naver-dome");
  } finally { db.close(); }
  const selected = latestMatchedProducts(1000);
  assert.equal(selected.ok, true);
  if (!selected.ok) return;
  assert.deepEqual(selected.data.filter((m) => m.dome_no === "991991").map((m) => m.dome_market), ["dome"]);
  const history = productByNo("991991");
  assert.equal(history.ok, true);
  if (history.ok) assert.deepEqual(history.data.map((m) => m.verdict), ["matched", "no_match", "matched"]);
});

test("skuVerdict — 판정 단일 규칙(추천·비추천·판단 보류)을 네 등급으로 옮긴다", () => {
  const legalOk = { hits: [], worst: null, reason: null, blocked: false, needsAck: false, summary: "규칙표 해당 없음" };
  const base = {
    id: "supply:1", origin: "supply" as const, no: "1", title: "t", image: null, quadrant: "confirmed" as const, route: "EXACT" as const,
    buyVia: "위탁" as const,
    // 원가 5,000·착불·위탁 10% → 최소마진가 6,683원
    cost: { amount: 5_000, original: 5_000, currency: "KRW", moq: null, shipFee: 0, shipBearer: "C", url: null, costNote: null },
    sale: { basis: "same" as const, price: 12_000, label: "l", matchTitle: null, matchUrl: null, similarity: null, market: null, viability: null },
    margin: { unit: 1, rate: 0.2, basis: "confirmed" as const },
    minMarginRate: 0.1, vsMin: 0.1, legal: legalOk, draft: null, from: [], checkedAt: DAY, missing: [],
  };
  assert.equal(skuVerdict(base).verdict, "S급");
  assert.equal(skuVerdict({ ...base, sale: { ...base.sale, price: 6_000 } }).verdict, "탈락");
  assert.equal(skuVerdict({ ...base, legal: { ...legalOk, blocked: true } }).verdict, "탈락");
  // 판정은 판매가 vs 최소마진가 한 식 — 마진율 칸이 비어도(상세 확인 결과 등) 판매가·원가를 알면 판정한다
  assert.equal(skuVerdict({ ...base, margin: { unit: null, rate: null, basis: null } }).verdict, "S급");
  assert.equal(skuVerdict({ ...base, cost: { ...base.cost, amount: null } }).verdict, "관찰", "원가 없으면 판단 보류");
  const newListing = { ...base, route: "신규등록" as const, quadrant: "band" as const, sale: { ...base.sale, basis: "band" as const } };
  assert.equal(skuVerdict({ ...newListing, sale: { ...newListing.sale, viability: "strong" } }).verdict, "검토");
  // 🔴 규칙 변경(대표님 2026-09-24): 판정은 판매가(예측) vs 최소마진가 하나다 — 표본 사업성(watch·uncompetitive)으로 등급을 바꾸지 않는다
  assert.equal(skuVerdict({ ...newListing, sale: { ...newListing.sale, viability: "watch" } }).verdict, "검토");
  assert.equal(skuVerdict({ ...newListing, sale: { ...newListing.sale, viability: "uncompetitive" } }).verdict, "검토");
  // 판단 보류 — 원가 미확인이거나 판매가가 없으면 관찰
  assert.match(skuVerdict({ ...base, missing: [{ field: "cost", reason: "원가 미확인 — 목록가뿐" }] }).reason, /^판단 보류 — 원가 미확인/);
  assert.equal(skuVerdict({ ...base, missing: [{ field: "cost", reason: "원가 미확인" }] }).verdict, "관찰");
  assert.equal(skuVerdict({ ...base, sale: { ...base.sale, price: null } }).verdict, "관찰");
  // 경계 — 최소마진가와 같으면 추천, 1원 아래면 비추천
  assert.equal(skuVerdict({ ...base, sale: { ...base.sale, price: 6_410 } }).verdict, "S급");
  assert.equal(skuVerdict({ ...base, sale: { ...base.sale, price: 6_409 } }).verdict, "탈락");
  // 원가 1,000·착불·10%, 기본 실효 수수료 11.99%. 역산가 1,282는 원 단위 수수료 반올림 뒤 10% 미달이다.
  const small = { ...base, cost: { ...base.cost, amount: 1_000 } };
  const below = skuVerdict({ ...small, sale: { ...small.sale, price: 1_282 } });
  assert.equal(below.verdict, "탈락");
  assert.equal(below.reason, "비추천 — 동일상품가 1,282원 < 최소마진가 1,283원(위탁 10.0%)");
  const atFloor = skuVerdict({ ...small, sale: { ...small.sale, price: 1_283 } });
  assert.equal(atFloor.verdict, "S급");
  assert.equal(atFloor.reason, "추천(동일상품) — 동일상품가 1,283원 ≥ 최소마진가 1,283원(위탁 10.0%)");
  // 같은 입력의 judgeSale 과 같은 결론
  assert.equal(judgeSale({ cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, same: { price: 1_282, label: "x", reviewCount: 10 }, predicted: null }).judgement, "비추천");
});

// ── #4 상태 ────────────────────────────────────────────────────────────────
test("#4 상태 — 수집·매일 소싱·판매 적재: 메모리가 진실, 재시작 뒤엔 끝난 실행 행, 중단만 실패", () => {
  const running = collectJob(
    {
      promise: Promise.resolve(),
      lastStartedAt: Date.parse("2026-09-24T08:00:00.000Z"),
      lastError: null,
      progress: { phase: "bids", currentItem: "도마꽂이01", seedsTotal: 10, seedsOk: 4, seedsFailed: 1, unitsTotal: 50, unitsDone: 20, unitsFailed: 2, rowsWritten: 0, classified: 0, classificationTotal: 0, startedAt: "2026-09-24T08:00:00.000Z" },
      events: [],
      scopeFocus: null,
      refreshVersion: 0,
    },
    { started_at: "x", finished_at: "y", seeds_total: 9, seeds_ok: 9, seeds_failed: 0, error_text: null },
  );
  assert.deepEqual(
    { running: running.running, phase: running.phase, done: running.done, total: running.total, failed: running.failed, current: running.current, finishedAt: running.finishedAt },
    { running: true, phase: "bids", done: 20, total: 50, failed: 2, current: "도마꽂이01", finishedAt: null },
  );

  const idle = { promise: null, lastStartedAt: 0, lastError: null, progress: null, events: [], scopeFocus: null, refreshVersion: 0 };
  const note = { started_at: "2026-09-23T09:00:00Z", finished_at: "2026-09-23T10:00:00Z", seeds_total: 10, seeds_ok: 10, seeds_failed: 0, error_text: "큐레이션 수집 — 시장 16개" };
  assert.equal(collectJob(idle, note).lastError, null, "진행 메모는 실패가 아니다");
  assert.equal(collectJob(idle, note).done, 10);
  assert.match(collectJob(idle, { ...note, error_text: `${RUN_INTERRUPTED_MARK}큐레이션 수집 | 수집 중단: boom` }).lastError ?? "", /수집 중단: boom/);
  // 🔴 진행 메모 속 "중단"(단계별 멈춤 사유)은 실행 중단이 아니다 — 접두 표지만 본다
  assert.equal(collectJob(idle, { ...note, error_text: "입찰가 수집 · 중단(인증·키 오류, 남은 4건은 다음 수집)" }).lastError, null);
  assert.equal(collectJob(idle, null).startedAt, null);

  const daily = dailyJob(
    { running: false, date: null, trigger: null, startedAt: null, finishedAt: null, current: null, result: null, error: null },
    { started_at: "a", finished_at: "b", seeds_total: 20, seeds_ok: 7, seeds_failed: 3, error_text: "키워드-퍼스트 7개 · 초안 2건" },
  );
  assert.deepEqual([daily.done, daily.total, daily.failed, daily.lastError], [7, 20, 3, null]);
  // 요약에 "중단발 가발" 같은 키워드가 들어가도 실패가 아니다 · 표지가 붙은 행만 실패
  const idleDaily = { running: false, date: null, trigger: null, startedAt: null, finishedAt: null, current: null, result: null, error: null };
  const summaryRow = { started_at: "a", finished_at: "b", seeds_total: 1, seeds_ok: 1, seeds_failed: 0, error_text: "고른 이유 — 중단발 가발: ✓ 판매 속도" };
  assert.equal(dailyJob(idleDaily, summaryRow).lastError, null);
  assert.equal(dailyJob(idleDaily, { ...summaryRow, error_text: `${RUN_INTERRUPTED_MARK}LLM 없음` }).lastError, `${RUN_INTERRUPTED_MARK}LLM 없음`);

  const ops = opsJob(false, {
    lastFinished: { runId: 1, startedAt: "s", finishedAt: "f", trigger: "collection", ordersUpserted: 1, returnsUpserted: 0, revenueUpserted: 0, failures: ["반품 조회 실패 — 429"] },
    unfinished: null,
    lastOk: { orders: null, returns: null, revenue: null },
    gaps: [],
  });
  assert.deepEqual([ops.running, ops.failed, ops.lastError, ops.finishedAt], [false, 1, "반품 조회 실패 — 429", "f"]);
  assert.deepEqual(opsJob(false, null).lastError, null);

  const db = readOnly();
  try {
    assert.equal(lastFinishedRun(db, "sourcing"), null, "매일 소싱 실행 기록이 없으면 null");
  } finally {
    db.close();
  }
});

// ── #15·#16 조회·대조(가짜 의존성) ─────────────────────────────────────────
function fakeRunners(log: string[]) {
  let releaseFull: () => void = () => {};
  const gate = new Promise<void>((resolve) => (releaseFull = resolve));
  return {
    release: () => releaseFull(),
    runners: {
      source: async (keyword: string, mode: "quick" | "full", refresh: boolean) => {
        log.push(`source:${mode}:${refresh}`);
        if (mode === "full") await gate;
        return { ok: true, count: 12, reason: null };
      },
      market: async () => (log.push("market"), { ok: true, count: 30, reason: null }),
      supply: async () => {
        log.push("supply");
        throw new Error("도매꾹 401");
      },
      detail: async (keyword: string) => {
        log.push("detail");
        startRun(keyword);
        return { ok: true, started: true, count: null, reason: null };
      },
      match: async () => (log.push("match"), { ok: true, count: 6, total: null, failed: 0, reason: null }),
      extraction: readRun,
    },
  };
}

test("#15 quick — 세 조회를 기다려 단계별 결과, 한 단계가 던져도 다른 단계 결과는 남는다", async () => {
  const log: string[] = [];
  const { runners } = fakeRunners(log);
  const r = await runLookup("quick키워드", "quick", false, runners, NOW);
  assert.equal(r.jobId, null);
  assert.deepEqual(log.sort(), ["market", "source:quick:false", "supply"]);
  assert.deepEqual(
    r.steps.map((s) => [s.step, s.ok, s.count]),
    [["source", true, 12], ["market", true, 30], ["supply", false, null]],
  );
  assert.equal(r.steps[2].reason, "도매꾹 401");
});

test("#15 full — jobId 즉시, 진행은 #4 lookup 작업, 같은 키워드는 합류, 끝나면 실패 단계 사유", async () => {
  const log: string[] = [];
  const { runners, release } = fakeRunners(log);
  const first = await runLookup("full키워드", "full", true, runners, NOW);
  assert.equal(first.started, true);
  assert.ok(first.jobId);
  assert.ok(first.steps.every((s) => s.ok === null), "시작 응답은 진행 중 단계");
  const again = await runLookup("full키워드", "full", false, runners, NOW);
  assert.deepEqual([again.started, again.jobId], [false, first.jobId]);

  const during = keywordJobStates(keywordJobs().values(), readRun, NOW).find((j) => j.jobId === first.jobId);
  assert.equal(during?.kind, "lookup");
  assert.equal(during?.target, "full키워드");
  assert.equal(during?.running, true);

  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const done = keywordJobStates(keywordJobs().values(), readRun, new Date()).find((j) => j.jobId === first.jobId);
  assert.equal(done?.running, false);
  assert.deepEqual([done?.done, done?.total, done?.failed], [3, 3, 1]);
  assert.match(done?.lastError ?? "", /공급 수: 도매꾹 401/);
  assert.ok(log.includes("source:full:true"));
});

test("#15 detail — extractionRun 진행을 비추고, #4 는 기록부를 고치지 않는다(부작용 0)", async () => {
  const log: string[] = [];
  const { runners } = fakeRunners(log);
  const r = await runLookup("detail키워드", "detail", false, runners, NOW);
  assert.equal(r.started, true);
  finishRun("detail키워드", { phase: "완료", picked: 2 });
  const view = keywordJobStates(keywordJobs().values(), readRun, new Date()).find((j) => j.jobId === r.jobId);
  assert.equal(view?.running, false);
  assert.equal(view?.lastError, null);
  assert.equal(keywordJobs().get(r.jobId!)?.running, true, "GET 이 기록부를 고쳤다");
});

test("#16 대조 — jobId 즉시, 끝나면 저장 행 수가 done, 10분 지난 작업은 #4 에서 빠진다", async () => {
  const log: string[] = [];
  const { runners } = fakeRunners(log);
  const r = startMatch("match키워드", runners, NOW);
  assert.equal(r.started, true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const state = keywordJobStates(keywordJobs().values(), readRun, new Date()).find((j) => j.jobId === r.jobId);
  assert.deepEqual([state?.kind, state?.running, state?.done, state?.failed], ["match", false, 6, 0]);

  const old = startJob("lookup", "오래된키워드", "full", [], new Date("2026-09-24T07:00:00.000Z"));
  finishJob(old, {}, new Date("2026-09-24T07:05:00.000Z"));
  const listed = keywordJobStates(keywordJobs().values(), readRun, new Date("2026-09-24T07:20:00.000Z"));
  assert.ok(!listed.some((j) => j.jobId === old.jobId), "10분 지난 작업이 남아 있다");
});
