import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  buildReasons,
  classifyTrendFailure,
  collectKeywordTrends,
  computeKeywordSignals,
  failedSignals,
  myResultsSignal,
  overheatSignal,
  pickMomentumBase,
  priceRoomSignal,
  readKeywordSignals,
  salesVelocitySignal,
  seasonalitySignal,
  searchMomentumSignal,
  storeKeywordSignals,
  supplyStabilitySignal,
  SIGNAL_ORDER,
  TREND_COLLECT_MAX_MS,
  TREND_DAILY_CALL_LIMIT,
  TREND_MONTHS,
  TREND_RATE_RETRY_MS,
  type KeywordSignal,
  type ReviewObservation,
} from "../lib/keywordSignals.ts";
import { minMarginPrice } from "../lib/margin.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";

// ── ① 판매 속도 ──────────────────────────────────────────────────────────

const obs = (productId: string, date: string, reviews: number): ReviewObservation => ({ productId, date, reviews });

test("판매 속도 — 같은 상품의 리뷰 증가를 주당으로, 중앙값·실측 앵커 백분위", () => {
  const s = salesVelocitySignal([
    obs("a", "2026-09-01", 100), obs("a", "2026-09-15", 140), // 14일 +40 → 주 20
    obs("b", "2026-09-01", 50), obs("b", "2026-09-15", 64), //  14일 +14 → 주 7
    obs("c", "2026-09-08", 10), obs("c", "2026-09-15", 40), //   7일 +30 → 주 30
  ]);
  assert.equal(s.value, 20);
  assert.equal(s.n, 3);
  assert.equal(s.asOf, "2026-09-15");
  // 앵커 중앙 21.9 바로 아래 — 백분위 0.25~0.5 사이
  assert.ok(s.score! > 0.4 && s.score! < 0.5, String(s.score));
  assert.match(s.evidence, /상위 상품 3개 리뷰 주 \+20건\(중앙\) · 2026-09-01~2026-09-15/);
});

test("판매 속도 — 최소 표본(3개)·최소 간격(3일) 미만은 모름, 줄어든 리뷰는 0", () => {
  assert.equal(salesVelocitySignal([]).score, null);
  assert.match(salesVelocitySignal([]).evidence, /네이버 공급자/);
  // 둘째 상품은 간격 2일이라 빠진다 → 재관측 1개
  const thin = salesVelocitySignal([obs("a", "2026-09-01", 1), obs("a", "2026-09-15", 9), obs("b", "2026-09-13", 1), obs("b", "2026-09-15", 9)]);
  assert.equal(thin.score, null);
  assert.equal(thin.n, 1);
  assert.match(thin.evidence, /재관측 1개 — 최소 3개/);
  const shrink = salesVelocitySignal([
    obs("a", "2026-09-01", 100), obs("a", "2026-09-08", 90),
    obs("b", "2026-09-01", 100), obs("b", "2026-09-08", 80),
    obs("c", "2026-09-01", 100), obs("c", "2026-09-08", 70),
  ]);
  assert.equal(shrink.value, 0);
  assert.equal(shrink.score, 0);
});

// ── ② 가격 여유 ──────────────────────────────────────────────────────────

test("가격 여유 — 판매 흔적 중앙값 − 위탁 최소마진가(도매 목록 중앙가 + 선결제 배송비), 1개 기준 점수 · 묶음은 문장만", () => {
  const supply = { date: "2026-09-10", count: 30, medianCost: 5_000, shipFee: 3_000, shipBearer: "P" };
  const s = priceRoomSignal({ soldPrices: [14_000, 15_000, 16_000], marketDate: "2026-09-12", supply });
  const floor = minMarginPrice(5_000, 3_000, "P", 0.1)!;
  assert.ok(Math.abs(s.value! - (15_000 - floor) / 15_000) < 1e-9);
  assert.ok(Math.abs(s.score! - Math.min(1, s.value! / 0.3)) < 1e-9);
  assert.equal(s.asOf, "2026-09-12");
  assert.match(s.evidence, /판매 흔적 상품 3개 중앙 15,000원 − 최소마진가/);
  // 배송비가 한 주문에 한 번이라 묶음이 여유가 크다 — 문장에만 싣는다
  assert.match(s.evidence, /개 묶음이면 여유/);
  // 공급처 C도 무료배송 판매이므로 주문당 배송비를 셀러가 부담한다
  const buyerPays = priceRoomSignal({ soldPrices: [14_000, 15_000, 16_000], marketDate: "2026-09-12", supply: { ...supply, shipBearer: "C" } });
  assert.match(buyerPays.evidence, /묶음/);
  // 판매 흔적 가격이 최소마진가 아래면 음수 여유 · 점수 0
  const under = priceRoomSignal({ soldPrices: [5_000, 5_000, 5_000], marketDate: "2026-09-12", supply });
  assert.ok(under.value! < 0);
  assert.equal(under.score, 0);
});

