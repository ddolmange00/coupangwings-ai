import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { closeInterruptedRuns, ensureSourcingSchema, isInterruptedRun, RUN_INTERRUPTED_MARK } from "../lib/sourcingSchema.ts";
import {
  collectMarketForKeyword,
  collectMarketStage,
  collectMatchForKeyword,
  collectMatchStage,
  collectSupplyForKeyword,
  collectSupplyStage,
  computeCompetitionScore,
  orderMarketTargets,
  persistCompetitionSignals,
  persistProductMatchRow,
  persistSignals,
  refreshWatchlist,
  supplyTargets,
  runSourcingPipeline,
  todaySnapshotDate,
  type ProductMatchRow,
  type SourcingPipelineDeps,
} from "../lib/sourcingPipeline.ts";

const DATE = "2026-08-09";

function database(filename = ":memory:"): DatabaseSync {
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE keyword_daily (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      pc_qc INTEGER NOT NULL DEFAULT 0,
      mobile_qc INTEGER NOT NULL DEFAULT 0,
      total_qc INTEGER NOT NULL DEFAULT 0,
      comp_idx TEXT NOT NULL DEFAULT '',
      pl_avg_depth REAL NOT NULL DEFAULT 0,
      mobile_clk REAL NOT NULL DEFAULT 0,
      pc_clk REAL NOT NULL DEFAULT 0,
      mobile_ctr REAL NOT NULL DEFAULT 0,
      pc_ctr REAL NOT NULL DEFAULT 0,
      seed TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (snapshot_date, keyword)
    );
    CREATE TABLE collect_run (
      run_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tier TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      seeds_total INTEGER NOT NULL DEFAULT 0,
      seeds_ok INTEGER NOT NULL DEFAULT 0,
      seeds_failed INTEGER NOT NULL DEFAULT 0,
      rows_written INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      error_text TEXT
    );
    CREATE TABLE collect_error (
      run_id INTEGER NOT NULL,
      target TEXT NOT NULL,
      reason TEXT NOT NULL,
      at TEXT NOT NULL
    );
  `);
  ensureSourcingSchema(db);
  return db;
}

function seedKeyword(
  db: DatabaseSync,
  keyword: string,
  options: { qc?: number; depth?: number; clicks?: number; date?: string } = {},
) {
  const qc = options.qc ?? 10_000;
  const clicks = options.clicks ?? 1;
  db.prepare(
    `INSERT INTO keyword_daily(
       snapshot_date,keyword,pc_qc,mobile_qc,total_qc,comp_idx,pl_avg_depth,
       mobile_clk,pc_clk,mobile_ctr,pc_ctr,seed
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    options.date ?? DATE,
    keyword,
    0,
    qc,
    qc,
    "높음",
    options.depth ?? 6,
    clicks,
    0,
    0,
    0,
    "생활용품",
  );
}

function fakeDeps(): SourcingPipelineDeps {
  const supplyCounts: Record<string, number> = { good: 250, bad: 12, none: 0, noprice: 250 };
  return {
    now: () => new Date("2026-08-09T01:00:00.000Z"),
    delay: async () => undefined,
    searchSupply: async (keyword) => {
      if (keyword === "error") return { ok: false, status: null, reason: "timeout" };
      const totalCount = supplyCounts[keyword] ?? 300;
      if (keyword === "noprice") return { ok: true, data: { totalCount, items: [] } };
      return {
        ok: true,
        data: {
          totalCount,
          items: [
            {
              no: `${keyword}-1`,
              title: `${keyword} 프리미엄 스텐 수저통`,
              thumb: "",
              seller: "seller",
              price: 10_000,
              unitQty: 1,
              shippingFee: 3_000,
              shippingBearer: "P",
              fromOversea: false,
              url: "https://example.com/supply",
            },
            {
              no: `${keyword}-2`,
              title: `${keyword} 기본형 스텐 수저통`,
              thumb: "",
              seller: "seller",
              price: 12_000,
              unitQty: 1,
              shippingFee: 0,
              shippingBearer: "C",
              fromOversea: false,
              url: "https://example.com/supply2",
            },
          ],
        },
      };
    },
    shopItems: async (query) => ({
      ok: true,
      data: {
        total: 4,
        platformTotal: 8_432,
        source: "serpapi_naver",
        attempts: [],
        items: [10_000, 15_000, 20_000, 25_000].map((price, index) => ({
          title: `${query} ${index + 1}`,
          link: `https://example.com/${index}`,
          image: "",
          lowestPrice: price,
          mallName: "market",
          productId: String(index),
          reviewCount: index === 0 ? 320 : null,
          rating: index === 0 ? 4.8 : null,
          categoryPath: index === 0 ? "주방용품 / 칼/도마 / 도마" : null,
          categoryCid: index === 0 ? "50000001" : null,
        })),
      },
    }),
  };
}

test("소싱 화면이 소비하는 모든 테이블을 만들고 재실행해도 안전하다", () => {
  const db = database();
  ensureSourcingSchema(db);
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
    name: string;
  }[];
  const names = new Set(rows.map((row) => row.name));
  for (const name of [
    "watchlist",
    "supply_daily",
    "market_price",
    "market_item",
    "market_segment",
    "product_match",
    "signal_daily",
  ]) {
    assert.equal(names.has(name), true, name);
  }
  db.close();
});

test("키워드 유입은 넓게 잡되 상업 신호가 없는 것은 뺀다", () => {
  const db = database();
  seedKeyword(db, "good");
  seedKeyword(db, "explore", { qc: 1_500, depth: 3 });
  seedKeyword(db, "depth-zero", { depth: 0 });
  seedKeyword(db, "no-click", { clicks: 0 });
  seedKeyword(db, "below-floor", { qc: 999 });
  assert.equal(refreshWatchlist(db, DATE), 2);
  const rows = (db.prepare("SELECT keyword,status FROM watchlist ORDER BY keyword").all() as unknown as {
    keyword: string;
    status: string;
  }[]).map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { keyword: "explore", status: "candidate" },
    { keyword: "good", status: "candidate" },
  ]);
  db.close();
});

