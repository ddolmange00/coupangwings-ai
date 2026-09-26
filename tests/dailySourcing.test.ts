import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { ranToday, recentlyAttemptedKeywords, recentlyDraftedKeywords, runDailySourcing, type DailySourcingDeps, runDetails } from "../lib/dailySourcing.ts";
import { readKeywordReasons } from "../lib/db.ts";
import { listDrafts } from "../lib/productDraft.ts";
import { storeKeywordScores } from "../lib/sourcingCollector.ts";
import { ensureSourcingSchema, RUN_INTERRUPTED_MARK } from "../lib/sourcingSchema.ts";

/**
 * 키워드·시드 테이블은 수집기 소유라 ensureSourcingSchema 에 없다 — pickKeywords·공급-퍼스트가 읽는 컬럼만 만든다.
 */
function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  database.exec(`
    CREATE TABLE keyword_daily (snapshot_date TEXT, keyword TEXT, total_qc INTEGER, pc_qc INTEGER DEFAULT 0, mobile_qc INTEGER DEFAULT 0,
      pl_avg_depth REAL DEFAULT 8, mobile_clk REAL DEFAULT 10, pc_clk REAL DEFAULT 1, comp_idx TEXT DEFAULT '높음', bid1 INTEGER, bid3 INTEGER,
      seed TEXT DEFAULT '주방');
    CREATE TABLE keyword_category (keyword TEXT PRIMARY KEY, is_product INTEGER, sourcing_fit INTEGER, news_share REAL, adult INTEGER, cat_path TEXT);
    CREATE TABLE seed_universe (seed TEXT PRIMARY KEY, cat1 TEXT, cat2 TEXT, path TEXT, active INTEGER, last_yield INTEGER, tries INTEGER);
    CREATE TABLE collect_run (run_id INTEGER PRIMARY KEY AUTOINCREMENT, tier TEXT, snapshot_date TEXT, seeds_total INTEGER, seeds_ok INTEGER, seeds_failed INTEGER, rows_written INTEGER, started_at TEXT, finished_at TEXT, error_text TEXT);
  `);
  // 자동 선택(pickKeywords = recommendKeywords auto)은 근거 비율 0.75 이상만 고른다 —
  // 입찰가·도매 매물·시세(93/144)에 더해 추천 신호 재료(lib/keywordSignals.ts)까지 갖춰야 넘는다:
  // 28일 전 검색 스냅샷(검색 가속도 5) · 도매 수집 2회(공급 안정성 4) · 리뷰 있는 시장 표본 2회(판매 속도 10 · 가격 여유 8 · 경쟁 과열 4 · 진입 장벽 10) → 134/144.
  const before = database.prepare("INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, bid3) VALUES('2026-08-08', ?, ?, 1500)");
  const supplyBefore = database.prepare(
    "INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count, median_cost, ship_fee, ship_bearer) VALUES('2026-08-25', ?, 'supply', 30, 5000, 0, 'S')",
  );
  const item = database.prepare(
    "INSERT INTO market_item(snapshot_date, keyword, source, name, price, product_id, review_count) VALUES(?, ?, 'brightdata_naver', ?, 12000, ?, ?)",
  );
  const ins = database.prepare("INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, bid3) VALUES('2026-09-05', ?, ?, 1500)");
  const cat = database.prepare("INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES(?, 1, 1)");
  const supply = database.prepare(
    "INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count, median_cost, ship_fee, ship_bearer) VALUES('2026-09-05', ?, 'supply', 30, 5000, 0, 'S')",
  );
  const price = database.prepare(
    "INSERT INTO market_price(snapshot_date, keyword, source, sample_n, median, p25, p75, low, high) VALUES('2026-09-05', ?, 'danawa', 10, 12000, 11000, 13000, 9000, 15000)",
  );
  for (const [k, v] of [["수저통", 12_000], ["칼꽂이", 8_000], ["도검", 20_000]] as const) {
    ins.run(k, v);
    cat.run(k);
    supply.run(k);
    price.run(k);
    before.run(k, v);
    supplyBefore.run(k);
    for (let i = 0; i < 5; i += 1) {
      item.run("2026-08-25", k, `${k} 상품${i}`, `${k}${i}`, 100 + i * 10);
      item.run("2026-09-05", k, `${k} 상품${i}`, `${k}${i}`, 130 + i * 10);
    }
  }
  database.prepare("INSERT INTO seed_universe(seed, cat1, cat2, path, active, last_yield, tries) VALUES('주방', '주방용품', '조리용품', '주방용품 > 조리용품 > 조리도구', 1, 50, 1)").run();
  // 🔴 수집이 끝날 때 도는 채점 — 자동 선택은 이 저장분(keyword_score)만 읽는다(2026-09-22).
  storeKeywordScores(database, "2026-09-05");
  return database;
}