test("가격 여유 — 원가·배송 주체·판매 흔적 표본이 모자라면 모름(사유)", () => {
  const supply = { date: "2026-09-10", count: 30, medianCost: 5_000, shipFee: 3_000, shipBearer: "P" };
  assert.match(priceRoomSignal({ soldPrices: [1, 2, 3], marketDate: "2026-09-12", supply: null }).evidence, /도매 원가/);
  assert.match(priceRoomSignal({ soldPrices: [1, 2, 3], marketDate: "2026-09-12", supply: { ...supply, shipBearer: null } }).evidence, /부담 주체 미확인/);
  const few = priceRoomSignal({ soldPrices: [15_000, 16_000], marketDate: "2026-09-12", supply });
  assert.equal(few.score, null);
  assert.match(few.evidence, /2건 — 최소 3건/);
});

// ── ③ 검색 가속도 ────────────────────────────────────────────────────────

test("검색 가속도 — 28일 이상 앞선 가장 가까운 스냅샷, 없으면 21일 이상 앞선 가장 이른 것", () => {
  assert.equal(pickMomentumBase(["2026-08-01", "2026-08-20", "2026-08-28", "2026-09-10"], "2026-09-25"), "2026-08-28");
  assert.equal(pickMomentumBase(["2026-09-01", "2026-09-03", "2026-09-10"], "2026-09-25"), "2026-09-01");
  assert.equal(pickMomentumBase(["2026-09-10", "2026-09-20"], "2026-09-25"), null);
});

test("검색 가속도 — 배율 → trendScore(1배 0.5 · 2배 1), 비교 불가 사유", () => {
  const up = searchMomentumSignal({ now: { date: "2026-09-25", qc: 20_000 }, baseDate: "2026-08-28", baseQc: 10_000, earliest: "2026-08-09" });
  assert.equal(up.value, 1);
  assert.equal(up.score, 1);
  assert.match(up.evidence, /월 검색 20,000회\(2026-09-25\) — 28일 전 10,000회\(2026-08-28\) 대비 \+100%/);
  assert.equal(searchMomentumSignal({ now: { date: "2026-09-25", qc: 10_000 }, baseDate: "2026-08-28", baseQc: 10_000, earliest: null }).score, 0.5);
  assert.match(searchMomentumSignal({ now: { date: "2026-09-25", qc: 1 }, baseDate: null, baseQc: null, earliest: "2026-09-20" }).evidence, /이전 스냅샷 없음\(가장 이른 수집 2026-09-20\)/);
  assert.match(searchMomentumSignal({ now: { date: "2026-09-25", qc: 1 }, baseDate: "2026-08-28", baseQc: null, earliest: null }).evidence, /이 키워드 없음/);
  assert.equal(searchMomentumSignal({ now: { date: "2026-09-25", qc: 1 }, baseDate: "2026-08-28", baseQc: 0, earliest: null }).score, null);
  assert.equal(searchMomentumSignal({ now: null, baseDate: null, baseQc: null, earliest: null }).score, null);
});

// ── ④ 계절성 ─────────────────────────────────────────────────────────────

/** 2024-09 ~ 2026-08 24개월 + 진행 중인 2026-09 — 달별 값은 fn(달 1~12) */
function months(fn: (month: number, index: number) => number): { month: string; ratio: number }[] {
  const out: { month: string; ratio: number }[] = [];
  for (let i = 0; i < 25; i += 1) {
    const total = 2024 * 12 + 8 + i; // 2024-09 부터
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    out.push({ month: `${y}-${String(m).padStart(2, "0")}`, ratio: fn(m, i) });
  }
  return out;
}

test("계절성 — 매년 반복(상관 ≥ 0.6)이면 작년 다음 두 달 ÷ 연평균으로 점수, 진행 중인 달은 쓰지 않는다", () => {
  // 10·11월이 매년 3배 — 9월 25일 기준 다가오는 성수기
  const peak = months((m, i) => (i === 24 ? 1 : m === 10 || m === 11 ? 90 : 30));
  const s = seasonalitySignal({ months: peak, asOf: "2026-09-25", fetchedOn: "2026-09-20", missingReason: null });
  assert.ok(s.value! > 2, String(s.value));
  assert.equal(s.score, 1);
  assert.equal(s.n, TREND_MONTHS);
  assert.equal(s.asOf, "2026-09-20");
  assert.match(s.evidence, /작년 10월~11월 검색이 연평균의 .*배 · 2년 월별 모양 상관 1\.00\(매년 반복\)/);
  // 모양이 해마다 다르면 판단하지 않는다(중립 0.5)
  const noisy = months((m, i) => (i < 12 ? (m % 2 ? 90 : 10) : m % 3 ? 20 : 80));
  const flat = seasonalitySignal({ months: noisy, asOf: "2026-09-25", fetchedOn: "2026-09-20", missingReason: null });
  assert.equal(flat.score, 0.5);
  assert.match(flat.evidence, /매년 반복 모양 아님/);
});