test("🔴 상품 대조의 원가 — 상세로 확정한 것만 detail, 상세 실패·미주입은 list(원가 미확인)라 마진을 만들지 않는다", async () => {
  const run = async (supplyDetail: SourcingPipelineDeps["supplyDetail"]) => {
    const db = database();
    seedKeyword(db, "good");
    refreshWatchlist(db, DATE);
    const deps = { ...fakeDeps(), supplyDetail };
    await collectSupplyStage(db, DATE, deps);
    await collectMarketStage(db, DATE, deps);
    await collectMatchStage(db, DATE, deps);
    const rows = db
      .prepare("SELECT dome_no, dome_price, cost_source, verdict, margin, margin_rate, verdict_note FROM product_match ORDER BY dome_no")
      .all() as { dome_no: string; dome_price: number; cost_source: string; verdict: string; margin: number | null; margin_rate: number | null; verdict_note: string }[];
    db.close();
    return rows;
  };
  const detailOf = (price: number) => ({
    ok: true as const,
    data: { priceSupply: price, priceDome: price, priceSupplyTiers: [], priceDomeTiers: [], domeMoq: 1, supplyUnit: 1, domeUnit: 1, shippingFee: 3_000, shippingBearer: "P" } as never,
  });

  // 성공 경계 — 상세 공급가(9,000원)가 목록가(10,000원)를 대신하고 마진이 난다
  const confirmed = await run(async (no) => (no === "good-1" ? detailOf(9_000) : { ok: false, status: 500, reason: "상세 500" }));
  const one = confirmed.find((r) => r.dome_no === "good-1")!;
  assert.equal(one.verdict, "matched", JSON.stringify(confirmed));
  assert.equal(one.cost_source, "detail");
  assert.equal(one.dome_price, 9_000, "원가는 상세 공급가");
  assert.ok(one.margin != null && one.margin_rate != null, "원가가 확정된 동일상품은 마진이 있다");
  assert.match(one.verdict_note, /비추천 — 동일상품가 10,000원 < 최소마진가/, "판정은 화면과 같은 judgeSale");
  // 바로 다음 실패 경계 — 상세 조회 실패면 목록가를 원가로 쓰지 않는다(판단 보류 · 마진 없음 · 사유)
  const failed = confirmed.find((r) => r.dome_no === "good-2")!;
  assert.equal(failed.verdict, "matched", "같은 동일상품 짝이어도");
  assert.equal(failed.cost_source, "list");
  assert.equal(failed.dome_price, 12_000, "목록가는 기록만 한다");
  assert.equal(failed.margin, null);
  assert.match(failed.verdict_note, /판단 보류 — 원가 미확인 — 도매꾹 상세 조회 실패: 상세 500/);

  // 상세를 주입하지 않으면 전부 원가 미확인(list) — 마진·판정을 만들지 않는다
  const none = await run(undefined);
  assert.ok(none.length >= 1);
  for (const r of none) {
    assert.equal(r.cost_source, "list");
    assert.equal(r.margin, null);
  }
});

test("🔴 배치 대조 — 판매 흔적 없는 동일상품(리뷰 0)은 판매가 근거가 아니고 판매 흔적 있는 같은 종류 예측으로 판정한다(도매매 24218943 모양)", async () => {
  // 실측(2026-09-26): 동일상품 10,200원 리뷰 0 · 판매 흔적 있는 같은 종류 6건 1,580~4,180원(중앙 2,250)
  const db = database();
  seedKeyword(db, "good");
  refreshWatchlist(db, DATE);
  const soldPrices = [1_580, 1_900, 2_100, 2_400, 3_300, 4_180];
  const deps: SourcingPipelineDeps = {
    ...fakeDeps(),
    shopItems: async (query) => ({
      ok: true,
      data: {
        total: 7,
        platformTotal: null,
        source: "brightdata_naver",
        attempts: [],
        items: [
          // 광고 클릭 주소가 온 동일상품 — 저장 링크는 상품명 검색 주소가 된다
          { title: query, link: "https://ader.naver.com/v1/abc?c=naver.search.pc.npla", image: "", lowestPrice: 10_200, mallName: "등록만몰", productId: "n0", reviewCount: 0, rating: null, shippingFee: 3_000 },
          ...soldPrices.map((price, i) => ({
            title: `스텐 수저통 걸이형 ${i + 1}호`,
            link: `https://smartstore.naver.com/main/products/${i + 10}`,
            image: "",
            lowestPrice: price,
            mallName: `몰${i}`,
            productId: `n${i + 1}`,
            reviewCount: 10 + i,
            rating: 4.5,
            shippingFee: i % 2 ? 0 : 3_000,
          })),
        ],
      },
    }),
    supplyDetail: async () => ({
      ok: true,
      data: { priceSupply: 1_000, priceDome: 1_000, priceSupplyTiers: [], priceDomeTiers: [], domeMoq: 1, supplyUnit: 1, domeUnit: 1, shippingFee: 0, shippingBearer: "C" } as never,
    }),
  };
  await collectSupplyStage(db, DATE, deps);
  await collectMatchStage(db, DATE, deps);
  const row = db.prepare(
    `SELECT verdict, verdict_note, margin, market_price, market_link, market_mall, market_shipping_fee, market_review_count,
            predicted_price, predicted_n, predicted_sold_n, predicted_samples
       FROM product_match WHERE dome_no='good-1'`,
  ).get() as {
    verdict: string; verdict_note: string; margin: number | null; market_price: number; market_link: string; market_mall: string;
    market_shipping_fee: number; market_review_count: number; predicted_price: number; predicted_n: number; predicted_sold_n: number; predicted_samples: string;
  };
  db.close();
  assert.equal(row.verdict, "matched", "같은 상품이라는 대조 결과는 그대로 남는다");
  assert.equal(row.market_price, 10_200);
  assert.equal(row.margin, null, "판매 흔적 없는 동일상품가로 낸 마진은 싣지 않는다");
  assert.ok(row.verdict_note.includes("판매가 예측 · 같은 종류 상품 6건 중앙값"), row.verdict_note);
  assert.ok(row.verdict_note.includes("판매 흔적 없음(리뷰 0건) — 등록가일 뿐이라 판매가 근거가 아닙니다"), row.verdict_note);
  // 무료배송 비교(2026-10-01) — 판정은 배송비 포함 합계 중앙값 4,380원으로(아래 predicted_price 는 상품가 중앙값 원값 그대로 남는다)
  assert.ok(row.verdict_note.includes("추천 — 예측가 4,380원 ≥ 최소마진가"), row.verdict_note);
  assert.ok(row.verdict_note.includes("배송비를 아는 표본"), "배송비 합계는 근거 문구에 함께 적는다");
  assert.equal(row.market_review_count, 0);
  assert.equal(row.market_mall, "등록만몰");
  assert.equal(row.market_shipping_fee, 3_000);
  assert.ok(row.market_link.startsWith("https://search.shopping.naver.com/search/all?query="), row.market_link);
  assert.equal(row.predicted_price, 2_250);
  assert.equal(row.predicted_n, 6);
  assert.equal(row.predicted_sold_n, 6);
  const samples = JSON.parse(row.predicted_samples) as { url: string; linkKind: string; reviewCount: number; mall: string; shippingFee: number | null }[];
  assert.equal(samples.length, 6, "대표 3건만 저장하면 배송비 통계를 재현할 수 없으므로 전체 6건을 보존한다");
  for (const x of samples) {
    assert.equal(x.linkKind, "product");
    assert.ok(x.url.startsWith("https://smartstore.naver.com/"));
    assert.ok(x.reviewCount > 0 && x.mall.startsWith("몰"));
  }
});