const SUPPLY = { no: "1", title: "스텐 수저통 3구 물빠짐", price: 5_000, thumb: "https://cdn1.domeggook.com/t.jpg" };

function deps(over: Partial<DailySourcingDeps> = {}): DailySourcingDeps {
  return {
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
    searchOverseas: async () => ({ ok: true, data: { query: "spoon holder", translated: true, translateNote: null, items: [] } }),
    fetchOffers: async () => ({ ok: false, reason: "없음" }),
    supplyDetail: async () => ({
      ok: true,
      data: {
        no: "1", title: SUPPLY.title, shippingFee: 0, shippingBearer: "S",
        priceDome: 5_000, priceSupply: 5_000, priceDomeTiers: [], priceSupplyTiers: [], supplyUnit: 1, domeUnit: 1,
        resaleMinimum: 0, returnShippingFee: 3_000, inventory: 50, domeMoq: 1,
        countryName: "중국", manufacturer: "데몬하우스", model: "K-3",
        thumbOriginal: "https://cdn1.domeggook.com/main.jpg", imageReusable: true,
        hasSafetyCert: false, categoryPath: ["생활용품", "주방용품"], optionCount: 5,
      } as never,
    }),
    detailImages: async () => ["https://x.com/prod_01.jpg", "https://x.com/prod_02.jpg"],
    write: async () => "HERO: 물빠짐 스텐 수저통입니다.\nSEO: 수저통, 스텐수저통, 물빠짐수저통",
    popularSupply: async () => ({ ok: true, data: { items: [{ title: "스텐 칼꽂이 A" }, { title: "칼꽂이 B 스텐" }] } }),
    now: () => new Date("2026-09-05T10:00:00.000Z"),
    ...over,
  };
}

test("🔴 수집 뒤 한 번에 흐른다 — 두 갈래 후보 → 초안 → AI 재검증 → 승인 대기함 md", async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-daily-"));
  const seen: string[] = [];
  // keywordLimit 1 — 도검은 추천 단계에서 법무로 빠지므로 키워드-퍼스트는 수저통 한 자리, 칼꽂이는 공급-퍼스트로 온다.
  const r = await runDailySourcing(database, deps(), { date: "2026-09-05", keywordLimit: 1, supplyFirstLimit: 3, take: 1, approvalDir: dir }, (c) => seen.push(c));
  assert.ok(r.keywordFirst.includes("수저통"), JSON.stringify(r.keywordFirst));
  assert.ok(r.supplyFirst.some((c) => c.keyword === "칼꽂이"), JSON.stringify(r.supplyFirst));
  // 도검은 키워드 자체가 법무 차단(BLOCK) — 추천 단계에서 빠져 후보·상세 어디에도 오르지 않는다
  assert.ok(!r.keywordFirst.includes("도검"), JSON.stringify(r.keywordFirst));
  assert.ok(!r.runs.some((run) => run.keyword === "도검"), JSON.stringify(r.runs));
  assert.ok(r.runs.length >= 2, JSON.stringify(r.runs));
  assert.ok(r.drafted >= 1);
  const pending = listDrafts(database, "ai_reviewed");
  assert.ok(pending.length >= 1, "AI 재검증을 거친 초안이 없다");
  const localDay = (iso: string) => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  assert.equal(
    r.exported.length,
    pending.filter((d) => localDay(d.createdAt) === "2026-09-05" || localDay(d.updatedAt) === "2026-09-05").length,
    "생산 코드와 같은 현지 날짜 + created/updated 기준으로 비교한다",
  );
  for (const file of r.exported) assert.equal(fs.readFileSync(file, "utf-8").split("\n")[0], "승인: 대기");
  // 고른 키워드의 사유 카드 — 결과는 최신 채점(readKeywordReasons), 승인대기 문서는 초안을 만들 때 복사해 둔 사유(같은 날이라 내용이 같다)
  for (const run of r.runs) assert.deepEqual(run.reasons, readKeywordReasons(database, [run.keyword]).get(run.keyword), run.keyword);
  for (const file of r.exported) assert.match(fs.readFileSync(file, "utf-8"), /를 고른 이유 \(초안 만들 때\(\d+\/\d+\) 채점의 사유\)\n- /);
  assert.ok(seen.includes("승인 대기함 동기화") && seen.includes("승인 대기함 출력"));
});