test("🔴 계절성 — 매년 반복인데 작년 다음 두 달 검색이 0 이면 가장 강한 음의 신호(score 0), 모름이 아니다", () => {
  // 10·11월이 매년 0 — 9월 25일 기준 다가오는 두 달이 비수기
  const dead = months((m, i) => (i === 24 ? 1 : m === 10 || m === 11 ? 0 : 40 + (m % 3) * 10));
  const s = seasonalitySignal({ months: dead, asOf: "2026-09-25", fetchedOn: "2026-09-20", missingReason: null });
  assert.equal(s.value, 0);
  assert.equal(s.score, 0);
  assert.match(s.evidence, /매년 반복/);
  assert.equal(buildReasons([s])[0].tone, "caution");
});

test("계절성 — 재료 없음·모자람·조회 실패 사유", () => {
  assert.match(seasonalitySignal({ months: [], asOf: "2026-09-25", fetchedOn: null, missingReason: null }).evidence, /미수집/);
  assert.match(seasonalitySignal({ months: [], asOf: "2026-09-25", fetchedOn: null, missingReason: "데이터랩 추이 조회 실패 — 429" }).evidence, /429/);
  const short = seasonalitySignal({ months: months(() => 50).slice(6), asOf: "2026-09-25", fetchedOn: "2026-09-20", missingReason: null });
  assert.equal(short.score, null);
  assert.match(short.evidence, /18\/24개월/);
});

// ── ⑤ 경쟁 과열 ──────────────────────────────────────────────────────────

test("경쟁 과열 — 리뷰 독점도·새 상품 비율의 실측 백분위 평균, score = 1 − 과열도", () => {
  const latest = ["a", "b", "c", "d", "e"].map((productId, i) => ({ productId, reviews: [1_000, 10, 10, 10, 10][i] }));
  const concentrated = overheatSignal({ latest, latestDate: "2026-09-25", previousIds: null });
  assert.ok(concentrated.value! > 0.9, "상위 3개가 99% — 거의 최상위 독점");
  assert.ok(Math.abs(concentrated.score! - (1 - concentrated.value!)) < 1e-9);
  assert.match(concentrated.evidence, /이전 스냅샷 없음/);
  const even = ["a", "b", "c", "d", "e"].map((productId) => ({ productId, reviews: 100 }));
  const calm = overheatSignal({ latest: even, latestDate: "2026-09-25", previousIds: new Set(["a", "b", "c", "d", "e"]) });
  assert.ok(calm.score! > concentrated.score!, "고르게 나뉘고 새 상품이 없으면 덜 과열");
  assert.match(calm.evidence, /새로 나타난 상품 0%\(0\/5\)/);
  assert.equal(overheatSignal({ latest: even.slice(0, 4), latestDate: "2026-09-25", previousIds: null }).score, null);
});

test("🔴 경쟁 과열 — 같은 상품(nvMid)이 한 스냅샷에 여러 줄이면 한 상품으로 합친다(리뷰를 두 번 세지 않는다)", () => {
  const latest = ["a", "b", "c", "d", "e"].map((productId, i) => ({ productId, reviews: [1_000, 10, 10, 10, 10][i] }));
  const once = overheatSignal({ latest, latestDate: "2026-09-25", previousIds: null });
  const doubled = overheatSignal({ latest: [...latest, { productId: "a", reviews: 1_000 }, { productId: "a", reviews: 990 }], latestDate: "2026-09-25", previousIds: null });
  assert.equal(doubled.value, once.value, "독점도가 부풀지 않는다");
  assert.equal(doubled.n, 5);
  // 중복을 빼면 4개 — 최소 표본(5) 미만이라 모름
  const thin = overheatSignal({ latest: [...latest.slice(0, 4), { productId: "a", reviews: 1_000 }], latestDate: "2026-09-25", previousIds: null });
  assert.equal(thin.score, null);
  assert.equal(thin.n, 4);
});

// ── ⑥ 공급 안정성 ────────────────────────────────────────────────────────

