import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { draftOne, pickKeywords, rebuildDraft, recommendKeywords, runSourcing, scoreKeywordSnapshot, type RunDeps } from "../lib/sourcingRun.ts";
import { ensureCategoryPredictTable, storeKeywordScores } from "../lib/sourcingCollector.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import { calcMargin } from "../lib/margin.ts";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  return database;
}

/**
 * 키워드 테이블은 수집기(lib/sourcingCollector.ts)가 소유한다 — ensureSourcingSchema 에 없다.
 * recommendKeywords 가 읽는 컬럼만 최소로 만든다. 기본 시드 '주방'은 큐레이션 범위(active=1)다.
 */
function withKeywordTables(database: DatabaseSync): DatabaseSync {
  database.exec(`
    CREATE TABLE IF NOT EXISTS keyword_daily (snapshot_date TEXT, keyword TEXT, total_qc INTEGER, pl_avg_depth REAL DEFAULT 8,
      mobile_clk REAL DEFAULT 10, pc_clk REAL DEFAULT 1, bid1 INTEGER, bid3 INTEGER, seed TEXT DEFAULT '주방');
    CREATE TABLE IF NOT EXISTS keyword_category (keyword TEXT PRIMARY KEY, is_product INTEGER, sourcing_fit INTEGER, news_share REAL, adult INTEGER);
    CREATE TABLE IF NOT EXISTS seed_universe (seed TEXT PRIMARY KEY, cat1 TEXT, cat2 TEXT, active INTEGER, path TEXT);
    INSERT OR IGNORE INTO seed_universe VALUES ('주방', '주방용품', '조리용품', 1, '주방용품 > 조리용품 > 조리도구');
  `);
  return database;
}

/**
 * 기본 근거를 갖춘 키워드 한 줄 — 수요·광고(깊이·클릭·입찰가)·도매 매물·시세.
 * 확인 성분 가중치 93/144 = 0.65 — 신호 재료(검색 추이·시장 리뷰 표본·도매 이력)가 없으면 screen(0.60) 통과·auto(0.75) 확인 대기.
 * addSignalEvidence 를 더하면 134/144 = 0.93. bid·supply·price 를 빼면 근거가 떨어진다.
 */
function addKeyword(
  database: DatabaseSync,
  keyword: string,
  over: { qc?: number; bid?: number | null; supply?: number | null; price?: number | null; seed?: string; clicks?: number } = {},
): void {
  const clicks = over.clicks ?? 10;
  database
    .prepare(
      `INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, bid3, seed, mobile_clk, pc_clk)
       VALUES('2026-09-01', ?, ?, ?, ?, ?, 0)`,
    )
    .run(keyword, over.qc ?? 12_000, over.bid === undefined ? 1_500 : over.bid, over.seed ?? "주방", clicks);
  database.prepare("INSERT OR IGNORE INTO keyword_category(keyword, is_product, sourcing_fit) VALUES(?, 1, 1)").run(keyword);
  // 소속(상위·중위)은 lib/db.ts keywordLineageSql — 쿠팡 판정 → 키워드 자신인 시드 계보 → 분류 대기(NULL).
  //    수집된 키워드의 보통 모습 = 쿠팡 판정이 발굴 시드와 같은 경로로 난 것. 시드가 표에 없으면 판정도 없다(분류 대기).
  ensureCategoryPredictTable(database);
  database
    .prepare(
      `INSERT OR IGNORE INTO keyword_category_predict(keyword, category_id, category_path, top_category, mid_category, predicted_at, status)
       SELECT ?, NULL, path, cat1, cat2, '2026-09-01T00:00:00.000Z', 'ok' FROM seed_universe WHERE seed = ?`,
    )
    .run(keyword, over.seed ?? "주방");
  const supply = over.supply === undefined ? 30 : over.supply;
  if (supply != null) {
    database
      .prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES('2026-09-01', ?, 'supply', ?)")
      .run(keyword, supply);
  }
  const price = over.price === undefined ? 20_000 : over.price;
  if (price != null) {
    database
      .prepare(
        `INSERT INTO market_price(snapshot_date, keyword, source, sample_n, median, p25, p75, low, high)
         VALUES('2026-09-01', ?, 'danawa', 10, ?, ?, ?, ?, ?)`,
      )
      .run(keyword, price, price, price, price, price);
  }
}

/**
 * 신호 재료까지 갖춘 키워드 — 28일 전 검색 스냅샷(검색 가속도) · 도매 수집 2회(공급 안정성 · 가격 여유의 원가) ·
 * 리뷰 있는 시장 표본 2회(판매 속도 · 가격 여유 · 경쟁 과열 · 진입 장벽). 채점 직전 신호 계산(storeKeywordScores)이 이것으로 신호를 세운다.
 */
function addSignalEvidence(database: DatabaseSync, keyword: string): void {
  database
    .prepare(`INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, bid3, seed, mobile_clk, pc_clk) VALUES('2026-08-04', ?, 10000, 1500, '주방', 10, 0)`)
    .run(keyword);
  database
    .prepare("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count, median_cost, ship_fee, ship_bearer) VALUES('2026-08-20', ?, 'supply', 30, 5000, 3000, 'P')")
    .run(keyword);
  database.prepare("UPDATE supply_daily SET median_cost = 5000, ship_fee = 3000, ship_bearer = 'P' WHERE snapshot_date = '2026-09-01' AND keyword = ?").run(keyword);
  const item = database.prepare(
    "INSERT INTO market_item(snapshot_date, keyword, source, name, price, product_id, review_count) VALUES(?, ?, 'brightdata_naver', ?, 20000, ?, ?)",
  );
  for (let i = 0; i < 6; i += 1) {
    item.run("2026-08-20", keyword, `${keyword} 상품${i}`, `p${i}`, 100 + i * 10);
    item.run("2026-09-01", keyword, `${keyword} 상품${i}`, `p${i}`, 150 + i * 10);
  }
}

const SUPPLY = {
  no: "1",
  title: "스텐 수저통 3구 물빠짐",
  price: 5_000,
  thumb: "https://cdn1.domeggook.com/t.jpg",
};

test("공급 근거는 기존 28일 관측 창까지 인정하고 오래된 0의 제외 게이트는 유지한다", () => {
  const database = withKeywordTables(db());
  try {
    addKeyword(database, "신선한수저통");
    addKeyword(database, "지난수저통");
    addKeyword(database, "품절수저통", { supply: 0 });
    database.prepare("UPDATE supply_daily SET snapshot_date='2026-08-04' WHERE keyword='신선한수저통'").run();
    database.prepare("UPDATE supply_daily SET snapshot_date='2026-08-03' WHERE keyword IN ('지난수저통','품절수저통')").run();
    const result = scoreKeywordSnapshot(database, "2026-09-01");
    const fresh = result.rows.find((r) => r.keyword === "신선한수저통")!;
    const stale = result.rows.find((r) => r.keyword === "지난수저통")!;
    assert.equal(fresh.supplyCount, 30);
    assert.equal(stale.supplyCount, null);
    assert.equal(stale.components.find((c) => c.key === "sourceability")?.value, null);
    assert.match(stale.components.find((c) => c.key === "sourceability")?.raw ?? "", /2026-08-03.*28일.*미확인/);
    assert.ok(stale.coverage < fresh.coverage, "과거 공급수를 현재 근거로 세지 않는다");
    assert.equal(result.rows.some((r) => r.keyword === "품절수저통"), false, "공급 0 재진입 정책은 이번 변경에 포함하지 않는다");
  } finally { database.close(); }
});