test("최근 초안이 있는 키워드는 다시 안 열고, 시간 예산이 다하면 남은 것은 건너뛴다", async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-daily-"));
  let tick = 0;
  // now() 가 호출마다 40분씩 흐른다 — 첫 키워드 뒤에 예산(60분)이 끝난다.
  const clock = () => new Date(new Date("2026-09-05T10:00:00.000Z").getTime() + 40 * 60_000 * tick++);
  const first = await runDailySourcing(database, deps(), { date: "2026-09-05", keywordLimit: 5, supplyFirstLimit: 0, take: 1, approvalDir: dir });
  assert.ok(first.runs.length >= 1);
  const recent = recentlyDraftedKeywords(database, "2026-09-05", 7);
  assert.ok(recent.includes("수저통"));

  const second = await runDailySourcing(database, deps({ now: clock }), { date: "2026-09-05", keywordLimit: 5, supplyFirstLimit: 0, take: 1, approvalDir: dir, maxMinutes: 60 });
  assert.ok(!second.keywordFirst.includes("수저통"), "7일 안에 만든 키워드를 또 열었다");
  assert.ok(second.skipped.some((s) => /시간 예산/.test(s.why)) || second.runs.length <= 1);
});

test("ranToday — 끝난 sourcing 실행이 있어야 참, 중단된 것(접두 표지)은 거짓 · 요약 속 '중단' 글자는 중단이 아니다", () => {
  const database = db();
  const insert = database.prepare("INSERT INTO collect_run(tier, snapshot_date, started_at, finished_at, error_text) VALUES('sourcing','2026-09-05','x','y',?)");
  assert.equal(ranToday(database, "2026-09-05"), false);
  insert.run(`${RUN_INTERRUPTED_MARK}LLM 응답 없음`);
  assert.equal(ranToday(database, "2026-09-05"), false);
  // 🔴 키워드·사유 문장에 "중단"이 들어간 완료 요약 — 글자 부분 일치였다면 같은 날을 다시 돌렸다
  insert.run("키워드-퍼스트 1개 · 초안 1건 · 고른 이유 — 중단발 가발: ✓ 상위 상품 리뷰 주 +20건 · 데이터랩 중단: 한도");
  assert.equal(ranToday(database, "2026-09-05"), true);
});

test("runDetails — 키워드 한 줄 + 고른 사유 + 상품 note, 같은 사유의 실패 줄은 한 번만 싣는다 · 비추천·판단 보류는 실패가 아니라 자동 보류 수로", () => {
  const lines = runDetails({
    date: "2026-09-05", synced: { scanned: 0, approved: [], rejected: [], unchanged: 0, errors: [] },
    keywordFirst: ["행거"], supplyFirst: [], skipped: [{ keyword: "성인용품", why: "법령 차단" }],
    runs: [{
      keyword: "행거", via: "keyword", scanned: 120, opened: 2, drafted: 0, ready: 0, dropped: 0, seconds: 12,
      notes: [
        "하단 개방형 PEVA 옷커버 의류커버 행거커 — 초안 안 만듦 — 개당 이익 -2,374원 < 하한 1,000원",
        "스탠드 행거 — 초안 안 만듦 — 판단 보류: 판매가 미상 — 판단 보류(최소마진가 12,345원)",
      ],
      failures: ["하단 개방형 PEVA 옷커버 의류커버 — 초안 안 만듦 — 개당 이익 -2,374원 < 하한 1,000원", "다른 상품 — 사진 조회 실패 — 502"],
      held: ["스탠드 행거 — 초안 안 만듦 — 판단 보류: 판매가 미상 — 판단 보류(최소마진가 12,345원)"],
      reasons: {
        ok: true,
        reasons: [
          { signal: "salesVelocity", tone: "good", text: "최근 14일 같은 상품 3개 리뷰 +1,240건", asOf: "2026-09-05" },
          { signal: "overheat", tone: "caution", text: "광고 경쟁 깊이 15 — 풀 상위 10%", asOf: "2026-09-04" },
          { signal: "myResults", tone: "unknown", text: "내 판매 기록 없음", asOf: null },
        ],
      },
    }, {
      keyword: "수납함", via: "keyword", scanned: 0, opened: 0, drafted: 0, ready: 0, dropped: 0, seconds: 1,
      notes: [], failures: [], held: [], reasons: { ok: false, reason: "수납함 사유 카드(keyword_score.reasons) 해석 실패 — 배열이 아닙니다" },
    }],
    drafted: 0, ready: 0, dropped: 0, exported: [], exportDir: "x", failures: ["공급-퍼스트: 시드 없음"], tookMs: 12_000,
  });
  assert.deepEqual(lines, [
    "[행거] 스캔 120 · 열람 2 · 초안 0 · 등록준비 0 · 접음 0 · 자동 보류 1 · 12초",
    "  사유 ✓ 좋은 점 — 최근 14일 같은 상품 3개 리뷰 +1,240건 (9/5 기준)",
    "  사유 ! 주의 — 광고 경쟁 깊이 15 — 풀 상위 10% (9/4 기준)",
    "  사유 ? 미확인 1건 — 내 판매 기록 없음",
    "  · 하단 개방형 PEVA 옷커버 의류커버 행거커 — 초안 안 만듦 — 개당 이익 -2,374원 < 하한 1,000원",
    "  · 스탠드 행거 — 초안 안 만듦 — 판단 보류: 판매가 미상 — 판단 보류(최소마진가 12,345원)",
    "  ! 다른 상품 — 사진 조회 실패 — 502",
    "[수납함] 스캔 0 · 열람 0 · 초안 0 · 등록준비 0 · 접음 0 · 자동 보류 0 · 1초",
    "  사유 기록 손상 — 수납함 사유 카드(keyword_score.reasons) 해석 실패 — 배열이 아닙니다",
    "[건너뜀] 성인용품 — 법령 차단",
    "! 공급-퍼스트: 시드 없음",
  ]);
});