test("이전 스냅샷에서만 통과한 미판정 후보는 다음 공급 수집에서 제외한다", async () => {
  const db = database();
  seedKeyword(db, "stale", { date: "2026-08-08" });
  refreshWatchlist(db, "2026-08-08");
  seedKeyword(db, "stale", { date: DATE, qc: 100 });
  seedKeyword(db, "fresh", { date: DATE });
  refreshWatchlist(db, DATE);

  await collectSupplyStage(db, DATE, fakeDeps());
  const rows = db.prepare(
    "SELECT keyword FROM supply_daily WHERE snapshot_date=? ORDER BY keyword",
  ).all(DATE) as unknown as { keyword: string }[];
  assert.deepEqual(rows.map((row) => row.keyword), ["fresh"]);
  assert.equal(
    (db.prepare("SELECT active FROM watchlist WHERE keyword='stale'").get() as { active: number }).active,
    0,
  );
  db.close();
});

test("공급 게이트는 통과·보류·제외·실패를 구분한다", async () => {
  const db = database();
  for (const keyword of ["good", "bad", "none", "error", "noprice"]) seedKeyword(db, keyword);
  refreshWatchlist(db, DATE);
  const result = await collectSupplyStage(db, DATE, fakeDeps());
  const rows = (db.prepare("SELECT keyword,status FROM watchlist ORDER BY keyword").all() as unknown as {
    keyword: string;
    status: string;
  }[]).map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { keyword: "bad", status: "candidate" },
    { keyword: "error", status: "candidate" },
    { keyword: "good", status: "confirmed" },
    { keyword: "none", status: "rejected" },
    { keyword: "noprice", status: "candidate" },
  ]);
  assert.equal(result.failed, 2);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM supply_daily").get() as { n: number }).n,
    4,
  );
  db.close();
});

test("시장가·상품매칭·신호를 같은 데이터 흐름에 영속한다", async () => {
  const db = database();
  seedKeyword(db, "good");
  refreshWatchlist(db, DATE);
  const deps = fakeDeps();
  await collectSupplyStage(db, DATE, deps);
  const market = await collectMarketStage(db, DATE, deps);
  const match = await collectMatchStage(db, DATE, deps);
  const signals = persistSignals(db, DATE);
  assert.equal(market.failed, 0);
  assert.equal(match.failed, 0);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM market_price").get() as { n: number }).n,
    1,
  );
  assert.equal(
    (db.prepare("SELECT source FROM market_price LIMIT 1").get() as { source: string }).source,
    "serpapi_naver",
  );
  // 공급자가 보고한 등록 상품수·리뷰 수가 표본 수와 별개로 영속된다.
  const quote = db.prepare("SELECT product_total FROM market_price WHERE source='serpapi_naver'").get() as {
    product_total: number | null;
  };
  assert.equal(quote.product_total, 8_432);
  const firstReview = db.prepare(
    "SELECT review_count,rating,category_path,category_cid FROM market_item ORDER BY price LIMIT 1",
  ).get() as { review_count: number | null; rating:number|null; category_path:string|null; category_cid:string|null };
  assert.equal(firstReview.review_count, 320);
  assert.equal(firstReview.rating, 4.8);
  assert.equal(firstReview.category_path, "주방용품 / 칼/도마 / 도마");
  assert.equal(firstReview.category_cid, "50000001");
  assert.ok(
    (db.prepare("SELECT COUNT(*) AS n FROM market_segment").get() as { n: number }).n >= 1,
  );
  assert.equal(
    (db.prepare("SELECT verdict FROM product_match ORDER BY id LIMIT 1").get() as {
      verdict: string;
    }).verdict,
    "matched",
  );
  assert.equal(
    (db.prepare("SELECT market_source FROM product_match ORDER BY id LIMIT 1").get() as {
      market_source: string;
    }).market_source,
    "serpapi_naver",
  );
  assert.ok(signals >= 1);
  db.close();
});

test("단건 상품 대조 결과를 저장하고 그대로 되읽는다", () => {
  const db = database();
  const full: ProductMatchRow = {
    matchedDate: DATE,
    keyword: "good",
    domeNo: "good-1",
    domeMarket: "supply",
    domeName: "good 프리미엄 스텐 수저통",
    domePrice: 10_000,
    deliFee: 3_000,
    deliWho: "P",
    marketSource: "serpapi_naver",
    marketName: "good 1",
    marketPrice: 15_000,
    similarity: 0.8,
    verdict: "matched",
    verdictNote: "표제어 일치",
    breakeven: 12_000,
    margin: 2_500,
    marginRate: 0.16,
    // 2026-09-24 가산 — 원가 출처(detail = 도매꾹 상세 확정)·판매가 예측(같은 종류 상품군 중앙값·표본)
    costSource: "detail",
    predictedPrice: 14_000,
    predictedN: 5,
    predictedSamples: JSON.stringify([{ title: "비슷한 수저통", price: 14_000 }]),
    // 2026-09-26 가산 — 시장 짝의 링크·판매처·배송비·리뷰 수, 예측 표본 중 판매 흔적 수
    predictedSoldN: 4,
    marketLink: "https://smartstore.naver.com/main/products/1",
    marketMall: "좋은몰",
    marketShippingFee: 3_000,
    marketReviewCount: 12,
  };
  persistProductMatchRow(db, full);

  const saved = db.prepare("SELECT * FROM product_match WHERE dome_no=?").get("good-1") as unknown as {
    matched_date: string;
    keyword: string;
    dome_market: string;
    dome_name: string;
    dome_price: number;
    deli_fee: number;
    deli_who: string;
    market_source: string;
    market_name: string;
    market_price: number;
    similarity: number;
    verdict: string;
    verdict_note: string;
    breakeven: number;
    margin: number;
    margin_rate: number;
    cost_source: string;
    predicted_price: number;
    predicted_n: number;
    predicted_samples: string;
    predicted_sold_n: number;
    market_link: string;
    market_mall: string;
    market_shipping_fee: number;
    market_review_count: number;
  };
  assert.equal(saved.predicted_sold_n, 4);
  assert.equal(saved.market_link, "https://smartstore.naver.com/main/products/1");
  assert.equal(saved.market_mall, "좋은몰");
  assert.equal(saved.market_shipping_fee, 3_000);
  assert.equal(saved.market_review_count, 12);
  assert.equal(saved.matched_date, DATE);
  assert.equal(saved.keyword, "good");
  assert.equal(saved.dome_market, "supply");
  assert.equal(saved.dome_name, "good 프리미엄 스텐 수저통");
  assert.equal(saved.dome_price, 10_000);
  assert.equal(saved.deli_fee, 3_000);
  assert.equal(saved.deli_who, "P");
  assert.equal(saved.market_source, "serpapi_naver");
  assert.equal(saved.market_name, "good 1");
  assert.equal(saved.market_price, 15_000);
  assert.equal(saved.similarity, 0.8);
  assert.equal(saved.verdict, "matched");
  assert.equal(saved.verdict_note, "표제어 일치");
  assert.equal(saved.breakeven, 12_000);
  assert.equal(saved.margin, 2_500);
  assert.equal(saved.margin_rate, 0.16);
  assert.equal(saved.cost_source, "detail");
  assert.equal(saved.predicted_price, 14_000);
  assert.equal(saved.predicted_n, 5);
  assert.deepEqual(JSON.parse(saved.predicted_samples), [{ title: "비슷한 수저통", price: 14_000 }]);

  // 같은 날 다시 대조하면 행이 늘지 않고 덮어써진다(UNIQUE 계약)
  persistProductMatchRow(db, { ...full, marketPrice: 16_000 });
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM product_match").get() as { n: number }).n,
    1,
  );
  assert.equal(
    (db.prepare("SELECT market_price AS p FROM product_match").get() as { p: number }).p,
    16_000,
  );
  db.close();
});