test("공급 안정성 — 매물 50% 감소·원가 20% 상승이면 0, 그대로면 1, 한 번뿐이면 모름", () => {
  const row = (date: string, count: number, medianCost: number | null) => ({ date, count, medianCost, shipFee: 3_000, shipBearer: "P" });
  assert.equal(supplyStabilitySignal([row("2026-09-01", 100, 5_000), row("2026-09-20", 100, 5_000)]).score, 1);
  assert.equal(supplyStabilitySignal([row("2026-09-01", 100, 5_000), row("2026-09-20", 50, 5_000)]).score, 0);
  assert.ok(Math.abs(supplyStabilitySignal([row("2026-09-01", 100, 5_000), row("2026-09-20", 100, 5_500)]).score! - 0.5) < 1e-9);
  const once = supplyStabilitySignal([row("2026-09-20", 100, 5_000)]);
  assert.equal(once.score, null);
  assert.match(once.evidence, /도매 수집 1회/);
  assert.equal(supplyStabilitySignal([row("2026-09-19", 100, 5_000), row("2026-09-20", 10, 5_000)]).score, null, "간격 1일은 변화로 안 본다");
  assert.match(supplyStabilitySignal([row("2026-09-01", 100, null), row("2026-09-20", 100, 5_000)]).evidence, /원가 중앙 미확인/);
});

// ── ⑦ 내 판매 결과 ──────────────────────────────────────────────────────

test("내 판매 결과 — 장부가 비면 모름('판매 기록 없음'), 등록 상품이 있으면 30일 판매 개수", () => {
  const none = myResultsSignal({ ledger: false, listed: 3, orders: { lines: 0, units: 0 }, asOf: "2026-09-25" });
  assert.equal(none.score, null);
  assert.match(none.evidence, /판매 기록 없음/);
  assert.equal(myResultsSignal({ ledger: true, listed: 0, orders: { lines: 0, units: 0 }, asOf: "2026-09-25" }).score, null);
  assert.equal(myResultsSignal({ ledger: true, listed: 2, orders: { lines: 0, units: 0 }, asOf: "2026-09-25" }).score, 0);
  assert.equal(myResultsSignal({ ledger: true, listed: 2, orders: { lines: 20, units: 30 }, asOf: "2026-09-25" }).score, 1);
});

// ── 사유 카드 ────────────────────────────────────────────────────────────

const sig = (signal: KeywordSignal["signal"], score: number | null): KeywordSignal => ({
  signal,
  value: score,
  score,
  n: 1,
  evidence: `${signal} 근거`,
  asOf: score == null ? null : "2026-09-25",
});

test("🔴 사유 카드 — good(높은 순 최대 3) → caution(낮은 순 최대 2) → unknown(전부) · 중립은 싣지 않는다 · 필드는 계약 4개", () => {
  const reasons = buildReasons([
    sig("salesVelocity", 0.7),
    sig("priceRoom", 0.9),
    sig("searchMomentum", 0.8),
    sig("seasonality", 0.66), // 네 번째 good — 빠진다
    sig("overheat", 0.1),
    sig("supplyStability", 0.3),
    sig("myResults", null),
  ]);
  assert.deepEqual(
    reasons.map((r) => [r.signal, r.tone]),
    [
      ["priceRoom", "good"],
      ["searchMomentum", "good"],
      ["salesVelocity", "good"],
      ["overheat", "caution"],
      ["supplyStability", "caution"],
      ["myResults", "unknown"],
    ],
  );
  assert.ok(reasons.every((r) => Object.keys(r).sort().join(",") === "asOf,signal,text,tone"));
  // caution 셋이면 가장 나쁜 둘 · 중립(0.5)은 없다 · unknown 은 SIGNAL_ORDER 순서
  const mixed = buildReasons([sig("myResults", null), sig("overheat", 0.2), sig("supplyStability", 0.05), sig("priceRoom", 0.3), sig("seasonality", 0.5), sig("salesVelocity", null)]);
  assert.deepEqual(
    mixed.map((r) => `${r.signal}:${r.tone}`),
    ["supplyStability:caution", "overheat:caution", "salesVelocity:unknown", "myResults:unknown"],
  );
});

// ── DB 읽기·저장 ─────────────────────────────────────────────────────────

function signalDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  db.exec(`
    CREATE TABLE keyword_daily (snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL, total_qc INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (snapshot_date, keyword));
    CREATE INDEX idx_keyword_daily_date_qc ON keyword_daily(snapshot_date, total_qc DESC);
  `);
  return db;
}

