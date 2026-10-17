import assert from "node:assert/strict";
import test from "node:test";
import { buildSkuList, competitionLabel, laneCounts, sortSkus } from "../app/api/v2/_lib/skuList.ts";
import { registerHrefOf, skuFromPath, skuVerdictOf } from "../app/api/v2/_lib/skuDetail.ts";
import { judgeSale, saleView } from "../lib/margin.ts";

/** S4 #17 · S5 #18 — SKU 한 행 · 레인 · 판매 방식별 최소마진 · 제외 요약 */

const m = (no: string, patch: Record<string, unknown> = {}) => ({
  id: Number(no), matched_date: "2026-09-23", keyword: "수저통", dome_no: no, dome_market: "supply", dome_name: "모벵스턴 스텐 수저통 원형", dome_price: 5000,
  deli_fee: 3000, deli_who: "C", market_source: "naver", market_name: "모벵스턴 스텐 수저통 원형", market_price: 12000, similarity: 0.9,
  verdict: "matched", verdict_note: null, breakeven: null, margin: null, margin_rate: null,
  // 원가는 도매꾹 상세로 확정한 값(product_match.cost_source='detail')만 판정에 쓴다 — 아래 "원가 미확인" 시험이 반대쪽
  cost_source: "detail", predicted_price: null, predicted_n: null, predicted_samples: null,
  // 동일상품은 리뷰 수와 무관하게 판매가 기준이다(대표님 2026-10-18 · lib/margin.ts judgeSale) — 기본 행은 리뷰 있는 짝
  market_review_count: 25, predicted_sold_n: null, ...patch,
});

const LEGAL_OK = { blocked: false, reason: null, summary: "규칙표 해당 없음" };
const EMPTY = { seedOf: () => null, activeSeeds: new Set<string>(), legalBlocked: () => false, legalOf: () => LEGAL_OK, competition: {}, starred: new Set<string>(), drafts: new Map() };

test("레인 — 최소마진 이상 / 미달 / 판매가 미확인, 판매 방식별 최소마진(위탁 10% · 사입 15%)", () => {
  const { rows, excluded } = buildSkuList({
    matches: [m("1"), m("2", { market_price: 6000 }), m("3", { market_price: null }), m("4", { dome_market: "dome", market_price: 6400 }), m("1"), m("5", { keyword: "밖" }), m("6", { keyword: "인증" })],
    seedOf: (k) => (k === "밖" ? "꺼진시드" : k === "인증" ? "켜진시드" : null),
    activeSeeds: new Set(["켜진시드"]),
    legalBlocked: (k) => k === "인증",
    legalOf: () => LEGAL_OK,
    competition: { 수저통: { value: 75 } },
    starred: new Set(["수저통"]),
    drafts: new Map([["supply:1", { id: "supply:1@x", status: "approved" as const }]]),
  });
  assert.deepEqual(excluded, { outOfFocus: 1, legal: 1 });
  assert.deepEqual(rows.map((r) => `${r.no}:${r.lane}:${r.verdict}`), ["1:pass:S급", "2:below:탈락", "3:unpriced:관찰", "4:below:탈락"]);
  assert.equal(rows[0]?.minMarginRate, 0.1);
  assert.equal(rows[3]?.minMarginRate, 0.15, "사입은 15%");
  assert.equal(rows[0]?.competition, "경쟁 치열");
  assert.equal(rows[0]?.starred, true);
  assert.equal(rows[0]?.draft?.id, "supply:1@x");
  assert.match(rows[2]?.saleLabel ?? "", /^판매가 미상 — /);
  assert.equal(rows[2]?.judge.judgement, "판단 보류");
  assert.equal(rows[0]?.judge.judgement, "추천");
  assert.equal(rows[1]?.judge.judgement, "비추천");
  assert.match(rows[1]?.judge.reason ?? "", /동일상품 최저가 6,000원 < 최소마진가 [\d,]+원\(최소마진 10%\)/);
  // [등록 준비]는 판정과 무관하게 모든 행에 있다 — 판정·사유를 실어 초안 화면이 경고로 보인다
  for (const r of rows) assert.match(r.registerHref ?? "", /^\/review\/new\?origin=(supply|dome)&no=\d+&keyword=/);
  assert.match(rows[1]!.registerHref ?? "", /judgement=%EB%B9%84%EC%B6%94%EC%B2%9C/, "비추천도 주소가 있다");
  assert.deepEqual(rows.map((r) => r.route), ["EXACT", "EXACT", null, "EXACT"], "판매가 근거 없음(3)은 경로 없음");
  assert.ok(rows.every((r) => r.registerDisabledReason === null));
  assert.deepEqual(laneCounts(rows), { pass: 1, below: 2, unpriced: 1 });
  const sorted = sortSkus(rows, "unit");
  assert.equal(sorted[0]?.no, "1");
  assert.equal(sorted[sorted.length - 1]?.no, "3", "모르는 값은 뒤");
  assert.equal(competitionLabel(undefined), null);
});