const deps = (over: Partial<RunDeps> = {}): RunDeps => ({
  searchSupply: async () => ({ ok: true, data: { totalCount: 1, items: [SUPPLY as never] } }),
  searchMarket: async () => ({
    ok: true,
    data: {
      source: "brightdata_naver",
      items: [
        { title: "스텐 수저통 3구 물빠짐", price: 12_000, link: null, reviewCount: 300, rating: 4.7 },
        { title: "스텐 수저통 물빠짐 2구", price: 11_000, link: null, reviewCount: 120 },
        { title: "스텐 수저통 3구 걸이형", price: 13_000, link: null, reviewCount: 90 },
      ],
    },
  }),
  // 실제 계약 그대로 — items 가 없으면 상세가 .map 에서 죽는다.
  searchOverseas: async () => ({ ok: true, data: { query: "spoon holder", translated: true, translateNote: null, items: [] } }),
  fetchOffers: async () => ({ ok: false, reason: "없음" }),
  supplyDetail: async () => ({
    ok: true,
    data: {
      no: "1", title: SUPPLY.title, shippingFee: 0, shippingBearer: "S",
      priceDome: 5_000, priceSupply: 5_000, priceDomeTiers: [], priceSupplyTiers: [], supplyUnit: 1, domeUnit: 1,
      resaleMinimum: 0, returnShippingFee: 3_000, inventory: 50, domeMoq: 1,
      // 🔴 필드명은 countryName 이다(country 가 아니다) — 실제 SupplyDetail 계약 그대로 쓴다.
      countryName: "중국", manufacturer: "데몬하우스", model: "K-3",
      thumbOriginal: "https://cdn1.domeggook.com/main.jpg", imageReusable: true,
      hasSafetyCert: false, categoryPath: ["생활용품", "주방용품"], optionCount: 5,
    } as never,
  }),
  detailImages: async () => [
    "https://x.com/common/event_01.jpg",
    "https://x.com/prod_01.jpg",
    "https://x.com/prod_02.jpg",
  ],
  write: async () => "HERO: 물빠짐 스텐 수저통입니다.\nSEO: 수저통, 스텐수저통, 물빠짐수저통",
  now: () => new Date("2026-09-03T00:00:00.000Z"),
  ...over,
});

test("🔴 키워드 하나로 등록 직전까지 한 번에 흐른다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps());
  assert.equal(r.opened, 1, JSON.stringify(r.steps));
  assert.equal(r.drafted, 1);
  const step = r.steps[0];
  assert.ok(step.draft, step.note);
  // 사진이 실렸고 배너는 빠졌다
  const images = step.draft!.sections!.filter((s) => s.kind === "image");
  assert.equal(images.length, 2, "대표이미지 + 상품 사진");
  assert.ok(!images.some((s) => s.body.includes("event_01")), "배너가 실렸다");
  // 카피도 붙었다
  assert.ok(step.draft!.sections!.some((s) => s.kind === "hero"));
  assert.equal(r.ready, 1, `등록 준비가 안 됐다 — ${JSON.stringify(step.missing)}`);
  database.close();
});

test("🔴 쿠팡은 끝까지 남은 후보만 본다 — 동일상품 기준 비추천은 쿠팡을 열지 않고, 추천 후보만 연다(쿠팡 차단 2026-10-20)", async () => {
  const coupangCalls: string[] = [];
  const searchCoupangLive: RunDeps["searchCoupangLive"] = async (title) => {
    coupangCalls.push(title);
    return { ok: true, data: { query: title, items: [], fetchedAt: "2026-09-03T00:00:00.000Z", cached: false } };
  };

  // 매입 11,900 · 같은 상품 12,000(리뷰 300) → 동일상품 기준 비추천 — 쿠팡이 최저가를 더 낮춰도 비추천이라 열 필요가 없다
  const losing = db();
  const lost = await runSourcing(losing, { keyword: "수저통", take: 1 }, deps({
    searchCoupangLive,
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, priceSupply: 11_900, priceDome: 11_900 } } : base;
    },
  }));
  assert.equal(coupangCalls.length, 0, "판정이 바뀔 수 없는 후보에 쿠팡을 열었다");
  assert.match(lost.steps[0].note, /비추천/);
  losing.close();

  // 매입 5,000 · 같은 상품 12,000 → 추천 — 쿠팡에 더 싼 같은 상품이 있으면 판정이 바뀌므로 연다
  const winning = db();
  const won = await runSourcing(winning, { keyword: "수저통", take: 1 }, deps({ searchCoupangLive }));
  assert.equal(coupangCalls.length, 1);
  assert.equal(won.drafted, 1, won.steps[0].note);
  winning.close();
});

test("🔴 이미지 사용권이 없으면 사진을 싣지 않는다 — 저작권 문제다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, imageReusable: false } } : base;
    },
  }));
  assert.match(r.steps[0].note, /이미지 사용권 없음/);
  assert.ok(!r.steps[0].draft!.sections!.some((s) => s.kind === "image"));
  assert.ok(r.steps[0].missing.some((m) => /대표이미지/.test(m)), "없으면 없다고 말해야 한다");
  database.close();
});

test("카피가 죽어도 초안은 산다 — 사실 조각만으로도 사람이 이어 쓸 수 있다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    write: async () => { throw new Error("Ollama 타임아웃"); },
  }));
  assert.equal(r.drafted, 1);
  assert.ok(r.steps[0].draft!.sections!.some((s) => s.kind === "spec"));
  assert.ok(r.failures.some((f) => /Ollama 타임아웃/.test(f)), "조용히 넘기지 않는다");
  database.close();
});

test("사진 조회가 실패해도 멈추지 않고 사유를 남긴다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    detailImages: async () => { throw new Error("도매꾹 429"); },
  }));
  assert.equal(r.drafted, 1);
  assert.ok(r.failures.some((f) => /도매꾹 429/.test(f)));
  database.close();
});

test("도매 검색이 실패하면 사유를 그대로 낸다 — 빈 결과로 위장하지 않는다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    searchSupply: async () => ({ ok: false, reason: "도매꾹 인증 실패" }),
  }));
  assert.equal(r.drafted, 0);
  assert.deepEqual(r.failures, ["도매꾹 인증 실패"]);
  database.close();
});

test("🔴 재료가 갖춰져도 검수가 접으면 등록 준비가 아니다", async () => {
  // 실측(2026-09-03): 검수를 빼고 돌렸더니 "등록 준비 완료" 2건의 마진이
  // -13.3%(역마진)와 +72%(리뷰 0건 짝이라 아무도 안 사는 값)였다.
  // 재료만 보고 준비됐다고 하면 사람이 그대로 올린다.
  const database = db();
  // 절대 이익 하한 게이트(개당 1,000원)가 먼저 막으면 검수 층까지 못 간다 — 여기서는 **검수 층의 역마진 판정**을
  // 검증하는 것이므로 하한을 끈다(minProfitKrw). 하한 게이트 자체는 아래 별도 테스트가 검증한다.
  // 마진율 게이트(위탁 10%)도 여기서는 끈다 — 검수 층까지 내려보내야 검수의 역마진 판정을 볼 수 있다.
  const r = await runSourcing(database, { keyword: "수저통", take: 1, minProfitKrw: -1_000_000, minMarginRate: -1 }, deps({
    // 매입가가 판매가에 근접 — 역마진이다
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, priceSupply: 11_900, priceDome: 11_900 } } : base;
    },
  }));
  const step = r.steps[0];
  assert.ok(step.draft, step.note);
  assert.equal(step.review?.verdict, "drop", JSON.stringify(step.review?.findings));
  assert.equal(step.ok, false, "검수가 접었는데 등록 준비라고 하면 안 된다");
  assert.equal(r.ready, 0);
  assert.equal(r.dropped, 1);
  assert.match(step.note, /검수가 접었습니다/);
  database.close();
});

test("🔴 검수가 '확인 못 함'으로 남긴 것이 러너 요약에 올라온다", async () => {
  // 검수는 조회 실패를 삼키도록 설계돼 있다(못 봤다고 죽지 않게). 그래서 러너가
  // 명시적으로 올리지 않으면 "확인 못 함"이 조용히 사라진다.
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    supplyDetail: (() => {
      let n = 0;
      return async (no: string, market: "supply" | "dome") => {
        n += 1;
        // 첫 호출(상세)은 성공, 두 번째(검수 재조회)는 실패시킨다
        if (n > 1) throw new Error("도매꾹 타임아웃");
        return deps().supplyDetail(no, market);
      };
    })() as never,
  }));
  assert.ok(r.steps[0].draft, "초안은 살아야 한다");
  assert.ok(
    r.failures.some((f) => /검수: .*도매꾹 타임아웃/.test(f)),
    `검수가 못 본 것이 요약에 없다 — ${JSON.stringify(r.failures)}`,
  );
  database.close();
});