test("DB — 재료를 모아 신호 7종을 SIGNAL_ORDER 로 내고, 저장·재읽기가 같다(스냅샷째 갈아 끼운다)", () => {
  const db = signalDb();
  db.exec(`
    INSERT INTO keyword_daily VALUES ('2026-08-28', '수저통', 10000), ('2026-09-25', '수저통', 15000), ('2026-09-25', '빈키워드', 3000);
    INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count, median_cost, ship_fee, ship_bearer) VALUES
      ('2026-09-05', '수저통', 'supply', 40, 5000, 3000, 'P'), ('2026-09-20', '수저통', 'supply', 40, 5000, 3000, 'P');
  `);
  const item = db.prepare("INSERT INTO market_item(snapshot_date, keyword, source, name, price, product_id, review_count) VALUES(?, '수저통', 'brightdata_naver', ?, ?, ?, ?)");
  for (let i = 0; i < 6; i += 1) {
    item.run("2026-09-10", `상품${i}`, 15_000, `p${i}`, 100 * (i + 1));
    item.run("2026-09-24", `상품${i}`, 15_000, `p${i}`, 100 * (i + 1) + 28);
  }
  // 다나와(리뷰 없음)는 시장 신호 재료가 아니다
  item.run("2026-09-24", "다나와 상품", 1_000, "d1", null);
  // 🔴 다나와가 리뷰 수를 줘도 섞지 않는다 — product_id 가 다나와 코드·리뷰 척도가 다르다(네이버 공급자만)
  const danawa = db.prepare("INSERT INTO market_item(snapshot_date, keyword, source, name, price, product_id, review_count) VALUES('2026-09-25', '수저통', 'danawa_live', ?, 9000, ?, 5000)");
  for (let i = 0; i < 6; i += 1) danawa.run(`다나와${i}`, `dn${i}`);
  const map = computeKeywordSignals(db, "2026-09-25", ["수저통", "빈키워드"]);
  const spoon = map.get("수저통")!;
  assert.deepEqual(spoon.map((s) => s.signal), [...SIGNAL_ORDER]);
  const by = Object.fromEntries(spoon.map((s) => [s.signal, s]));
  assert.equal(by.salesVelocity.value, 14, "14일 +28 → 주 14");
  assert.equal(by.salesVelocity.asOf, "2026-09-24", "다나와 스냅샷(09-25)이 최신 표본이 되지 않는다");
  assert.equal(by.searchMomentum.value, 0.5);
  assert.equal(by.priceRoom.n, 6);
  assert.equal(by.supplyStability.score, 1);
  assert.equal(by.overheat.n, 6);
  assert.equal(by.overheat.asOf, "2026-09-24");
  assert.match(by.seasonality.evidence, /미수집/);
  assert.match(by.myResults.evidence, /판매 기록 없음/);
  const empty = map.get("빈키워드")!;
  assert.ok(empty.filter((s) => s.signal !== "searchMomentum").every((s) => s.score == null));

  const stored = storeKeywordSignals(db, "2026-09-25", map);
  assert.equal(stored.keywords, 2);
  assert.equal(stored.known.salesVelocity, 1);
  assert.deepEqual(readKeywordSignals(db, "2026-09-25").get("수저통"), spoon);
  storeKeywordSignals(db, "2026-09-25", new Map([["수저통", spoon]]));
  assert.deepEqual([...readKeywordSignals(db, "2026-09-25").keys()], ["수저통"], "사라진 키워드가 남지 않는다");
  db.close();
});

test("신호 계산 실패 — 7종 전부 모름 + 실패 사유 문장(계산 대상이었다는 표시)", () => {
  const failed = failedSignals("no such column: order_date");
  assert.deepEqual(failed.map((s) => s.signal), [...SIGNAL_ORDER]);
  assert.ok(failed.every((s) => s.score == null && s.evidence === "신호 계산 실패 — no such column: order_date"));
  assert.deepEqual(buildReasons(failed).map((r) => r.tone), Array(7).fill("unknown"));
});

test("DB — 표가 없는 옛 DB 에서도 죽지 않고 표 이름을 사유로 낸다", () => {
  const db = new DatabaseSync(":memory:");
  const [signals] = computeKeywordSignals(db, "2026-09-25", ["수저통"]).values();
  assert.equal(signals.length, 7);
  assert.ok(signals.every((s) => s.score == null && s.evidence.length > 0));
  assert.match(signals.find((s) => s.signal === "searchMomentum")!.evidence, /keyword_daily/);
  assert.equal(readKeywordSignals(db, "2026-09-25").size, 0);
  db.close();
});