test("🔴 원가 미확인(목록가뿐)이면 동일상품가가 있어도 판단 보류 — 마진·문턱을 만들지 않는다", () => {
  const { rows } = buildSkuList({
    ...EMPTY,
    matches: [
      // 옛 행 — cost_source 가 없다(2026-09-24 이전) = 원가 미확인 → 동일상품가가 있어도 판단 보류
      m("11", { cost_source: null }),
      m("12", { cost_source: "list" }),
    ],
  });
  assert.deepEqual(rows.map((r) => `${r.no}:${r.lane}:${r.verdict}:${r.costConfirmed}`), ["11:unpriced:관찰:false", "12:unpriced:관찰:false"]);
  assert.match(rows[0]!.judge.reason, /원가 미확인/);
  assert.equal(rows[0]!.judge.minMarginPrice, null, "원가를 모르면 문턱도 없다");
  assert.equal(rows[0]!.marginRate, null);
});

test("SKU 경로 · 판정", () => {
  assert.deepEqual(skuFromPath("/api/v2/sourcing/skus/dome/123"), { ok: true, origin: "dome", no: "123" });
  assert.equal((skuFromPath("/api/v2/sourcing/skus/1688/9") as { status: number }).status, 400, "해외는 overseas 경로로");
  assert.equal(skuFromPath("/api/v2/sourcing/skus/supply/abc").ok, false);
  const base = { cost: 5_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, predicted: null };
  const good = saleView(judgeSale({ ...base, same: { price: 12_000, label: "같은 것", reviewCount: 10 } }));
  const bad = saleView(judgeSale({ ...base, same: { price: 6_000, label: "같은 것", reviewCount: 10 } }));
  const held = saleView(judgeSale({ ...base, same: null }));
  const predicted = saleView(judgeSale({ ...base, same: null, predicted: { price: 12_000, sampleN: 5, soldN: null, samples: [], label: "같은 종류" } }));
  assert.equal(skuVerdictOf({ legalBlocked: true, judge: good, exact: true }).verdict, "탈락", "법무 차단이 판정보다 먼저");
  assert.equal(skuVerdictOf({ legalBlocked: false, judge: held, exact: false }).verdict, "관찰");
  assert.equal(skuVerdictOf({ legalBlocked: false, judge: bad, exact: true }).verdict, "탈락");
  assert.equal(skuVerdictOf({ legalBlocked: false, judge: good, exact: true }).verdict, "S급");
  assert.equal(skuVerdictOf({ legalBlocked: false, judge: predicted, exact: false }).verdict, "검토");
  const href = new URL(registerHrefOf("supply", "1", "수저통", bad), "http://app");
  assert.equal(href.pathname, "/review/new");
  assert.deepEqual(Object.fromEntries(href.searchParams), {
    origin: "supply",
    no: "1",
    keyword: "수저통",
    judgement: "비추천",
    reason: "동일상품 최저가 6,000원 < 최소마진가 6,410원(최소마진 10%)",
  });
  assert.doesNotMatch(registerHrefOf("dome", "2", null, good), /keyword=/, "키워드가 없으면 싣지 않는다");
});