test("🔴 LLM 이 한 번 죽으면 그 실행에서는 다시 부르지 않는다", async () => {
  // 실측(2026-09-03): Ollama 무응답 상태에서 카피 180초 + 밴드검사 180초씩 기다렸다 —
  // 상품 한 건에 6분이 날아간다. 죽은 줄 알면서 계속 부르는 것은 "매끄럽게"의 반대다.
  const database = db();
  let calls = 0;
  const r = await runSourcing(database, { keyword: "수저통", take: 2 }, deps({
    searchSupply: async () => ({
      ok: true,
      data: { totalCount: 2, items: [SUPPLY as never, { ...SUPPLY, no: "2", title: "스텐 수저통 2구 물빠짐" } as never] },
    }),
    write: async () => { calls += 1; throw new Error("Ollama 타임아웃"); },
  }));
  assert.equal(r.drafted, 2, "초안은 둘 다 나온다");
  assert.equal(calls, 1, `죽은 뒤에도 ${calls}번 불렀다 — 한 번이어야 한다`);
  assert.ok(r.failures.some((f) => /건너뜁니다/.test(f)), JSON.stringify(r.failures));
  database.close();
});

test("밴드 검사가 전부 실패해도 같은 회로 차단기를 탄다", async () => {
  const database = db();
  let asked = 0;
  await runSourcing(database, { keyword: "수저통", take: 2 }, deps({
    searchSupply: async () => ({
      ok: true,
      data: { totalCount: 2, items: [SUPPLY as never, { ...SUPPLY, no: "2", title: "스텐 수저통 2구 물빠짐" } as never] },
    }),
    // 확정 짝 없이 **밴드만** 서게 한다 — doubtBand 는 밴드가 있어야 불린다.
    searchMarket: async () => ({
      ok: true,
      data: {
        source: "brightdata_naver",
        items: [
          { title: "스텐 수저통 물빠짐 2구형", price: 11_000, link: null, reviewCount: 120 },
          { title: "스텐 수저통 걸이형 대형", price: 13_000, link: null, reviewCount: 90 },
          { title: "스텐 수저통 사각 물빠짐", price: 12_500, link: null, reviewCount: 200 },
          { title: "스텐 수저통 원형 보관", price: 12_000, link: null, reviewCount: 60 },
        ],
      },
    }),
    doubtBand: async () => {
      asked += 1;
      return { suspect: [], failures: ["Ollama 타임아웃"] };
    },
  }));
  assert.equal(asked, 1, `죽은 뒤에도 ${asked}번 물었다`);
  database.close();
});

/**
 * 수집이 끝날 때 도는 채점을 그대로 돌린다 — 화면·자동 선택 경로는 **이 저장분만** 읽는다.
 * (대표님 지시 2026-09-22: "수집이 끝날 때 한 번에 계산해서 저장, 화면에서는 읽기만")
 */
function score(database: DatabaseSync, snapshotDate = "2026-09-01"): DatabaseSync {
  storeKeywordScores(database, snapshotDate);
  return database;
}

test("🔴 저장된 채점이 없으면 사유를 그대로 낸다 — 즉석 계산으로 대체하지 않는다", () => {
  const database = withKeywordTables(db());
  addKeyword(database, "수저통");
  // 표 자체가 없는 상태(수집이 한 번도 안 끝남)
  const before = recommendKeywords(database, { limit: 10, lane: "screen" });
  assert.deepEqual(before.rows, []);
  assert.equal(before.scoredAt, null);
  assert.match(before.reason ?? "", /아직 채점 전/);
  assert.deepEqual(pickKeywords(database, { limit: 10 }).keywords, []);
  assert.match(pickKeywords(database, { limit: 10 }).reason ?? "", /아직 채점 전/);

  // 다른 날짜만 채점해 두면 오늘 스냅샷은 여전히 "채점 전"이다 — 어제 점수를 오늘 것처럼 내지 않는다.
  score(database, "2026-08-31");
  const stale = recommendKeywords(database, { limit: 10, lane: "screen" });
  assert.deepEqual(stale.rows, []);
  assert.match(stale.reason ?? "", /2026-09-01 스냅샷의 저장된 점수가 없습니다/);

  score(database);
  const after = recommendKeywords(database, { limit: 10, lane: "screen" });
  assert.deepEqual(after.rows.map((row) => row.keyword), ["수저통"]);
  assert.equal(after.reason, null, "읽혔으면 사유가 없다");
  assert.ok(after.scoredAt, "채점 시각이 따라온다");
  assert.ok(after.rows[0].components.length > 0, "성분 근거가 저장분에서 그대로 온다");
  // 🔴 사유 카드는 엄격 파서(lib/db.ts parseKeywordReasons) 한 곳 — 계약 밖 모양(asOf 키 누락)·손상은 빈 카드로 숨기지 않고 던진다(Rust #10 500 과 같다)
  database.prepare("UPDATE keyword_score SET reasons = ? WHERE keyword = '수저통'").run(JSON.stringify([{ signal: "salesVelocity", tone: "good", text: "리뷰 주 +30건" }]));
  assert.throws(() => recommendKeywords(database, { limit: 10, lane: "screen" }), /수저통 사유 카드\(keyword_score\.reasons\) 해석 실패 — 0번째 줄 asOf/);
  database.prepare("UPDATE keyword_score SET reasons = NULL WHERE keyword = '수저통'").run();
  assert.deepEqual(recommendKeywords(database, { limit: 10, lane: "screen" }).rows[0].reasons, [], "옛 행(NULL)은 빈 배열");
  // 폐기한 신호(가격 여유 — 키워드 시장 중앙값 비교, 2026-10-11)는 옛 행에 남아 있어도 읽을 때 뺀다(손상 아님)
  database.prepare("UPDATE keyword_score SET reasons = ? WHERE keyword = '수저통'").run(JSON.stringify([
    { signal: "priceRoom", tone: "good", text: "판매 흔적 상품 5개 중앙 15,000원 − 최소마진가 9,000원", asOf: "2026-09-01" },
    { signal: "salesVelocity", tone: "good", text: "리뷰 주 +30건", asOf: "2026-09-01" },
  ]));
  assert.deepEqual(recommendKeywords(database, { limit: 10, lane: "screen" }).rows[0].reasons.map((r) => r.signal), ["salesVelocity"]);
  database.close();
});

test("🔴 자동 키워드 선택 — 분류가 1순위, 접미사 규칙이 그 위에 얹힌다", () => {
  // 실측(2026-09-03): 접미사 규칙만으로는 상위 60건 중 3건만 막혔고
  // "고양이의날·장염증상·포메라니안"이 그대로 남았다. is_product/sourcing_fit 을 함께 쓰면
  // 상위 25건 중 비상품이 "속눈썹연장" 정도로 줄었다(약 92%).
  const database = withKeywordTables(db());
  for (const keyword of ["경추베개", "속눈썹연장", "반도체", "소품샵", "모니터", "단체티주문제작"]) {
    addKeyword(database, keyword);
    addSignalEvidence(database, keyword);
  }
  database.exec("UPDATE keyword_category SET is_product=0, sourcing_fit=0 WHERE keyword IN ('반도체','소품샵')");
  score(database);
  const picked = pickKeywords(database, { limit: 10 }).keywords;
  assert.ok(picked.includes("경추베개"));
  assert.ok(picked.includes("모니터"));
  assert.ok(!picked.includes("반도체"), "is_product=0 은 안 고른다");
  assert.ok(!picked.includes("소품샵"), "장소는 안 고른다");
  // 🔴 "속눈썹연장"은 **걸러지지 않는다.** SERVICE_SUFFIX 가 "연장"을 일부러 뺐기 때문이다
  //    (넣으면 물호스연장·수도꼭지연장 같은 진짜 부품이 함께 죽는다 — grade.ts 주석).
  //    사전 판정으로 다 잡으려 하지 않는다는 뜻이고, 도매 검색이 0건이면 파이프라인이 버린다.
  assert.ok(picked.includes("속눈썹연장"), "규칙이 못 잡는 것은 못 잡는다고 고정해 둔다");
  // 접미사가 결정적인 것은 분류가 통과시켜도 규칙이 잡는다.
  assert.ok(!picked.includes("단체티주문제작"), "'제작' 은 규칙이 잡는다");
  database.close();
});