test("내 판매 결과 — 등록 초안 제목(앞 100자) = 주문 상품명으로 잇고 최근 30일만 센다", () => {
  const db = signalDb();
  db.exec(`
    CREATE TABLE ops_order_line (order_id TEXT, shipment_box_id TEXT, line_key TEXT, ordered_at TEXT, order_date TEXT, vendor_item_id TEXT,
      seller_product_name TEXT, vendor_item_name TEXT, quantity INTEGER, sales_price INTEGER, status TEXT, raw TEXT, first_seen_at TEXT, last_seen_at TEXT);
    INSERT INTO product_draft(id, keyword, title, supply_source, supply_no, supply_url, supply_cost, price_basis, price_low, price_mid, price_high,
      price_floor, evidence_json, status, created_at, updated_at)
      VALUES ('d1', '수저통', '스텐 수저통', '도매매', '1', 'u', 1000, 'band', 1, 1, 1, 1, '{}', 'listed', 't', 't');
    INSERT INTO ops_order_line(order_id, order_date, seller_product_name, quantity) VALUES
      ('o1', '2026-09-20', '스텐 수저통', 2), ('o2', '2026-09-21', '스텐 수저통', 1), ('o3', '2026-07-01', '스텐 수저통', 9), ('o4', '2026-09-21', '다른 상품', 5),
      ('future', '2026-09-26', '스텐 수저통', 100), ('outside-30-days', '2026-08-26', '스텐 수저통', 100);
  `);
  const mine = computeKeywordSignals(db, "2026-09-25", ["수저통"]).get("수저통")!.find((s) => s.signal === "myResults")!;
  assert.equal(mine.value, 3);
  assert.equal(mine.n, 2);
  assert.match(mine.evidence, /등록 1개 · 최근 30일 주문 2건 3개/);
  db.close();
});

// ── 데이터랩 추이 수집 ───────────────────────────────────────────────────

const NOW = new Date("2026-09-26T09:00:00.000Z");
const noSleep = async () => undefined;