test("🔴 상품명 법무 — 차단·규칙표 못 읽음이면 행은 남기고 판정 탈락·[등록 준비] 없음·사유(SKU 상세와 같은 규칙)", () => {
  const seen: [string, string][] = [];
  const { rows, excluded } = buildSkuList({
    ...EMPTY,
    matches: [m("21", { dome_name: "사시미칼 회칼" }), m("22"), m("23", { dome_name: "주방 가위" })],
    legalOf: (name, keyword) => {
      seen.push([name, keyword]);
      if (name.includes("사시미칼")) return { blocked: true, reason: null, summary: "취급 불가 · 도검류 (\"사시미칼\") — 등록 불가" };
      if (name.includes("가위")) return { blocked: false, reason: "합법성 기본 규칙표를 읽지 못했습니다", summary: "합법성 기본 규칙표를 읽지 못했습니다" };
      return LEGAL_OK;
    },
  });
  assert.deepEqual(excluded, { outOfFocus: 0, legal: 0 }, "상품명 차단은 숨기지 않는다(키워드 제외 요약과 다르다)");
  assert.deepEqual(seen[0], ["사시미칼 회칼", "수저통"], "상품명·발견 키워드로 판정");
  const [blocked, ok, unread] = rows;
  assert.equal(blocked!.verdict, "탈락");
  assert.equal(blocked!.registerHref, null);
  assert.equal(blocked!.registerDisabledReason, "법무 차단 — 취급 불가 · 도검류 (\"사시미칼\") — 등록 불가");
  assert.equal(ok!.verdict, "S급");
  assert.ok(ok!.registerHref);
  assert.equal(ok!.registerDisabledReason, null);
  // 규칙표를 못 읽으면 판정을 못 한 것 — 초안 만들기(draftOne)·등록(create)이 막으므로 주소를 비우고 사유를 싣는다
  assert.equal(unread!.registerHref, null);
  assert.match(unread!.registerDisabledReason ?? "", /^법무 규칙표를 읽지 못함 — 합법성 기본 규칙표를 읽지 못했습니다/);
});

test("🔴 표본 JSON 이 깨진 행만 판정 보류 + 사유 — 목록 전체가 죽지 않고 나머지는 정상", () => {
  const { rows } = buildSkuList({
    ...EMPTY,
    matches: [
      m("31", { verdict: "ambiguous", market_price: null, predicted_price: 12_000, predicted_n: 5, predicted_samples: "not json" }),
      m("32", { verdict: "ambiguous", market_price: null, predicted_price: 12_000, predicted_n: 5,
        predicted_samples: JSON.stringify(Array.from({ length: 5 }, (_, i) => ({ title: "스텐 수저통 원형", price: 12_000, mall: `판매처${i}` }))) }),
    ],
  });
  assert.equal(rows.length, 2, "깨진 행도 숨기지 않는다");
  const [broken, fine] = rows;
  assert.equal(broken!.judge.judgement, "판단 보류");
  assert.equal(broken!.lane, "unpriced");
  assert.equal(broken!.verdict, "관찰");
  assert.match(broken!.judge.reason, /^표본 JSON 손상 — product_match #31 predicted_samples: .*판정 보류/);
  // 같은 상품이 없고 판매가 예측만 있는 대조(ambiguous) — 신규등록 경로, 예측가로 판정
  assert.equal(fine!.route, "신규등록");
  assert.equal(fine!.judge.basis, "predicted");
  assert.equal(fine!.judge.judgement, "추천");
  assert.equal(fine!.verdict, "검토");
});

test("동일상품은 같은 상품으로 확인된 대조(matched)만 — ambiguous 행에 시장가가 실려 와도 동일상품으로 쓰지 않는다", () => {
  const { rows } = buildSkuList({ ...EMPTY, matches: [m("41", { verdict: "ambiguous", market_price: 12_000 })] });
  assert.equal(rows[0]!.judge.basis, "unknown");
  assert.equal(rows[0]!.route, null);
  assert.equal(rows[0]!.lane, "unpriced");
});

test("🔴 동일상품 짝은 리뷰 0·리뷰 수 모름이어도 판매가 기준이다 — 같은 종류 예측이 있어도 동일상품이 먼저(대표님 2026-10-18 — 판매 흔적 규칙 폐기)", () => {
  const { rows } = buildSkuList({
    ...EMPTY,
    matches: [
      m("41", { market_review_count: 0 }),
      m("42", { market_review_count: 0, predicted_price: 12_000, predicted_n: 6, predicted_sold_n: 6,
        predicted_samples: JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ title: "스텐 수저통 원형", price: 12_000, mall: `판매처${i}`, reviewCount: 5 }))) }),
      m("43", { market_review_count: null }),
    ],
  });
  const [listed, withPredicted, unknown] = rows;
  assert.equal(listed!.judge.basis, "same");
  assert.equal(listed!.judge.price, 12_000);
  assert.equal(listed!.lane, "pass");
  assert.match(listed!.judge.reason, /^동일상품 최저가 12,000원 ≥ 최소마진가/);
  assert.match(listed!.saleLabel ?? "", /리뷰 0건/);
  assert.equal(withPredicted!.judge.basis, "same", "같은 종류 예측보다 동일상품이 먼저");
  assert.equal(withPredicted!.judge.price, 12_000);
  assert.equal(unknown!.judge.basis, "same", "리뷰 수를 모르는 옛 행도 동일상품 기준");
  assert.match(unknown!.saleLabel ?? "", /리뷰 수 모름/);
});