test("풀 조건 — 검색량 창(1,000~60,000)·광고 클릭·확인된 공급 0건·이미 돌린 키워드", () => {
  const database = withKeywordTables(db());
  addKeyword(database, "거대키워드", { qc: 500_000 });
  addKeyword(database, "미세키워드", { qc: 900 });
  addKeyword(database, "적정키워드", { qc: 1_000 });
  addKeyword(database, "클릭없음", { clicks: 0 });
  addKeyword(database, "매물없음", { supply: 0 });
  addKeyword(database, "수저통");
  const result = recommendKeywords(score(database), { limit: 10, lane: "screen", exclude: ["수저통"] });
  assert.deepEqual(result.rows.map((row) => row.keyword), ["적정키워드"]);
  assert.equal(result.poolSize, 1);
  database.close();
});

test("🔴 조건검색은 SQL 에서 건다 — 월검색량·공급·근거 비율·상위/중위·판정·부분일치", () => {
  const database = withKeywordTables(db());
  database.exec(`INSERT INTO seed_universe VALUES ('캠핑', '스포츠/레져', '캠핑', 1, '스포츠/레져 > 캠핑 > 캠핑의자')`);
  addKeyword(database, "수저통", { qc: 12_000, supply: 30 });
  addKeyword(database, "수저통대형", { qc: 40_000, supply: 5 });
  addKeyword(database, "캠핑의자", { qc: 12_000, supply: 30, seed: "캠핑" });
  addKeyword(database, "입찰가없음", { bid: null }); // 43/139 = 0.31 → screen 기준 미만
  // 시장 리뷰 표본(판매 흔적)이 있어야 화면 기준(0.60)을 넘는다 — 88/139 = 0.63. 입찰가없음은 표본이 있어도 63/139
  const review = database.prepare(
    "INSERT INTO market_item(snapshot_date, keyword, source, name, price, product_id, review_count) VALUES('2026-09-01', ?, 'brightdata_naver', ?, 20000, ?, 900)",
  );
  for (const kw of ["수저통", "수저통대형", "캠핑의자", "입찰가없음"]) for (let i = 0; i < 3; i += 1) review.run(kw, `${kw} ${i}`, `${kw}${i}`);
  score(database);

  const only = (input: Parameters<typeof recommendKeywords>[1]) =>
    recommendKeywords(database, input).rows.map((row) => row.keyword);

  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { minMonthlyQc: 20_000 } }), ["수저통대형"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { maxMonthlyQc: 20_000 } }).sort(), ["수저통", "입찰가없음", "캠핑의자"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { minSupplyCount: 10 } }).sort(), ["수저통", "입찰가없음", "캠핑의자"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { midCategory: "캠핑" } }), ["캠핑의자"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { topCategory: "주방용품" } }).sort(), ["수저통", "수저통대형", "입찰가없음"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { keywordLike: "수저" } }).sort(), ["수저통", "수저통대형"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { verdict: "확인 대기" } }), ["입찰가없음"]);
  assert.deepEqual(only({ limit: 10, lane: "screen", filters: { minCoverage: 0.6 } }).sort(), ["수저통", "수저통대형", "캠핑의자"]);

  // 조건검색이 좁혀도 poolSize 는 저장분 전체를 말한다 — "몇 건 중 몇 건"을 화면이 셀 수 있어야 한다.
  const narrow = recommendKeywords(database, { limit: 10, lane: "screen", filters: { keywordLike: "수저" } });
  assert.equal(narrow.poolSize, 4);
  assert.equal(narrow.totals.passed + narrow.totals.pending, 2);
  database.close();
});

test("🔴 큐레이션 범위 밖 시드로 수집된 키워드는 추천하지 않는다", () => {
  const database = withKeywordTables(db());
  database.exec(`INSERT INTO seed_universe VALUES ('유아수납', '출산/유아동', '유아가구/인테리어', 0, '출산/유아동 > 유아가구/인테리어 > 유아수납/정리함')`);
  addKeyword(database, "유아수납함", { seed: "유아수납" });
  addKeyword(database, "시드모름", { seed: "사라진시드" });
  addKeyword(database, "수저통");
  const keywords = recommendKeywords(score(database), { limit: 10, lane: "screen" }).rows.map((row) => row.keyword);
  assert.deepEqual(keywords, ["수저통"]);
  database.close();
});

test("🔴 카테고리가 맞아도 키워드 자체가 인증·판매금지 품목이면 추천하지 않는다 — 시장 보정은 키워드에도 똑같이", () => {
  const database = withKeywordTables(db());
  database.exec(`INSERT INTO seed_universe VALUES ('강아지분유', '반려/애완용품', '강아지 사료/간식/영양제', 1, '반려/애완용품 > 강아지 사료/간식/영양제 > 분유')`);
  addKeyword(database, "맥세이프보조배터리"); // cert-electric "보조배터리"
  addKeyword(database, "도검"); // block-sword
  addKeyword(database, "강아지분유", { seed: "강아지분유" }); // cert-kids "분유" — 반려 시장 ignoreRules 로 보정
  addKeyword(database, "수저통");
  const result = recommendKeywords(score(database), { limit: 10, lane: "screen" });
  assert.deepEqual(result.rows.map((row) => row.keyword).sort(), ["강아지분유", "수저통"]);
  assert.equal(result.totals.legalExcluded, 2, "뺀 수를 숨기지 않는다");
  // 뺀 이유도 표에 남는다 — 나중에 "왜 빠졌냐"를 데이터로 답할 수 있어야 한다.
  const blocked = database
    .prepare("SELECT keyword, blocked_reason FROM keyword_score WHERE legal_blocked=1 ORDER BY keyword")
    .all() as unknown as { keyword: string; blocked_reason: string }[];
  assert.deepEqual(blocked.map((row) => row.keyword), ["도검", "맥세이프보조배터리"]);
  assert.ok(blocked.every((row) => row.blocked_reason.length > 0));
  assert.ok(!pickKeywords(database, { limit: 10 }).keywords.includes("맥세이프보조배터리"));
  database.close();
});

test("신뢰도(근거 비율) 분리 — auto 0.75 · screen 0.60 미만은 '확인 대기'로 따로 나온다", () => {
  const database = withKeywordTables(db());
  addKeyword(database, "근거충분"); // 121/131 = 0.92 — 신호·시장 리뷰 재료까지(비는 것은 수집 경로가 없는 경쟁강도뿐)
  addSignalEvidence(database, "근거충분");
  addKeyword(database, "신호없음"); // 68/131 = 0.52 — 판매 흔적(시장 리뷰)·판매 속도가 미확인이라 화면 기준(0.60)도 미만 — 팔리는지 모르는 키워드(2026-10-01 재설계)
  addKeyword(database, "입찰가없음", { bid: null }); // 43/131 = 0.33
  score(database);

  const auto = recommendKeywords(database, { limit: 10, lane: "auto" });
  const verdict = (rows: typeof auto.rows, keyword: string) => rows.find((row) => row.keyword === keyword)?.verdict;
  assert.equal(verdict(auto.rows, "근거충분"), "통과");
  assert.equal(verdict(auto.rows, "신호없음"), "확인 대기");
  assert.equal(verdict(auto.rows, "입찰가없음"), "확인 대기");

  const screen = recommendKeywords(database, { limit: 10, lane: "screen" });
  assert.equal(verdict(screen.rows, "근거충분"), "통과");
  assert.equal(verdict(screen.rows, "신호없음"), "확인 대기");
  assert.equal(verdict(screen.rows, "입찰가없음"), "확인 대기");
  const full = screen.rows.find((row) => row.keyword === "근거충분")!;
  assert.ok(Math.abs(full.coverage - 121 / 131) < 1e-9, String(full.coverage));
  assert.match(recommendKeywords(database, { limit: 10, lane: "auto" }).rows.find((row) => row.keyword === "신호없음")!.reason, /판매 속도/, "무엇이 비어서 대기인지 말한다");

  const pending = screen.rows.find((row) => row.keyword === "입찰가없음")!;
  assert.ok(Math.abs(pending.coverage - 43 / 131) < 1e-9, String(pending.coverage));
  assert.match(pending.reason, /광고 클릭단가/, "무엇이 비어서 대기인지 한 줄로 말한다");
  assert.deepEqual([pending.top, pending.mid], ["주방용품", "조리용품"]);
  // 통과가 먼저, 확인 대기가 뒤에 온다.
  assert.equal(screen.rows.at(-1)?.verdict, "확인 대기");
  // 자동 초안은 통과만 쓴다.
  assert.deepEqual(pickKeywords(database, { limit: 10 }).keywords, ["근거충분"]);
  database.close();
});