function series(from: string, count: number): { period: string; ratio: number }[] {
  const out: { period: string; ratio: number }[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  for (let i = 0; i < count; i += 1) {
    out.push({ period: `${y}-${String(m).padStart(2, "0")}-01`, ratio: 10 + i });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

test("데이터랩 추이 — 24개월을 키워드 1개씩 받아 진행 중인 달은 버리고, 같은 달 안에서는 덮은 것을 건너뛴다", async () => {
  const db = signalDb();
  const asked: { keyword: string; months: number }[] = [];
  const deps = {
    fetchTrend: async (keyword: string, months: number) => {
      asked.push({ keyword, months });
      if (keyword === "값없음") return { ok: true as const, data: [] };
      if (keyword === "실패") return { ok: false as const, reason: "API HUB 응답 500 — 잠시 오류" };
      return { ok: true as const, data: series("2024-09", 25) }; // 2024-09 ~ 2026-09(진행 중)
    },
    now: () => NOW,
    sleep: noSleep,
  };
  const first = await collectKeywordTrends(db, ["수저통", "값없음", "실패"], deps);
  assert.deepEqual(asked.map((a) => a.months), [TREND_MONTHS, TREND_MONTHS, TREND_MONTHS]);
  assert.deepEqual([first.ok, first.empty, first.failed, first.called], [1, 1, 1, 3]);
  assert.match(first.note, /실패 예: 실패: API HUB 응답 500/);
  const saved = db.prepare("SELECT month FROM keyword_trend_monthly WHERE keyword='수저통' ORDER BY month").all() as { month: string }[];
  assert.equal(saved.length, 24);
  assert.equal(saved.at(-1)!.month, "2026-08", "진행 중인 2026-09 는 저장하지 않는다");
  const status = db.prepare("SELECT keyword, status, reason FROM keyword_trend_fetch ORDER BY keyword").all() as { keyword: string; status: string; reason: string | null }[];
  assert.deepEqual(status.map((s) => [s.keyword, s.status]), [["값없음", "empty"], ["수저통", "ok"], ["실패", "failed"]]);

  // 다음 날(같은 9월) — ok 는 8월까지 덮었고 empty 는 이번 달에 물었으니 건너뛰고 실패만 다시 부른다
  asked.length = 0;
  const nextDay = { ...deps, now: () => new Date(NOW.getTime() + 86_400_000 + 1) };
  const second = await collectKeywordTrends(db, ["수저통", "값없음", "실패"], nextDay);
  assert.deepEqual(asked.map((a) => a.keyword), ["실패"]);
  assert.equal(second.due, 1);

  // 계절성 신호가 저장분을 읽는다
  const season = computeKeywordSignals(db, "2026-09-25", ["수저통", "실패"]);
  assert.equal(season.get("수저통")!.find((s) => s.signal === "seasonality")!.n, TREND_MONTHS);
  assert.match(season.get("실패")!.find((s) => s.signal === "seasonality")!.evidence, /조회 실패.*500/);
  db.close();
});

test("데이터랩 추이 — 하루 상한(최근 24시간 호출 수 포함)을 넘기지 않고, 한도·키 문제면 남은 키워드를 멈춘다", async () => {
  const db = signalDb();
  const recent = db.prepare("INSERT INTO keyword_trend_fetch(keyword, fetched_at, status, months) VALUES(?, ?, 'failed', 0)");
  for (let i = 0; i < TREND_DAILY_CALL_LIMIT - 2; i += 1) recent.run(`어제${i}`, new Date(NOW.getTime() - 3_600_000).toISOString());
  let calls = 0;
  const limited = await collectKeywordTrends(db, ["가", "나", "다", "라"], {
    fetchTrend: async () => {
      calls += 1;
      return { ok: true, data: series("2024-09", 24) };
    },
    now: () => NOW,
    sleep: noSleep,
  });
  assert.equal(calls, 2, "상한 400 − 최근 24시간 398 = 2");
  assert.equal(limited.deferred, 2);
  assert.match(limited.note, /하루 상한/);

  const db2 = signalDb();
  let tried = 0;
  const stopped = await collectKeywordTrends(db2, ["가", "나", "다"], {
    fetchTrend: async () => {
      tried += 1;
      return { ok: false, reason: "trend 월 자체 한도(45,000회) 도달" };
    },
    now: () => NOW,
    sleep: noSleep,
  });
  assert.equal(tried, 1);
  assert.equal(stopped.called, 0);
  assert.match(stopped.note, /중단: trend 월 자체 한도/);
  assert.equal((db2.prepare("SELECT COUNT(*) AS n FROM keyword_trend_fetch").get() as { n: number }).n, 0, "부르지 못한 것은 기록하지 않는다(하루 상한을 깎지 않게)");
  db.close();
  db2.close();
});

test("🔴 데이터랩 추이 — 저장분이 창(전달까지 24개월)을 덮는지로 판단: 달이 바뀌면 풀 전체가 대상 · 하루 상한 안에서 안 받은 것 → 오래 전에 받은 것 순", async () => {
  const db = signalDb();
  const fetchRow = db.prepare("INSERT INTO keyword_trend_fetch(keyword, fetched_at, status, months) VALUES(?, ?, ?, ?)");
  const monthRow = db.prepare("INSERT INTO keyword_trend_monthly(keyword, month, ratio, fetched_at) VALUES(?, '2026-08', 50, ?)");
  // 9월에 받아 8월까지 저장한 402개 — 받은 시각이 1분씩 다르다(키000 이 가장 오래됨)
  const pool: string[] = [];
  for (let i = 0; i < TREND_DAILY_CALL_LIMIT + 2; i += 1) {
    const keyword = `키${String(i).padStart(3, "0")}`;
    const at = new Date(2026, 8, 2, 0, i).toISOString();
    fetchRow.run(keyword, at, "ok", 24);
    monthRow.run(keyword, at);
    pool.push(keyword);
  }
  fetchRow.run("값없음", new Date(2026, 8, 3).toISOString(), "empty", 0);
  const all = ["새키워드", ...pool, "값없음"];
  const asked: string[] = [];
  const deps = (now: Date) => ({
    fetchTrend: async (keyword: string) => {
      asked.push(keyword);
      return { ok: true as const, data: series("2024-10", 25) };
    },
    now: () => now,
    sleep: noSleep,
  });

  // 같은 9월 말 — 8월까지 저장했으면 창을 덮는다(28일 롤링이었다면 9/2 에 받은 것이 다시 대상이 됐다)
  const september = await collectKeywordTrends(db, pool.concat("값없음"), deps(new Date(2026, 8, 30, 12)));
  assert.equal(september.due, 0);
  assert.deepEqual(asked, []);

  // 10월 1일 — 저장분이 23/24 개월(9월이 비었다)이라 전부 대상. 하루 상한 400 안에서: 한 번도 안 받은 것 → 오래 전에 받은 것
  const october = await collectKeywordTrends(db, all, deps(new Date(2026, 9, 1, 12)));
  assert.equal(october.due, TREND_DAILY_CALL_LIMIT + 4);
  assert.equal(october.called, TREND_DAILY_CALL_LIMIT);
  assert.equal(october.deferred, 4);
  assert.deepEqual(asked.slice(0, 3), ["새키워드", "키000", "키001"]);
  assert.equal(asked.at(-1), "키398");
  assert.match(october.note, /하루 상한 400\(최근 24시간 0건 사용\)으로 4건 다음으로/);
  const covered = db.prepare("SELECT MAX(month) AS m FROM keyword_trend_monthly WHERE keyword = '키000'").get() as { m: string };
  assert.equal(covered.m, "2026-09", "새로 받은 키워드는 9월까지 덮는다");
  db.close();
});

test("🔴 데이터랩 추이 — 429 는 기다렸다 1회 재시도 · 연결 실패·5xx 3회 연속이면 멈춤(중간 성공은 다시 센다) · 키·권한은 즉시 멈춤 · 전체 시간 상한", async () => {
  assert.deepEqual(
    [
      "trend 월 자체 한도(45,000회) 도달 — 이번 달 45,000회 사용. 다음 달에 자동 회복됩니다.",
      "NAVER API HUB 키가 없습니다 — 네이버 클라우드 콘솔에서 발급한 Client ID/Secret 을 설정에 입력하십시오",
      "API HUB 401 — 키가 틀렸거나 이 API 가 애플리케이션에 활성화되지 않았습니다 · x",
      "API HUB 응답 403 — forbidden",
      "API HUB 429 — 초당 한도(잠시 후 재시도) 또는 한도 소진입니다",
      "API HUB 연결 실패 — The operation was aborted due to timeout",
      "API HUB 응답 502 — bad gateway",
      "API HUB 응답을 JSON 으로 읽지 못했습니다 — <html>",
    ].map(classifyTrendFailure),
    ["stop", "stop", "stop", "stop", "rate", "transient", "transient", "keyword"],
    "429 의 '초당 한도' 글이 멈춤(한도)으로 읽히지 않는다",
  );

  // 429 → 1초 기다렸다 한 번 더 → 성공
  const slept: number[] = [];
  let rateOnce = true;
  const retried = await collectKeywordTrends(signalDb(), ["가"], {
    fetchTrend: async () => {
      if (rateOnce) {
        rateOnce = false;
        return { ok: false, reason: "API HUB 429 — 초당 한도(잠시 후 재시도) 또는 한도 소진입니다" };
      }
      return { ok: true, data: series("2024-09", 25) };
    },
    now: () => NOW,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  assert.deepEqual(slept, [TREND_RATE_RETRY_MS]);
  assert.deepEqual([retried.ok, retried.failed, retried.called], [1, 0, 1]);
  assert.match(retried.note, /초당 제한 재시도 1건/);

  // 연결 실패·5xx 3회 연속 → 남은 키워드 멈춤(최악 400 × 15초를 막는다)
  let calls = 0;
  const outage = await collectKeywordTrends(signalDb(), ["가", "나", "다", "라", "마"], {
    fetchTrend: async () => {
      calls += 1;
      return { ok: false, reason: calls === 2 ? "API HUB 응답 503 — busy" : "API HUB 연결 실패 — The operation was aborted due to timeout" };
    },
    now: () => NOW,
    sleep: noSleep,
  });
  assert.equal(calls, 3);
  assert.deepEqual([outage.failed, outage.called, outage.deferred], [3, 3, 2]);
  assert.match(outage.note, /중단: 연결 실패·5xx·초당 제한이 3회 이어짐.*남은 2건은 다음 수집/);

  // 중간에 성공이 끼면 연속이 끊긴다 — 5건 모두 부른다
  const pattern = [false, false, true, false, false];
  let at = 0;
  const flaky = await collectKeywordTrends(signalDb(), ["가", "나", "다", "라", "마"], {
    fetchTrend: async () =>
      pattern[at++] ? { ok: true, data: series("2024-09", 25) } : { ok: false, reason: "API HUB 응답 500 — x" },
    now: () => NOW,
    sleep: noSleep,
  });
  assert.equal(flaky.called, 5);
  assert.doesNotMatch(flaky.note, /중단/);

  // 권한(403)은 첫 건에서 멈추고 기록하지 않는다
  let forbidden = 0;
  const denied = await collectKeywordTrends(signalDb(), ["가", "나"], {
    fetchTrend: async () => {
      forbidden += 1;
      return { ok: false, reason: "API HUB 응답 403 — forbidden" };
    },
    now: () => NOW,
    sleep: noSleep,
  });
  assert.equal(forbidden, 1);
  assert.equal(denied.called, 0);

  // 전체 시간 상한 — 한 건이 4분씩 걸리면 세 건 뒤(12분 ≥ 10분) 멈춘다
  let clock = NOW.getTime();
  let slow = 0;
  const timed = await collectKeywordTrends(signalDb(), ["가", "나", "다", "라", "마"], {
    fetchTrend: async () => {
      slow += 1;
      clock += 4 * 60_000;
      return { ok: true, data: series("2024-09", 25) };
    },
    now: () => new Date(clock),
    sleep: noSleep,
  });
  assert.ok(TREND_COLLECT_MAX_MS === 10 * 60_000);
  assert.equal(slow, 3);
  assert.equal(timed.called, 3);
  assert.match(timed.note, /중단: 시간 상한 10분 도달 — 남은 2건은 다음 수집/);
});