test("🔴 초안이 안 생긴 키워드도 7일 동안 다시 열지 않는다 — 시도(sourcing_attempt)가 기록된다", async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-daily-"));
  // 매입가가 시장가에 붙어 모든 후보가 이익 하한에 막힌다 → 초안 0
  const blocked = deps({
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, priceSupply: 11_900, priceDome: 11_900 } } : base;
    },
  });
  const first = await runDailySourcing(database, blocked, { date: "2026-09-05", keywordLimit: 5, supplyFirstLimit: 0, take: 1, approvalDir: dir });
  assert.equal(first.drafted, 0);
  assert.ok(first.keywordFirst.length >= 2, JSON.stringify(first.keywordFirst));
  // 법무 차단(도검)은 열지 않으므로 시도로 남지 않는다 — 실제로 돈 키워드(runs)만 본다
  const ran = first.runs.map((r) => r.keyword);
  assert.ok(ran.length >= 2, JSON.stringify(first.runs));
  const tried = recentlyAttemptedKeywords(database, "2026-09-06", 7);
  for (const k of ran) assert.ok(tried.includes(k), `${k} 시도가 기록돼야 한다`);
  assert.ok(!tried.includes("도검"), "열지 않은 키워드는 시도가 아니다");
  assert.equal(recentlyDraftedKeywords(database, "2026-09-06", 7).length, 0, "초안은 없다");
  const row = database.prepare("SELECT opened, drafted, note FROM sourcing_attempt WHERE keyword=?").get(ran[0]) as { opened: number; drafted: number; note: string | null };
  assert.equal(row.drafted, 0);
  assert.match(row.note ?? "", /개당 이익|초안/);

  // 다음 날 — 같은 키워드는 뽑히지 않는다
  const second = await runDailySourcing(database, blocked, { date: "2026-09-06", keywordLimit: 5, supplyFirstLimit: 0, take: 1, approvalDir: dir });
  for (const k of ran) assert.ok(!second.keywordFirst.includes(k), `${k} 는 7일 안에 다시 뽑히면 안 된다`);
  assert.equal(second.runs.length, 0, "남은 후보가 법무 차단뿐이면 아무것도 열지 않는다");
  // 8일 뒤에는 다시 후보가 된다
  const later = await runDailySourcing(database, blocked, { date: "2026-09-14", keywordLimit: 5, supplyFirstLimit: 0, take: 1, approvalDir: dir });
  assert.ok(ran.some((k) => later.keywordFirst.includes(k)));
  fs.rmSync(dir, { recursive: true, force: true });
  database.close();
});

test("🔴 자정~09:00 KST 사이(UTC 는 어제)에 만든 초안도 오늘 승인 대기함으로 나간다 — 날짜는 현지 기준", async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-daily-"));
  const clock = () => new Date("2026-09-05T17:40:00.000Z"); // = 2026-09-06 02:40 KST
  const localDay = `${clock().getFullYear()}-${String(clock().getMonth() + 1).padStart(2, "0")}-${String(clock().getDate()).padStart(2, "0")}`;
  // keywordLimit 3: 검색량 1위 도검은 법무 차단으로 건너뛰고 수저통·칼꽂이가 돈다
  const r = await runDailySourcing(database, deps({ now: clock }), { date: localDay, keywordLimit: 3, supplyFirstLimit: 0, take: 1, approvalDir: dir });
  assert.ok(r.drafted >= 1, JSON.stringify(r.runs));
  assert.equal(r.exported.length, r.drafted, "현지 날짜가 date 와 같으면 만든 만큼 출력된다");
  assert.ok(r.exported[0].includes(localDay));
  fs.rmSync(dir, { recursive: true, force: true });
  database.close();
});