test("점수순 + 같은 중위에서 최대 3개 — 한 분야 몰림 방지", () => {
  const database = withKeywordTables(db());
  database.exec(`INSERT INTO seed_universe VALUES ('캠핑', '스포츠/레져', '캠핑', 1, '스포츠/레져 > 캠핑 > 캠핑의자')`);
  // 광고 클릭단가(가중 25)만 다르게 — 비쌀수록 돈이 도는 키워드라 위로 간다.
  addKeyword(database, "주방1", { bid: 7_000 });
  addKeyword(database, "주방2", { bid: 5_000 });
  addKeyword(database, "주방3", { bid: 3_000 });
  addKeyword(database, "주방4", { bid: 2_000 });
  addKeyword(database, "캠핑의자", { bid: 400, seed: "캠핑" });
  const rows = recommendKeywords(score(database), { limit: 10, lane: "screen" }).rows;
  assert.deepEqual(rows.map((row) => row.keyword), ["주방1", "주방2", "주방3", "캠핑의자"]);
  assert.ok(rows.every((row, index) => index === 0 || rows[index - 1].score >= row.score));
  assert.deepEqual(rows.map((row) => row.mid), ["조리용품", "조리용품", "조리용품", "캠핑"]);
  database.close();
});

test("🔴 비전이 읽은 모델명·KC 가 사양 조각과 등록 사양(ProductSpec)에 실린다 — 모델명이 있어야 등록 게이트를 넘는다", async () => {
  const database = db();
  const { renderDraft } = await import("../lib/draftRender.ts");
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    // API 원문의 model "K-3" 이 있으므로 모델은 원문이 이기고, 브랜드·KC·크기는 이미지 판독이 채운다.
    extractSpec: async (urls) => {
      assert.ok(urls.length >= 3, "원본 이미지 전부를 넘겨야 사양표가 있는 장을 고를 수 있다");
      return { ok: true, spec: { modelNo: "IMG-999", brand: "모벵스턴", kcCert: "MSIP-REI-XX-1", size: "20x10cm" } };
    },
  }));
  const draft = r.steps[0].draft!;
  const spec = draft.sections!.find((s) => s.kind === "spec")!;
  assert.equal(spec.data?.["모델"], "K-3", "API 원문 모델이 이미지 판독에 덮였다");
  assert.equal(spec.data?.["브랜드"], "모벵스턴");
  assert.equal(spec.data?.["KC"], "MSIP-REI-XX-1");
  assert.match(spec.data?.["출처"] ?? "", /이미지 판독: 브랜드·KC·크기/);
  const rendered = renderDraft(draft);
  assert.equal(rendered.spec.modelNo, "K-3");
  assert.equal(rendered.spec.brand, "모벵스턴");
  assert.equal(rendered.spec.kcCert, "MSIP-REI-XX-1");
  assert.equal(rendered.spec.size, "20x10cm");
  assert.equal(rendered.spec.extra?.["출처"], undefined, "출처 표기가 사양표에 새면 안 된다");
  assert.match(r.steps[0].note, /판독 modelNo\/brand\/kcCert\/size/);
  database.close();
});

test("사양 판독이 실패해도 초안은 살고 사유가 남는다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    extractSpec: async () => ({ ok: false, reason: "Ollama 연결 실패" }),
  }));
  assert.equal(r.drafted, 1);
  assert.ok(r.failures.some((f) => /사양 판독: Ollama 연결 실패/.test(f)));
  assert.match(r.steps[0].note, /판독 실패/);
  database.close();
});

test("🔴 개당 이익이 하한(1,000원) 아래면 비율이 맞아도 초안을 만들지 않는다 — 실측: 120원짜리가 '마진 10%'로 초안까지 갔다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    // 매입 100원 · 같은 상품이 160원에 확인됨 → 마진율 ~22% 인데 개당 이익은 30원대다
    searchSupply: async () => ({ ok: true, data: { totalCount: 1, items: [{ ...SUPPLY, price: 100 } as never] } }),
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, priceSupply: 100, priceDome: 100 } } : base;
    },
    searchMarket: async () => ({
      ok: true,
      data: {
        source: "brightdata_naver",
        items: [
          { title: "스텐 수저통 3구 물빠짐", price: 160, link: null, reviewCount: 300, rating: 4.7 },
          { title: "스텐 수저통 물빠짐 2구", price: 150, link: null, reviewCount: 120 },
          { title: "스텐 수저통 3구 걸이형", price: 200, link: null, reviewCount: 90 },
        ],
      },
    }),
    extractSpec: async () => { throw new Error("하한에 걸린 상품은 판독까지 가면 안 된다"); },
  }));
  assert.equal(r.drafted, 0);
  // 막힌 뒤 다음 후보(도매꾹 쪽 같은 매물)를 한 번 더 열어 본다 — 그것도 막힌다
  assert.ok(r.opened >= 1);
  assert.match(r.steps[0].note, /개당 이익 -?[\d,]+원 < 하한 1,000원/);
  assert.ok(r.failures.some((f) => /하한 1,000원/.test(f)));
  database.close();
});

test("🔴 막힌 후보를 지나 다음 후보를 연다 — take 건의 초안이 될 때까지, 상한 take×3 (실측: 12건 중 10건이 하한에 막힘)", async () => {
  const database = db();
  // 🔴 목록가를 셋 다 같게 둔다 — 순위가 같으면 안정 정렬이 입력 순서를 지켜 1→2→3 으로 연다.
  //    상세가만 다르게 줘서 1·2 는 이익 하한에 막히고 3 만 초안이 되게 한다(목록가 100 은 순위 묶기용일 뿐이다).
  const items = [
    { no: "1", title: "스텐 수저통 3구 물빠짐 A", price: 100, thumb: "https://cdn1.domeggook.com/t1.jpg" },
    { no: "2", title: "스텐 수저통 3구 물빠짐 B", price: 100, thumb: "https://cdn1.domeggook.com/t2.jpg" },
    { no: "3", title: "스텐 수저통 3구 물빠짐 C", price: 100, thumb: "https://cdn1.domeggook.com/t3.jpg" },
  ];
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    // 도매매(supply)만 세 후보 — 도매꾹(dome) 은 비워 순서를 고정한다
    searchSupply: async (_kw, market) => ({ ok: true, data: { totalCount: market === "supply" ? 3 : 0, items: market === "supply" ? (items as never[]) : [] } }),
    supplyDetail: async (no) => {
      const base = await deps().supplyDetail("1", "supply");
      if (!base.ok) return base;
      // 1·2 는 매입가가 시장가(12,000)에 붙어 역마진 → 하한에 막힘, 3 은 5,000 → 초안
      const price = no === "3" ? 5_000 : 11_900;
      return { ok: true, data: { ...base.data, no, title: items.find((i) => i.no === no)!.title, priceSupply: price, priceDome: price } };
    },
  }));
  assert.equal(r.drafted, 1, JSON.stringify(r.steps.map((s) => s.note)));
  assert.equal(r.opened, 3, "막힌 두 건을 지나 세 번째를 열어야 한다");
  // 1·2 는 판정(lib/margin.ts judgeSale)에서 비추천으로 막힌다 — 동일상품 최저가 12,000원 < 위탁 10% 최소마진가.
  //    판정이 최소마진율 게이트보다 먼저다(2026-09-24). 비추천은 실패가 아니라 held 로 센다.
  assert.equal(r.steps.filter((s) => /비추천: 동일상품 최저가 12,000원 < 최소마진가 [\d,]+원\(최소마진 10%\)/.test(s.note)).length, 2, JSON.stringify(r.steps.map((s) => s.note)));
  assert.equal(r.held.length, 2);
  assert.ok(!r.failures.some((f) => /비추천/.test(f)), "비추천을 실패로 세지 않는다");
  assert.equal(r.steps[2].draft?.supplyCost, 5_000);
  database.close();
});

test("후보가 전부 막히면 take×3 에서 멈춘다 — 무한히 열지 않는다", async () => {
  const database = db();
  const items = Array.from({ length: 8 }, (_, i) => ({ no: String(i + 1), title: `스텐 수저통 물빠짐 ${i + 1}`, price: 100, thumb: "https://cdn1.domeggook.com/t.jpg" }));
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    searchSupply: async (_kw, market) => ({ ok: true, data: { totalCount: market === "supply" ? 8 : 0, items: market === "supply" ? (items as never[]) : [] } }),
    supplyDetail: async (no) => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, no, priceSupply: 11_900, priceDome: 11_900 } } : base;
    },
  }));
  assert.equal(r.drafted, 0);
  assert.equal(r.opened, 3);
  database.close();
});