test("🔴 같은 날 재대조 — 예측은 새 값이 없으면 보존, 목록가 행은 확정 원가 행을 강등하지 않고, 목록가 행엔 마진이 없다", () => {
  const db = database();
  const base: ProductMatchRow = {
    matchedDate: DATE,
    keyword: "good",
    domeNo: "good-1",
    domeMarket: "supply",
    domeName: "good 프리미엄 스텐 수저통",
    domePrice: 10_000,
    deliFee: 3_000,
    deliWho: "P",
    marketSource: "serpapi_naver",
    marketName: "good 1",
    marketPrice: 15_000,
    similarity: 0.8,
    verdict: "matched",
    verdictNote: "오전 배치",
    breakeven: 12_000,
    margin: 2_500,
    marginRate: 0.16,
    costSource: "detail",
    predictedPrice: 14_000,
    predictedN: 5,
    predictedSamples: JSON.stringify([{ title: "비슷한 수저통", price: 14_000 }]),
    predictedSoldN: 5,
    marketLink: null,
    marketMall: null,
    marketShippingFee: null,
    marketReviewCount: 12,
  };
  type Saved = { dome_price: number; cost_source: string; market_price: number | null; verdict_note: string; margin: number | null; margin_rate: number | null; breakeven: number | null; predicted_price: number | null; predicted_n: number | null; predicted_samples: string | null };
  const read = (no = "good-1") => ({ ...(db.prepare("SELECT * FROM product_match WHERE dome_no=?").get(no) as unknown as Saved) });
  assert.deepEqual(persistProductMatchRow(db, base), { keptConfirmedCost: false });

  // ① 단건 대조(예측 없음 · 확정 원가) — 시장·판정은 새 값, 배치가 남긴 예측은 그대로
  assert.deepEqual(
    persistProductMatchRow(db, { ...base, marketPrice: 16_000, verdictNote: "단건", margin: 3_000, predictedPrice: null, predictedN: null, predictedSamples: null }),
    { keptConfirmedCost: false },
  );
  let row = read();
  assert.equal(row.market_price, 16_000);
  assert.equal(row.margin, 3_000);
  assert.equal(row.predicted_price, 14_000, "새 값이 NULL 인 예측은 지우지 않는다");
  assert.equal(row.predicted_n, 5);
  assert.deepEqual(JSON.parse(String(row.predicted_samples)), [{ title: "비슷한 수저통", price: 14_000 }]);

  // ② 오후 대조가 도매꾹 한도로 목록가밖에 못 얻음 — 확정 원가·판정·마진 묶음을 유지한다(예측은 새 값이 있으면 갱신)
  assert.deepEqual(
    persistProductMatchRow(db, { ...base, domePrice: 12_000, costSource: "list", marketPrice: 9_000, verdictNote: "오후 목록가", margin: 999, marginRate: 0.5, breakeven: 1, predictedPrice: 13_000, predictedN: 4, predictedSamples: "[]" }),
    { keptConfirmedCost: true },
  );
  row = read();
  assert.equal(row.cost_source, "detail");
  assert.equal(row.dome_price, 10_000);
  assert.equal(row.market_price, 16_000, "원가와 함께 낸 시장 짝·마진 묶음이 어긋나지 않게 통째로 둔다");
  assert.equal(row.verdict_note, "단건");
  assert.equal(row.margin, 3_000);
  assert.equal(row.predicted_price, 13_000);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM product_match").get() as { n: number }).n, 1);

  // ③ 확정 원가 행은 언제든 목록가 행을 대신한다
  persistProductMatchRow(db, { ...base, domeNo: "good-2", costSource: "list", margin: 999, marginRate: 0.5, breakeven: 1 });
  const listed = read("good-2");
  assert.equal(listed.cost_source, "list");
  assert.equal(listed.margin, null, "목록가 행은 호출자가 마진을 넘겨도 싣지 않는다");
  assert.equal(listed.margin_rate, null);
  assert.equal(listed.breakeven, null);
  persistProductMatchRow(db, { ...base, domeNo: "good-2", domePrice: 9_500 });
  assert.equal(read("good-2").cost_source, "detail");
  assert.equal(read("good-2").dome_price, 9_500);
  assert.equal(read("good-2").margin, 2_500);
  db.close();
});

test("🔴 도매꾹 상세 조회 실패는 실패·오류로 남고, 인증·한도(429) 오류면 남은 상품 대조를 멈춘다", async () => {
  const run = async (failure: { status: number | null; reason: string }) => {
    const db = database();
    seedKeyword(db, "good");
    refreshWatchlist(db, DATE);
    const deps: SourcingPipelineDeps = { ...fakeDeps(), supplyDetail: async () => ({ ok: false, ...failure }) };
    await collectSupplyStage(db, DATE, deps);
    await collectMarketStage(db, DATE, deps);
    const stage = await collectMatchStage(db, DATE, deps);
    const errors = (db.prepare("SELECT target, reason FROM collect_error ORDER BY rowid").all() as { target: string; reason: string }[]).map((e) => ({ ...e }));
    const rows = (db.prepare("SELECT dome_no, cost_source FROM product_match ORDER BY dome_no").all() as { dome_no: string; cost_source: string }[]).map((r) => ({ ...r }));
    db.close();
    return { stage, errors, rows };
  };

  // 일시 오류(500) — 두 후보 모두 목록가로 남기되 실패로 센다(성공처럼 보이지 않게)
  const transient = await run({ status: 500, reason: "상세 500" });
  assert.equal(transient.stage.failed, 1, "키워드 1건 실패");
  assert.equal(transient.stage.rowsWritten, 2);
  assert.deepEqual(transient.errors.map((e) => e.target), ["good/good-1", "good/good-2"]);
  assert.match(transient.errors[0].reason, /도매꾹 상세 조회 실패: 상세 500/);
  assert.ok(transient.rows.every((r) => r.cost_source === "list"));

  // 한도(429) — 첫 후보까지 목록가로 남기고 멈춘다
  const limited = await run({ status: 429, reason: "도매꾹 호출 한도 초과(429)" });
  assert.equal(limited.stage.failed, 1);
  assert.equal(limited.stage.rowsWritten, 1, "429 뒤 후보는 부르지 않는다");
  assert.deepEqual(limited.rows.map((r) => r.dome_no), ["good-1"]);
  assert.ok(limited.stage.notes.some((n) => /인증·호출 한도 오류로 막혀/.test(n)), limited.stage.notes.join(" | "));

  // 인증(401) — 같은 방식으로 멈춘다
  const unauthorized = await run({ status: 401, reason: "인증 실패" });
  assert.equal(unauthorized.stage.rowsWritten, 1);
  assert.equal(unauthorized.stage.failed, 1);
});