test("🔴 사진 없이 나간 초안을 다시 읽는다 — rebuildDraft 는 러너와 같은 꼬리(사진→판독→조각→검수)를 돈다", async () => {
  const database = db();
  // 1) 이미지 추출이 0장이던 시점의 초안(실측 2026-09-05 요가매트)
  const first = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({ detailImages: async () => [] }));
  const id = first.steps[0].draft!.id;
  assert.ok(first.steps[0].missing.some((m) => /상품 사진/.test(m)), JSON.stringify(first.steps[0]));
  assert.equal(first.steps[0].ok, false);

  // 2) 추출이 고쳐진 뒤 다시 읽는다 — 가격은 그대로, 사진·판독·조각·검수만 새로
  const r = await rebuildDraft(database, id, deps({
    extractSpec: async () => ({ ok: true, spec: { material: "스텐", size: "20x10cm" } }),
  }));
  assert.equal(r.ok, true, `${r.note} / ${r.failures.join(" | ")}`);
  assert.deepEqual(r.missing, []);
  assert.equal(r.status, "ai_reviewed");
  assert.match(r.note, /사진 2장\(원본 3장\) · 판독 material\/size/);
  const { readDraft } = await import("../lib/productDraft.ts");
  const d = readDraft(database, id)!;
  assert.equal(d.price.mid, first.steps[0].draft!.price.mid, "가격은 다시 만들지 않는다");
  assert.ok(d.sections!.some((s) => s.kind === "image" && s.heading === "상품 사진"));
  assert.match(d.sections!.find((s) => s.kind === "spec")!.body, /재질 · 스텐/);
  database.close();
});

test("사람이 손댄 초안(approved·dropped)은 다시 만들지 않는다", async () => {
  const database = db();
  const first = await runSourcing(database, { keyword: "수저통", take: 1 }, deps());
  const id = first.steps[0].draft!.id;
  const { recordReview } = await import("../lib/productDraft.ts");
  recordReview(database, id, "approved", "✅ 화면 승인");
  const r = await rebuildDraft(database, id, deps());
  assert.equal(r.ok, false);
  assert.match(r.note, /approved 상태의 초안은 다시 만들지 않습니다/);
  assert.equal(r.status, "approved");
  const none = await rebuildDraft(database, "supply:없음@2026-09-05", deps());
  assert.equal(none.ok, false);
  assert.match(none.note, /찾을 수 없습니다/);
  database.close();
});

test("🔴 같은 제목의 상품이 번호만 다르게 두 번 오면 초안은 하나만 만든다", async () => {
  const database = db();
  const items = [
    { no: "1", title: "캠핑한상 휴대용 접이식 테이블", price: 5_000, thumb: "https://cdn1.domeggook.com/t1.jpg" },
    { no: "2", title: "캠핑한상  휴대용 접이식 테이블 ", price: 5_000, thumb: "https://cdn1.domeggook.com/t2.jpg" },
  ];
  // 이 테스트의 목적은 중복 제목 방지다. 절대이익 게이트는 별도 테스트가 검증하므로 여기서는 끈다.
  const r = await runSourcing(database, { keyword: "수저통", take: 2, minProfitKrw: 0 }, deps({
    searchSupply: async (_kw, market) => ({ ok: true, data: { totalCount: market === "supply" ? 2 : 0, items: market === "supply" ? (items as never[]) : [] } }),
    // 상품 제목(첫 인자)으로 찾은 같은 상품 — 동일상품 12,000원이라 판정이 추천이다(판단 보류면 자동 초안을 만들지 않는다)
    searchMarket: async (title) => ({
      ok: true,
      data: {
        source: "brightdata_naver",
        items: [{ title, price: 12_000, link: null, reviewCount: 300, rating: 4.7 }],
      },
    }),
    supplyDetail: async (no) => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, no, title: items.find((i) => i.no === no)!.title } } : base;
    },
  }));
  assert.equal(r.drafted, 1, JSON.stringify(r.steps.map((s) => s.note)));
  assert.ok(r.steps.some((s) => /같은 제목의 초안이 이미 있습니다/.test(s.note)));
  database.close();
});

test("🔴 중위 쿼터는 '상위 › 중위' 단위 — 다른 상위 아래 같은 이름의 중위는 쿼터를 나눠 쓰지 않는다", () => {
  // 쿠팡 판정 중위는 전체 트리에서 온다 — "수납/정리"가 생활용품과 주방용품 양쪽에 있다.
  const database = withKeywordTables(db());
  database.exec(`
    INSERT INTO seed_universe VALUES ('주방정리', '주방용품', '수납/정리', 1, '주방용품 > 수납/정리 > 양념통');
    INSERT INTO seed_universe VALUES ('생활정리', '생활용품', '수납/정리', 1, '생활용품 > 수납/정리 > 공간박스');
  `);
  for (const keyword of ["양념통정리대", "냄비정리대", "컵정리대"]) addKeyword(database, keyword, { seed: "주방정리" });
  for (const keyword of ["공간박스", "리빙박스", "옷정리함"]) addKeyword(database, keyword, { seed: "생활정리" });
  const picked = recommendKeywords(score(database), { limit: 20, lane: "screen" });
  assert.equal(picked.rows.length, 6, JSON.stringify(picked.rows.map((row) => `${row.top}›${row.mid}:${row.keyword}`)));
  database.close();
});

test("🔴 채점 표가 범위 제외 열 없는 옛 형식이면 죽지도, 범위 밖을 섞지도 않고 사유를 낸다", () => {
  const database = withKeywordTables(db());
  addKeyword(database, "수저통");
  score(database);
  database.exec("ALTER TABLE keyword_score DROP COLUMN scope_reason; ALTER TABLE keyword_score DROP COLUMN scope_blocked;");
  const result = recommendKeywords(database, { limit: 10, lane: "screen" });
  assert.deepEqual(result.rows, []);
  assert.match(result.reason ?? "", /옛 형식.*scope_blocked.*ensureSourcingDb/);
  assert.match(pickKeywords(database, { limit: 10 }).reason ?? "", /옛 형식/);
  database.close();
});

test("🔴 SKU 하나 → 초안 하나(draftOne) — 러너와 같은 꼬리, 살아 있는 초안이 있으면 그것을 돌려준다", async () => {
  const database = db();
  const r = await draftOne(database, { keyword: "수저통", origin: "supply", no: "1" }, deps());
  assert.equal(r.ok, true, r.note);
  assert.equal(r.existing, false);
  assert.ok(r.draftId);
  const { readDraft } = await import("../lib/productDraft.ts");
  const d = readDraft(database, r.draftId!)!;
  assert.equal(d.supplyNo, "1");
  assert.ok(d.sections!.some((s) => s.kind === "image"), "사진까지 실렸다(같은 꼬리)");
  const again = await draftOne(database, { keyword: "수저통", origin: "supply", no: "1" }, deps());
  assert.equal(again.existing, true);
  assert.equal(again.draftId, r.draftId);
  database.close();
});

test("🔴 draftOne — 법무 차단(BLOCK)은 초안을 만들지 않는다. GATE(인허가 확인)는 막지 않는다. 규칙표를 못 읽으면 막는다", async () => {
  const hit = (level: "BLOCK" | "GATE") => ({ id: "x", level, label: level === "BLOCK" ? "판매 금지 품목" : "인허가 확인", detail: "", action: level === "BLOCK" ? "등록 불가" : "허가 확인", matchedOn: '"수저통"' });
  const seen: { name?: string | null; categoryPath?: string[] | null; origin?: string | null; keyword?: string | null }[] = [];
  const blocked = await draftOne(db(), { keyword: "수저통", origin: "supply", no: "1" }, deps(), (input) => {
    seen.push(input);
    return { hits: [hit("BLOCK")], worst: "BLOCK", reason: null };
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.draftId, null);
  assert.equal(blocked.note, '초안 안 만듦 — 법무 차단: 판매 금지 품목("수저통") — 등록 불가');
  // SKU 상세 화면(legalJudgement)과 같은 입력 — 상품명·분류 경로·원산지·키워드
  assert.deepEqual(seen[0], { name: "스텐 수저통 3구 물빠짐", categoryPath: ["생활용품", "주방용품"], origin: "중국", keyword: "수저통" });

  // 바로 아래 단계(GATE)는 사람이 확인할 일이지 초안 차단이 아니다
  const gated = await draftOne(db(), { keyword: "수저통", origin: "supply", no: "1" }, deps(), () => ({ hits: [hit("GATE")], worst: "GATE", reason: null }));
  assert.equal(gated.ok, true, gated.note);
  assert.ok(gated.draftId);

  const unread = await draftOne(db(), { keyword: "수저통", origin: "supply", no: "1" }, deps(), () => ({ hits: [], worst: null, reason: "합법성 기본 규칙표를 읽지 못했습니다" }));
  assert.equal(unread.ok, false);
  assert.match(unread.note, /법무 판정 불가: 합법성 기본 규칙표를 읽지 못했습니다/);
});

test("draftOne — 공급사 최소 재판매가 위반은 초안을 만들지 않는다(마진 하한으로는 막지 않는다)", async () => {
  const database = db();
  const r = await draftOne(database, { keyword: "수저통", origin: "supply", no: "1" }, deps({
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, resaleMinimum: 50_000 } } : base;
    },
  }));
  assert.equal(r.ok, false, r.note);
  assert.match(r.note, /최소 재판매가/);
  const low = await draftOne(database, { keyword: "수저통", origin: "dome", no: "1" }, deps({
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "dome");
      return base.ok ? { ok: true, data: { ...base.data, priceDome: 11_500, priceSupply: 11_500 } } : base;
    },
  }));
  assert.equal(low.ok, true, `얇은 마진도 사람이 고른 것이면 초안 — ${low.note}`);
  database.close();
});

const PASS = () => ({ hits: [], worst: null, reason: null });
const BLOCK_HIT = { id: "x", level: "BLOCK" as const, label: "판매 금지 품목", detail: "", action: "등록 불가", matchedOn: '"수저통"' };
const BLOCKER = () => ({ hits: [BLOCK_HIT], worst: "BLOCK" as const, reason: null });
const UNREAD = () => ({ hits: [], worst: null, reason: "합법성 기본 규칙표를 읽지 못했습니다" });

test("🔴 draftOne — 법무 판정이 '살아 있는 초안 돌려주기'보다 먼저다. 차단·규칙표 못 읽음이면 기존 초안이 있어도 열어 주지 않는다", async () => {
  const database = db();
  const input = { keyword: "수저통", origin: "supply" as const, no: "1" };
  const first = await draftOne(database, input, deps(), PASS);
  assert.equal(first.ok, true, first.note);
  // 초안을 만든 뒤 규칙표가 바뀌어 BLOCK 이 됐다 — 살아 있는 초안을 그대로 열어 주면 승인·등록으로 이어진다
  const blocked = await draftOne(database, input, deps(), BLOCKER);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.existing, false);
  assert.equal(blocked.draftId, null);
  assert.equal(blocked.note, '초안 안 만듦 — 법무 차단: 판매 금지 품목("수저통") — 등록 불가');
  const unread = await draftOne(database, input, deps(), UNREAD);
  assert.equal(unread.ok, false);
  assert.equal(unread.draftId, null);
  assert.match(unread.note, /법무 판정 불가: 합법성 기본 규칙표를 읽지 못했습니다/);
  const again = await draftOne(database, input, deps(), PASS);
  assert.equal(again.existing, true, "법무를 통과하면 살아 있는 초안을 연다");
  assert.equal(again.draftId, first.draftId);
  database.close();
});

test("🔴 runSourcing — 상품명·분류·원산지 법무 차단은 저장 전에 막고 held 에 사유, 규칙표를 못 읽으면 failures 에 싣고 멈춘다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps(), BLOCKER);
  assert.equal(r.drafted, 0);
  assert.ok(r.opened >= 1);
  assert.equal(r.held.length, r.opened, JSON.stringify(r.held));
  assert.ok(r.held.every((h) => /초안 안 만듦 — 법무 차단: 판매 금지 품목\("수저통"\) — 등록 불가/.test(h)));
  assert.ok(!r.failures.some((f) => /법무/.test(f)), "차단은 판정이지 실패가 아니다");
  assert.equal((database.prepare("SELECT COUNT(*) AS n FROM product_draft").get() as { n: number }).n, 0, "저장하지 않았다");

  const unread = await runSourcing(db(), { keyword: "수저통", take: 1 }, deps(), UNREAD);
  assert.equal(unread.drafted, 0);
  assert.equal(unread.opened, 1, "규칙표를 못 읽으면 남은 후보를 열지 않는다");
  assert.equal(unread.failures.filter((f) => /법무 판정 불가: 합법성 기본 규칙표를 읽지 못했습니다 · 남은 후보를 멈춤/.test(f)).length, 1, JSON.stringify(unread.failures));
  database.close();
});

test("🔴 상표 — 브랜드 + 모조품 표기 상품명은 초안을 만들지 않는다(held) · 브랜드만이면 초안은 만들고 '상표 의심'을 알린다", async () => {
  const titled = (title: string) => deps({
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, title } } : base;
    },
  });
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, titled("구찌 미러급 스텐 수저통"), PASS);
  assert.equal(r.drafted, 0);
  assert.ok(r.held.length >= 1 && r.held.every((h) => /초안 안 만듦 — 상표 차단: 구찌\(Gucci\)/.test(h)), JSON.stringify(r.held));
  assert.equal((database.prepare("SELECT COUNT(*) AS n FROM product_draft").get() as { n: number }).n, 0, "저장하지 않았다");
  const one = await draftOne(db(), { keyword: "수저통", origin: "supply", no: "1" }, titled("구찌 미러급 스텐 수저통"), PASS);
  assert.equal(one.ok, false);
  assert.match(one.note, /상표 차단/);
  const flagged = await draftOne(db(), { keyword: "수저통", origin: "supply", no: "1" }, titled("스누피 스텐 수저통"), PASS);
  assert.equal(flagged.ok, true, flagged.note);
  assert.match(flagged.note, /상표 의심 스누피\(Snoopy\) — 등록 전 확인/);
  database.close();
});