test("시장 원본의 판매 조건은 보존하고 일반 가격 통계·리뷰 신호에서 제외한다", async () => {
  const db = database();
  try {
    const base = fakeDeps();
    const res = await collectMarketForKeyword(db, DATE, "수저통", { ...base, shopItems: async () => ({
      ok: true, data: { source: "serpapi_naver", total: 6, platformTotal: null, attempts: [],
        items: ["", "", "", "[렌탈]", "[보증중고]", "[회원전용가]"].map((prefix, i) => ({
          title: `${prefix} 스텐 수저통 물빠짐 ${String.fromCharCode(65 + i)}`, lowestPrice: i < 3 ? (i + 1) * 10_000 : 1_000,
          productId: String(i), link: "", image: "", mallName: "몰", reviewCount: i < 3 ? 10 : 1_000_000,
        })),
      },
    }) });
    assert.ok(res.ok);
    assert.equal(res.sampleN, 3);
    assert.equal(res.median, 20_000);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM market_item").get() as { n: number }).n, 6, "일반가에서 빠져도 원본 표본을 보존한다");
    const { readMarketStats } = await import("../lib/marketStats.ts");
    // 옛 집계가 남아 있어도 같은 출처·날짜의 원본으로 재검증한다.
    db.prepare("UPDATE market_price SET median=1000").run();
    const stat = readMarketStats(db, ["수저통"], DATE).get("수저통")!;
    assert.equal(stat.medianPrice, 20_000);
    assert.equal(stat.reviewMedian, 10);
    assert.equal(stat.reviewSamples, 3);
    assert.match(stat.priceNote ?? "", /3건 제외/);
    assert.match(stat.reviewNote ?? "", /3건 제외/);
    db.prepare("DELETE FROM market_item WHERE name NOT LIKE '[%'").run();
    assert.equal(readMarketStats(db, ["수저통"], DATE).get("수저통")!.medianPrice, null, "일반 가격 3개 미만을 옛 통계로 메우지 않는다");
  } finally { db.close(); }
});