/** 동일상품이 없고 같은 종류 상품군(밴드)만 있는 상품 — 시세 평균 9,833원 · 중앙 9,900원(tests/productResolve.test.ts 재판매가 시험과 같은 표본) */
const bandDeps = (resaleMinimum: number) =>
  deps({
    searchMarket: async () => ({
      ok: true,
      data: {
        source: "danawa_live",
        items: [
          { title: "웰굿즈 싱크대 칼 꽂이 칼 블럭 부착식", price: 8_400, link: null },
          { title: "키밍 싱크대 칼 꽂이 칼 블럭 걸이형", price: 9_900, link: null },
          { title: "우일 씽크대 위생 칼집 칼 꽂이", price: 11_200, link: null },
        ],
      },
    }),
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok
        ? { ok: true, data: { ...base.data, title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", priceSupply: 3_000, priceDome: 3_000, shippingFee: 0, shippingBearer: "C", resaleMinimum } }
        : base;
    },
  });

test("🔴 재판매가 차단은 같은 종류 시세 기준에도 선다 — 재현: 위탁 원가 3,000 · 재판매가 12,000 · 시세 평균 9,833 → 초안 안 만듦(draftOne·runSourcing)", async () => {
  const input = { keyword: "칼꽂이", origin: "supply" as const, no: "1" };
  const low = await draftOne(db(), input, bandDeps(12_000), PASS);
  assert.equal(low.ok, false, low.note);
  // 시세 기준 = 같은 종류 평균(대표님 2026-10-18) — 8,400·9,900·11,200 평균 9,833원
  assert.equal(low.note, "초안 안 만듦 — 공급사 최소 재판매가 12,000원 > 같은 종류 시세 평균 9,833원");

  // 재판매가가 없으면 최소마진가(100원 올림)로 초안이 되고, 초안이 그 사실(재판매가 없음)을 기록한다
  const database = db();
  const free = await draftOne(database, input, bandDeps(0), PASS);
  assert.equal(free.ok, true, free.note);
  const { readDraft } = await import("../lib/productDraft.ts");
  const d = readDraft(database, free.draftId!)!;
  assert.equal(d.priceBasis, "band");
  assert.ok(d.price.mid < 9_833, `판매가 = 최소마진가(100원 올림) — 시세 평균 9,833원·중앙값 9,900원이 아니다(대표님 2026-10-18) · ${d.price.mid}`);
  assert.equal(d.evidence.resaleMinimum, null);
  // 추천가 근거(lib/pricing.ts)가 초안 JSON 에 그대로 남고, 초안 가격·마진율과 같은 값이다(CP-35 — 등록 화면이 읽는 자리)
  const pricing = (d.evidence as { pricing?: { rule?: string; salePrice: number | null; expected: { marginRate: number } | null } }).pricing;
  assert.equal(pricing?.rule, "2026-10-18", "등록 관문이 받는 가격 규칙 판");
  assert.equal(pricing?.salePrice, d.price.mid);
  const minViable = (d.evidence as { pricing?: { minViablePrice: number | null } }).pricing?.minViablePrice;
  assert.equal(d.price.mid, Math.ceil(minViable! / 100) * 100, "최소 수익가를 100원 올린 값");
  assert.equal(d.marginRate, pricing?.expected?.marginRate);
  database.close();

  const run = await runSourcing(db(), { keyword: "칼꽂이", take: 1 }, bandDeps(12_000), PASS);
  assert.equal(run.drafted, 0);
  assert.ok(run.held.length >= 1 && run.held.every((h) => /초안 안 만듦 — 공급사 최소 재판매가 12,000원 > 같은 종류 시세 평균 9,833원/.test(h)), JSON.stringify(run.held));
  assert.ok(!run.failures.some((f) => /재판매가/.test(f)), "판정이지 실패가 아니다");
});

/**
 * 리뷰 0 동일상품 짝(등록가 10,200원) + 같은 종류 6건(1,580~4,180원 · 중앙 2,250) — 도매매 24218943 모양.
 * sold = 같은 종류 표본에 판매 흔적(리뷰)이 있나 · samePrice = 짝 가격. 위탁 원가 1,000원 · 배송 착불.
 */
const unsoldPairDeps = (sold: boolean, samePrice = 10_200) => {
  const title = "브랜드X 스텐 칼꽂이";
  return deps({
    searchSupply: async (_kw, market) => ({ ok: true, data: { totalCount: market === "supply" ? 1 : 0, items: market === "supply" ? [{ no: "24218943", title, price: 1_000, thumb: "https://cdn1.domeggook.com/t.jpg" } as never] : [] } }),
    searchMarket: async () => ({
      ok: true,
      data: {
        source: "brightdata_naver",
        items: [
          { title, price: samePrice, link: null, reviewCount: 0 },
          ...[1_580, 1_900, 2_100, 2_400, 3_300, 4_180].map((price, i) => ({ title: `스텐 칼꽂이 꽂이형 ${i + 1}호`, price, link: null, reviewCount: sold ? 10 + i : 0 })),
        ],
      },
    }),
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, no: "24218943", title, priceSupply: 1_000, priceDome: 1_000, shippingFee: 0, shippingBearer: "C" } } : base;
    },
  });
};

test("🔴 이익 하한은 실제로 걸 판매가(동일상품 최저 합계 바로 아래)로 잰다 — 리뷰 0 짝 2,300원 → 판매 2,200원 → 개당 이익 1,000원 미만(대표님 2026-10-18)", async () => {
  const database = db();
  // 같은 종류 시세(합계 중앙 4,380원)가 높아도 같은 물건이 2,300원에 걸려 있으면 그 아래로 판다 — 이익 하한은 그 값으로 잰다
  const r = await runSourcing(database, { keyword: "칼꽂이", take: 1 }, unsoldPairDeps(true, 2_300), PASS);
  // 판매수수료 = 도매꾹 분류(생활용품 > 주방용품)로 맺은 쿠팡 생활용품 — 세부 행이 없어 그 대분류 최고 10.8%(CP-35)
  const atSale = calcMargin({ sellPrice: 2_200, costPrice: 1_000, shippingFee: 0, shippingBearer: "C", categoryFeeRate: 0.108 }).margin;
  assert.ok(atSale > 0 && atSale < 1_000, `재현 전제 — 판매가 2,200원 마진 ${atSale}`);
  assert.ok(calcMargin({ sellPrice: 4_380, costPrice: 1_000, shippingFee: 0, shippingBearer: "C", categoryFeeRate: 0.108 }).margin > 1_000, "같은 종류 시세로 쟀다면 하한을 넘는다 — 그 값으로 통과시키지 않는다");
  assert.equal(r.drafted, 0, JSON.stringify(r.steps.map((s) => s.note)));
  assert.match(r.steps[0]!.note, new RegExp(`개당 이익 ${atSale.toLocaleString("ko-KR")}원 < 하한 1,000원 \\(판매 2,200원`));
  assert.ok(r.failures.some((f) => /하한 1,000원/.test(f)));
  assert.equal((database.prepare("SELECT COUNT(*) AS n FROM product_draft").get() as { n: number }).n, 0);
  database.close();
});

test("🔴 리뷰 0 짝 + 판매 흔적 없는 같은 종류 — 판단 보류가 아니라 동일상품 기준 초안(합계 바로 아래 100원 단위)이다(대표님 2026-10-18 — 판매 흔적 규칙 폐기)", async () => {
  // 옛 규칙: 짝 없는 판매가 미상과 같은 경로(자동 held · 사람 [등록 준비]는 최소마진가 임시 초안). 폐기 — 같은 물건이 10,200원에 걸려 있다.
  const database = db();
  const run = await runSourcing(database, { keyword: "칼꽂이", take: 1 }, unsoldPairDeps(false), PASS);
  assert.equal(run.drafted, 1, JSON.stringify({ held: run.held, failures: run.failures, steps: run.steps.map((s) => s.note) }));
  assert.equal(run.held.length, 0);
  assert.ok(!run.failures.some((f) => /판단 보류/.test(f)));
  const d = run.steps[0]!.draft!;
  assert.equal(d.priceBasis, "confirmed", "동일상품 기준");
  assert.equal(d.price.mid, 10_100, "동일상품 합계 10,200원 바로 아래 100원 단위");
  assert.equal(d.evidence.matched?.priceEvidence, "listed", "리뷰 0 은 근거로 남는다");
  assert.equal(d.evidence.pricing?.rule, "2026-10-18");
  assert.equal(d.evidence.pricing?.salePrice, 10_100);
  const { judgeDraftSale } = await import("../lib/productDraft.ts");
  const again = judgeDraftSale(d, { cost: d.supplyCost, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.equal(again.basis, "same");
  assert.equal(again.judgement, "추천");
  database.close();
});

test("🔴 초안 근거에 그 키워드의 추천 사유 카드를 복사한다(5단계 적중률 추적) — 기록이 손상됐으면 초안은 살리고 실패로 올린다", async () => {
  const database = withKeywordTables(db());
  score(database); // 채점 표(reasons 열 포함)를 만든다 — 키워드 0건
  const reasons = [
    { signal: "salesVelocity", tone: "good", text: "상위 상품 5개 리뷰 주 +30건(중앙)", asOf: "2026-09-01" },
    { signal: "myResults", tone: "unknown", text: "판매 기록 없음 — 주문 장부(ops_order_line)가 비어 있습니다", asOf: null },
  ];
  database.prepare("INSERT INTO keyword_score(snapshot_date, keyword, reasons) VALUES('2026-09-01', '수저통', ?)").run(JSON.stringify(reasons));
  const ok = await runSourcing(database, { keyword: "수저통", take: 1 }, deps());
  assert.deepEqual(ok.steps[0].draft?.evidence.keywordReasons, reasons);

  database.prepare("UPDATE keyword_score SET reasons = '{깨짐' WHERE keyword = '수저통'").run();
  database.exec("DELETE FROM product_draft");
  const broken = await runSourcing(database, { keyword: "수저통", take: 1 }, deps());
  assert.ok(broken.steps[0].draft, "초안은 산다");
  assert.equal(broken.steps[0].draft?.evidence.keywordReasons, undefined, "빈 배열로 메우지 않는다 — '그때 사유가 없었다'로 읽힌다");
  assert.ok(broken.failures.some((f) => /추천 사유를 싣지 못함/.test(f)), JSON.stringify(broken.failures));
  database.close();
});