test("키워드 단건 시장가 수집이 배치와 같은 행을 남긴다", async () => {
  const deps = fakeDeps();

  const direct = database();
  const single = await collectMarketForKeyword(direct, DATE, "good", deps);
  assert.equal(single.ok, true);
  assert.equal(single.reason, null);
  assert.equal(single.source, "serpapi_naver");
  assert.equal(single.sampleN, 4);
  assert.equal(single.low, 10_000);
  assert.equal(single.high, 25_000);
  assert.ok(single.segments >= 1);

  const batch = database();
  batch
    .prepare("INSERT INTO watchlist(keyword,added_date,base_qc,active,status) VALUES(?,?,?,?,?)")
    .run("good", DATE, 10_000, 1, "confirmed");
  const stage = await collectMarketStage(batch, DATE, deps);
  assert.equal(stage.failed, 0);
  assert.equal(stage.done, 1);

  // 🔴 단건 경로와 배치 경로가 **같은 함수**를 쓰는지 행 자체로 확인한다 —
  //    SQL 이 갈라지면 화면은 어느 쪽 행을 보는지 모르는 채로 판정하게 된다.
  const dump = (db: DatabaseSync, table: string) =>
    JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY 1,2,3,4`).all());
  for (const table of ["market_price", "market_item", "market_segment"]) {
    assert.ok(JSON.parse(dump(direct, table)).length > 0, `${table} should have rows`);
    assert.equal(dump(direct, table), dump(batch, table), table);
  }

  direct.close();
  batch.close();
});

test("표본이 모자란 키워드는 사유를 돌려주고 아무 행도 남기지 않는다", async () => {
  const db = database();
  const base = fakeDeps();
  const deps: SourcingPipelineDeps = {
    ...base,
    shopItems: async (query) => ({
      ok: true,
      data: {
        total: 1,
        platformTotal: null,
        source: "serpapi_naver",
        attempts: [],
        items: [
          {
            title: `${query} 1`,
            link: "https://example.com/0",
            image: "",
            lowestPrice: 10_000,
            mallName: "market",
            productId: "0",
          },
        ],
      },
    }),
  };
  const result = await collectMarketForKeyword(db, DATE, "thin", deps);
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /표본 부족/);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM market_price").get() as { n: number }).n,
    0,
  );
  db.close();
});

test("스냅샷 날짜는 로컬 달력일 규칙을 따른다", () => {
  assert.equal(todaySnapshotDate(new Date(2026, 7, 9, 23, 30)), "2026-08-09");
  assert.equal(todaySnapshotDate(new Date(2026, 0, 1, 0, 5)), "2026-01-01");
});

test("새 프로세스는 중단된 실행만 닫고 완료 이력은 보존한다", () => {
  const db = database();
  db.prepare(
    "INSERT INTO collect_run(tier,snapshot_date,started_at,finished_at) VALUES(?,?,?,?)",
  ).run("keywords", DATE, "2026-08-09T00:00:00Z", null);
  db.prepare(
    "INSERT INTO collect_run(tier,snapshot_date,started_at,finished_at) VALUES(?,?,?,?)",
  ).run("signals", DATE, "2026-08-09T00:10:00Z", "2026-08-09T00:11:00Z");
  assert.equal(closeInterruptedRuns(db, "2026-08-09T01:00:00Z"), 1);
  const open = db.prepare("SELECT COUNT(*) AS n FROM collect_run WHERE finished_at IS NULL").get() as {
    n: number;
  };
  assert.equal(open.n, 0);
  // 정리한 행에는 중단 표지가 맨 앞에(읽는 쪽은 접두만 본다), 완료 행은 그대로
  const texts = db.prepare("SELECT tier, error_text FROM collect_run ORDER BY run_id").all() as unknown as { tier: string; error_text: string | null }[];
  assert.ok(isInterruptedRun(texts[0].error_text), String(texts[0].error_text));
  assert.equal(texts[0].error_text, `${RUN_INTERRUPTED_MARK}앱 종료로 중단된 수집을 재시작 전에 정리했습니다`);
  assert.equal(texts[1].error_text, null);
  db.close();
});

test("시장가 단계가 실패해도 신호 단계까지 닫고 실패 근거를 남긴다", async () => {
  const db = database();
  seedKeyword(db, "good");
  const base = fakeDeps();
  const deps: SourcingPipelineDeps = {
    ...base,
    shopItems: async () => ({ ok: false, status: 503, reason: "temporary market outage" }),
  };
  const results = await runSourcingPipeline(db, DATE, deps);
  assert.deepEqual(results.map((result) => result.phase), [
    "watchlist",
    "supply",
    "market",
    "match",
    "signals",
  ]);
  assert.ok(results.find((result) => result.phase === "market")!.failed > 0);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM collect_run WHERE finished_at IS NULL").get() as {
      n: number;
    }).n,
    0,
  );
  assert.ok(
    (db.prepare("SELECT COUNT(*) AS n FROM collect_error").get() as { n: number }).n > 0,
  );
  assert.ok(
    (db.prepare("SELECT COUNT(*) AS n FROM signal_daily").get() as { n: number }).n > 0,
  );
  db.close();
});

test("자동 발굴 파이프라인은 상품·가격 외부 호출을 건너뛴다", async () => {
  const db = database();
  seedKeyword(db, "good");
  const base = fakeDeps();
  const deps: SourcingPipelineDeps = {
    ...base,
    searchSupply: async () => {
      throw new Error("automatic discovery must not call supply");
    },
    shopItems: async () => {
      throw new Error("automatic discovery must not call market search");
    },
  };

  const results = await runSourcingPipeline(db, DATE, deps, undefined, {
    includeProductEnrichment: false,
  });

  assert.deepEqual(results.map((result) => result.phase), ["watchlist", "signals"]);
  for (const table of ["supply_daily", "market_price", "market_item", "product_match"]) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    assert.equal(row.n, 0, `${table} should remain empty`);
  }
  db.close();
});

test("임시 파일 DB에서도 전체 파이프라인 결과가 재접속 뒤 보존된다", async () => {
  const directory = mkdtempSync(join(tmpdir(), "kaibra-sourcing-"));
  const filename = join(directory, "sourcing.db");
  try {
    const db = database(filename);
    seedKeyword(db, "good");
    const results = await runSourcingPipeline(db, DATE, fakeDeps());
    assert.deepEqual(results.map((result) => result.failed), [0, 0, 0, 0, 0]);
    db.close();

    const reopened = new DatabaseSync(filename, { readOnly: true });
    for (const table of [
      "watchlist",
      "supply_daily",
      "market_price",
      "market_item",
      "market_segment",
      "product_match",
      "signal_daily",
    ]) {
      const row = reopened.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      assert.ok(row.n > 0, `${table} should have persisted rows`);
    }
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function insertWatch(
  db: DatabaseSync,
  keyword: string,
  status: string,
  active = 1,
) {
  db.prepare(
    `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(keyword, DATE, "", "생활용품", 10_000, 6, active, status);
}

test("공급 600건 예산에서 오래된 최신 추천 confirmed를 재관측하고 신규 candidate 자리를 유지한다", () => {
  const db = database();
  try {
    db.exec("CREATE TABLE keyword_score(snapshot_date TEXT, keyword TEXT, legal_blocked INTEGER, scope_blocked INTEGER)");
    for (let i = 0; i < 600; i++) insertWatch(db, `신규${String(i).padStart(3, '0')}`, "candidate");
    for (const [keyword, status, active] of [["재관측", "confirmed", 1], ["최신확인", "confirmed", 1], ["거절", "rejected", 1], ["비활성", "confirmed", 0]] as const) {
      insertWatch(db, keyword, status, active);
      db.prepare("INSERT INTO keyword_score VALUES(?,?,0,0)").run(DATE, keyword);
      db.prepare("INSERT INTO supply_daily(snapshot_date,keyword,market,supply_count) VALUES(?,?,'supply',20)").run(keyword === "최신확인" ? "2026-08-08" : "2026-07-01", keyword);
    }
    const targets = supplyTargets(db, DATE).map((r) => r.keyword);
    assert.equal(targets.length, 600);
    assert.equal(targets[0], "재관측", "600개 신규 후보 뒤로 밀린 활성 추천의 오래된 공급부터 확인");
    assert.equal(targets.filter((k) => k.startsWith("신규")).length, 599);
    assert.ok(!targets.includes("거절") && !targets.includes("비활성") && !targets.includes("최신확인"));
    db.prepare("INSERT INTO supply_daily(snapshot_date,keyword,market,supply_count) VALUES(?,'재관측','supply',20)").run(DATE);
    const resumed = supplyTargets(db, DATE);
    assert.equal(resumed.length, 600);
    assert.ok(resumed.every((r) => r.keyword.startsWith("신규")), "오늘 재관측한 후보는 빼고 신규 후보를 이어간다");
  } finally { db.close(); }
});

test("starred는 수집·대조 타깃에 포함되고 excluded는 배제된다", async () => {
  const db = database();
  insertWatch(db, "star", "starred");
  insertWatch(db, "hidden", "excluded", 0);
  insertWatch(db, "good", "confirmed");
  // 신호 계산은 수요 스냅샷을 읽으므로 타깃 키워드의 수요 데이터를 준비한다.
  seedKeyword(db, "star");
  seedKeyword(db, "good");

  await collectSupplyStage(db, DATE, fakeDeps());

  const supplied = db.prepare(
    "SELECT keyword FROM supply_daily WHERE snapshot_date=? ORDER BY keyword",
  ).all(DATE) as unknown as { keyword: string }[];
  assert.deepEqual(supplied.map((row) => row.keyword), ["good", "star"]);

  const statuses = new Map(
    (db.prepare("SELECT keyword,status FROM watchlist").all() as unknown as {
      keyword: string;
      status: string;
    }[]).map((row) => [row.keyword, row.status]),
  );
  // 사용자 별표 판단은 자동 게이트가 덮어쓰지 않는다(게이트 근거만 갱신).
  assert.equal(statuses.get("star"), "starred");
  assert.equal(statuses.get("hidden"), "excluded");
  assert.equal(statuses.get("good"), "confirmed");

  const matched = await collectMatchStage(db, DATE, fakeDeps());
  assert.equal(matched.failed, 0);
  const matchKeywords = db.prepare(
    "SELECT DISTINCT keyword FROM product_match ORDER BY keyword",
  ).all() as unknown as { keyword: string }[];
  assert.deepEqual(matchKeywords.map((row) => row.keyword), ["good", "star"]);

  persistSignals(db, DATE);
  const signalKeywords = db.prepare(
    "SELECT DISTINCT keyword FROM signal_daily ORDER BY keyword",
  ).all() as unknown as { keyword: string }[];
  assert.ok(signalKeywords.some((row) => row.keyword === "star"));
  assert.ok(!signalKeywords.some((row) => row.keyword === "hidden"));
  db.close();
});

test("refreshWatchlist는 starred 판단을 리셋하지 않는다", () => {
  const db = database();
  insertWatch(db, "star", "starred");
  seedKeyword(db, "star", { date: "2026-08-08", qc: 100 });
  refreshWatchlist(db, DATE);
  const row = db.prepare(
    "SELECT active,status FROM watchlist WHERE keyword='star'",
  ).get() as { active: number; status: string };
  assert.equal(row.active, 1);
  assert.equal(row.status, "starred");
  db.close();
});

test("단건 공급 수집은 지정한 키워드 1건만 돌린다", async () => {
  const db = database();
  insertWatch(db, "star", "starred");
  insertWatch(db, "other", "candidate");

  const result = await collectSupplyForKeyword(db, "star", DATE, fakeDeps());
  assert.equal(result.total, 1);
  assert.equal(result.done, 1);
  const rows = db.prepare(
    "SELECT keyword FROM supply_daily WHERE snapshot_date=?",
  ).all(DATE) as unknown as { keyword: string }[];
  assert.deepEqual(rows.map((row) => row.keyword), ["star"]);
  db.close();
});

test("단건 상품 대조는 지정한 키워드 1건만 돌린다", async () => {
  const db = database();
  insertWatch(db, "star", "starred");
  insertWatch(db, "other", "confirmed");

  const result = await collectMatchForKeyword(db, "star", DATE, fakeDeps());
  assert.equal(result.total, 1);
  const rows = db.prepare(
    "SELECT DISTINCT keyword FROM product_match",
  ).all() as unknown as { keyword: string }[];
  assert.deepEqual(rows.map((row) => row.keyword), ["star"]);
  db.close();
});

test("경쟁 강도는 출처 다양성·가격 분산·리뷰 규모로 계산되고 근거와 함께 기록된다", async () => {
  const db = database();
  seedKeyword(db, "good");
  refreshWatchlist(db, DATE);
  const deps = fakeDeps();
  await collectSupplyStage(db, DATE, deps);
  await collectMarketStage(db, DATE, deps);

  // 점수 공식 단독 검증 — 출처가 많고 가격이 붙으면(분산 작을수록) 높다.
  const crowded = computeCompetitionScore([
    { price: 10_000, mallName: "a", reviewCount: 50_000 },
    { price: 10_100, mallName: "b", reviewCount: 60_000 },
    { price: 9_900, mallName: "c", reviewCount: 40_000 },
  ]);
  const sparse = computeCompetitionScore([
    { price: 5_000, mallName: "a", reviewCount: 20 },
    { price: 30_000, mallName: "b", reviewCount: 30 },
    { price: 90_000, mallName: "c", reviewCount: 40 },
  ]);
  assert.ok(crowded.score > sparse.score + 20);
  // 리뷰 전부 미수집 — 0점 처리 대신 재분배되어 중간값대를 유지한다.
  const noReviews = computeCompetitionScore([
    { price: 10_000, mallName: "a" },
    { price: 10_100, mallName: "b" },
    { price: 9_900, mallName: "c" },
  ]);
  assert.ok(noReviews.score > crowded.score * 0.4);
  const single = computeCompetitionScore([{ price: 10_000, mallName: "a", reviewCount: null }]);
  assert.equal(single.priceCv, null);

  persistSignals(db, DATE);
  persistCompetitionSignals(db, DATE);
  const row = db.prepare(
    "SELECT value,note FROM signal_daily WHERE kind='competition' AND keyword='good'",
  ).get() as { value: number; note: string };
  assert.ok(row.value >= 0 && row.value <= 100);
  assert.match(row.note, /출처 \d+곳/);
  assert.match(row.note, /리뷰 중앙/);
  db.close();
});

test("자동화도 화면과 같은 판정기를 쓴다 — 확정 짝이 아니면 마진을 만들지 않는다", async () => {
  // 🔴 실사고(2026-09-02): 화면 경로만 고치고 자동화는 옛 매처를 그대로 쓰고 있었다.
  //    옛 매처는 후보 중 "가장 닮은 남"을 골라 마진을 냈고, 그래서 product_match 의
  //    matched 29건 평균 마진율이 -43.5% 였다. 정밀화는 자동화까지 가야 완결이다.
  const { classifyMarket } = await import("../lib/productResolve.ts");
  const rows = [
    { name: "제우스원목 칼 블럭 소나무칼집", price: 22_410, source: "danawa_live", link: null },
    { name: "푸코 스텐 칼 꽂이 칼 블럭", price: 18_490, source: "danawa_live", link: null },
    { name: "살림마녀 스텐 칼 블럭 보관함", price: 31_800, source: "danawa_live", link: null },
    { name: "웰굿즈 싱크대 칼 꽂이 칼 블럭", price: 8_400, source: "danawa_live", link: null },
  ];
  // 브랜드가 하나도 안 맞으므로 확정 짝이 없어야 한다.
  const { confirmed, band } = classifyMarket("로에드 스테인레스 칼블럭 칼꽂이", rows, 5_900, "칼꽂이");
  assert.equal(confirmed, null, "가장 닮은 남을 정답으로 삼지 않는다");
  assert.ok(band, "대신 시세 밴드로 남긴다");
});

test("자동화 검색어도 앵커 단과 비앵커 단을 함께 태운다", async () => {
  const { productSearchQueries } = await import("../lib/marketSearch.ts");
  // 앵커가 없으면 "모던 안심 위생"이 되어 계란보관함을 물어 오고(실측 2026-09-02),
  // 앵커를 강제하면 "모벵스턴 … 칼꽂이" 가 0건이 된다(실측 2026-09-03). 둘 다 태운다.
  const q = productSearchQueries("모던 안심 위생 칼블럭 블랙 칼꽂이 칼보관함", "칼꽂이");
  assert.ok(q.some((x) => x.includes("칼꽂이")), JSON.stringify(q));
  assert.ok(q.some((x) => !x.includes("칼꽂이")), JSON.stringify(q));
});

test("자동화 사진 대조는 확정 짝에만 걸린다 — 밴드·미지에 10초를 쓰지 않는다", async () => {
  // 🔴 실측 비용(2026-09-02): 해시 0.07초/장은 공짜에 가깝지만, 시장 사진을 얻으려면
  //    다나와 상품페이지를 한 번 더 불러야 하고 그게 robots crawl-delay 10초다.
  //    밴드·미지는 어차피 마진을 안 내므로 사진이 불필요하다.
  const { defaultSourcingPipelineDeps } = await import("../lib/sourcingPipeline.ts");
  assert.equal(
    typeof defaultSourcingPipelineDeps.confirmWithImage,
    "function",
    "기본 배선에 사진 확인이 들어 있어야 자동화가 화면과 같은 정밀도를 낸다",
  );

  // productId 가 없으면 대조할 수 없다 — '다르다'가 아니라 '모른다'로 나와야 한다.
  const verdict = await defaultSourcingPipelineDeps.confirmWithImage!(
    { no: "1", title: "x", thumb: "", seller: "", price: 1, unitQty: 1, shippingFee: 0, shippingBearer: "P", fromOversea: false, url: "" },
    { name: "y", price: 2, source: "danawa_live", link: null, productId: null },
  );
  assert.equal(verdict, "unclear", "못 본 것을 '다르다'로 적으면 멀쩡한 짝이 떨어진다");
});

test("🔴 시세 대상 — 워치리스트 몫(30%)을 먼저 확보하고 나머지는 추천 풀(마지막 시도 없음 → 오래된 순, 실패 유예 제외) · 남는 몫은 서로에게 · 겹치면 한 번", () => {
  const now = new Date("2026-09-26T00:00:00.000Z");
  const pool = [
    { keyword: "최근", monthlyQc: 9_000, lastAttemptAt: "2026-09-20T00:00:00.000Z", retryAfter: null },
    { keyword: "없음작은", monthlyQc: 2_000, lastAttemptAt: null, retryAfter: null },
    { keyword: "오래됨", monthlyQc: 1_000, lastAttemptAt: "2026-09-01T00:00:00.000Z", retryAfter: null },
    { keyword: "없음큰", monthlyQc: 8_000, lastAttemptAt: null, retryAfter: null },
    // 실패 뒤 유예 중 — 매일 같은 실패 키워드가 크레딧을 먹지 않게 뺀다
    { keyword: "유예중", monthlyQc: 99_000, lastAttemptAt: "2026-09-25T00:00:00.000Z", retryAfter: "2026-10-02T00:00:00.000Z" },
    // 유예가 끝난 실패 — 마지막 시도 시각 순서로 다시 돈다
    { keyword: "유예끝", monthlyQc: 500, lastAttemptAt: "2026-08-01T00:00:00.000Z", retryAfter: "2026-08-08T00:00:00.000Z" },
  ];
  const watch = [
    { keyword: "워치1", base_qc: 50_000 },
    { keyword: "최근", base_qc: 9_000 },
    { keyword: "워치2", base_qc: 40_000 },
    { keyword: "워치3", base_qc: 30_000 },
  ];
  const keys = (limit: number, p = pool, w = watch) => orderMarketTargets(p, w, limit, now).map((row) => row.keyword);
  // 상한 5 — 워치리스트 몫 round(1.5)=2, 풀 3(풀 쪽 "최근"은 워치리스트 자리 한 번만)
  assert.deepEqual(keys(5), ["워치1", "최근", "없음큰", "없음작은", "유예끝"]);
  // 상한 10 — 풀 후보가 4개뿐이라 남는 자리를 워치리스트가 쓴다
  assert.deepEqual(keys(10), ["워치1", "최근", "워치2", "워치3", "없음큰", "없음작은", "유예끝", "오래됨"]);
  // 워치리스트가 없으면 풀이 전부, 풀이 없으면 워치리스트가 전부
  assert.deepEqual(keys(3, pool, []), ["없음큰", "없음작은", "유예끝"]);
  assert.deepEqual(keys(3, [], watch), ["워치1", "최근", "워치2"]);
  assert.deepEqual(keys(0), []);
});

test("🔴 시세 배치 — 최신 채점의 추천 풀(법무·범위 제외 뺀 것)과 워치리스트 몫 · 시도 기록(성공·실패)이 다음 순서를 정한다", async () => {
  const db = database();
  db.exec(`
    CREATE TABLE keyword_score (snapshot_date TEXT, keyword TEXT, monthly_qc INTEGER, legal_blocked INTEGER, scope_blocked INTEGER);
    INSERT INTO keyword_score VALUES
      ('2026-08-08', '풀A', 3000, 0, 0), ('2026-08-08', '풀B', 3000, 0, 0), ('2026-08-08', '풀C', 3000, 0, 0),
      ('2026-08-08', '풀D', 3000, 0, 0), ('2026-08-08', '풀실패', 9000, 0, 0),
      ('2026-08-08', '풀법무', 3000, 1, 0), ('2026-08-08', '풀범위', 3000, 0, 1), ('2026-08-07', '풀옛날', 3000, 0, 0);
    -- 풀B·풀C 는 시도한 적이 있다(풀C 가 더 오래됨). 풀실패는 어제 실패해 유예 중(검색량이 커도 오늘 돌지 않는다)
    INSERT INTO market_attempt(keyword, attempted_at, ok, reason, retry_after) VALUES
      ('풀B', '2026-08-01T00:00:00.000Z', 1, NULL, NULL),
      ('풀C', '2026-07-01T00:00:00.000Z', 1, NULL, NULL),
      ('풀실패', '2026-08-08T00:00:00.000Z', 0, '시장가 가격 표본 부족 — 0건', '2026-08-15T00:00:00.000Z');
  `);
  insertWatch(db, "good", "confirmed");
  insertWatch(db, "풀A", "confirmed");
  db.prepare("UPDATE watchlist SET base_qc = 5000 WHERE keyword = '풀A'").run();
  const asked: string[] = [];
  const deps = fakeDeps();
  const recording: SourcingPipelineDeps = {
    ...deps,
    shopItems: async (query, display) => {
      asked.push(query);
      if (query === "풀D") return { ok: false, status: 200, reason: "시장가 공급자 응답 형식 오류" };
      return deps.shopItems(query, display);
    },
  };
  // 상한 4 — 워치리스트 몫 1(good) · 풀 3(한 번도 시도 안 한 풀D → 오래된 풀C → 풀B). 풀A 는 워치리스트에 있어 워치리스트 자리로만 센다
  await collectMarketStage(db, DATE, recording, undefined, 4);
  assert.deepEqual(asked, ["good", "풀D", "풀C", "풀B"]);
  // 시도 기록 — 성공은 유예 없음, 실패는 사유와 7일 유예
  const attempts = Object.fromEntries(
    (db.prepare("SELECT keyword, attempted_at, ok, reason, retry_after FROM market_attempt").all() as unknown as {
      keyword: string; attempted_at: string; ok: number; reason: string | null; retry_after: string | null;
    }[]).map((r) => [r.keyword, r]),
  );
  assert.deepEqual([attempts.good.ok, attempts.good.retry_after, attempts.good.attempted_at], [1, null, "2026-08-09T01:00:00.000Z"]);
  assert.deepEqual([attempts["풀D"].ok, attempts["풀D"].reason, attempts["풀D"].retry_after], [0, "시장가 공급자 응답 형식 오류", "2026-08-16T01:00:00.000Z"]);
  // 오늘 이미 시세를 받은 키워드는 다시 돌지 않고, 실패한 풀D 는 유예 중 — 남은 것은 풀A(워치리스트)뿐
  asked.length = 0;
  await collectMarketStage(db, DATE, recording, undefined, 4);
  assert.deepEqual(asked, ["풀A"]);
  db.close();
});

test("공급자 차단(terminal)은 그 키워드의 시도로 적지 않는다 — 막힌 동안 돈 키워드가 순서 뒤로 밀리거나 유예받지 않게", async () => {
  const db = database();
  insertWatch(db, "good", "confirmed");
  const deps = fakeDeps();
  const stage = await collectMarketStage(db, DATE, { ...deps, shopItems: async () => ({ ok: false, status: 403, reason: "모든 공급자 차단", terminal: true }) });
  assert.equal(stage.failed, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM market_attempt").get() as { n: number }).n, 0);
  db.close();
});
