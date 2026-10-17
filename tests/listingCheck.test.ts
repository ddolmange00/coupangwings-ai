import assert from "node:assert/strict";
import test from "node:test";
import { calcMargin } from "../lib/margin.ts";
import { DatabaseSync } from "node:sqlite";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import {
  NOT_COMPARABLE,
  PRICE_RULES,
  compareBasis,
  REJECT_REASON_UNKNOWN,
  kstIso,
  listingChip,
  marketRef,
  needsHistory,
  parseHistories,
  pickMarket,
  rejectionOf,
  suggestPrice,
  summarizePrice,
  type PriceInput, saleSummary, catalogSummary } from "../lib/listingCheck.ts";
import { assembleCheck, checkOrder, checksDue, createRecords, evidenceReader, itemBasisOf, itemCostOf, mergeLive, readLive, refreshChecks, type CheckInputs, type StoredCheck } from "../lib/listingCheckStore.ts";
import type { Listing } from "../lib/listings.ts";

/** 판매 중 상품 관리 — 등록 상태 칩 · 상태 이력 · 반려 사유 · 가격 제안 규칙 · 점검 순서(429 멈춤) */

const NOW = new Date("2026-10-11T03:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

test("등록 상태 칩 — 쿠팡 상태어 7종 + 노출제한", () => {
  assert.equal(listingChip("임시저장"), "draft");
  assert.equal(listingChip("심사중"), "pending");
  assert.equal(listingChip("승인대기중"), "pending");
  assert.equal(listingChip("승인요청"), "pending");
  assert.equal(listingChip("승인완료"), "approved");
  assert.equal(listingChip("부분승인완료"), "approved");
  assert.equal(listingChip("승인완료", true), "limited", "승인됐어도 노출제한 위반이면 노출제한");
  assert.equal(listingChip("승인반려"), "rejected");
  assert.equal(listingChip("상품삭제"), "deleted");
  assert.equal(listingChip(null), "unknown");
  assert.equal(listingChip("새 상태"), "unknown");
  assert.equal(needsHistory("rejected"), true);
  assert.equal(needsHistory("draft"), false, "임시저장·승인완료는 이력을 읽지 않는다(호출 수)");
  assert.equal(needsHistory("approved"), false);
});

test("상태 이력 — 실응답(statusName)과 명세(status) 둘 다 · 시간대 없는 한국 시각 · 새것 먼저", () => {
  // 2026-10-11 실응답 모양(16386005479)
  const real = {
    code: "SUCCESS",
    message: "",
    nextToken: "",
    data: [
      { statusName: "임시저장", comment: "판매자(A01568614) 임시저장", createdBy: "파이오", createdAt: "2026-09-15T14:01:37" },
      { statusName: "승인완료", comment: "승인완료", createdBy: "쿠팡 셀러 시스템", createdAt: "2026-09-15T14:01:39" },
    ],
  };
  const r = parseHistories(real);
  assert.ok(r.ok);
  assert.equal(r.events[0]?.status, "승인완료");
  assert.equal(r.events[0]?.at, "2026-09-15T05:01:39.000Z", "KST 14:01 = UTC 05:01");
  assert.equal(r.events[1]?.by, "파이오");
  const spec = parseHistories({ data: { data: [{ status: "승인반려", comment: "  대표 이미지\n 로고  ", createdAt: "2026-10-01T09:00:00" }] } });
  assert.ok(spec.ok);
  assert.equal(spec.events[0]?.status, "승인반려");
  assert.equal(spec.events[0]?.comment, "대표 이미지 로고");
  assert.equal(parseHistories({ code: "ERROR" }).ok, false);
  assert.equal(kstIso("2026-10-01T09:00:00+09:00"), "2026-10-01T00:00:00.000Z");
  assert.equal(kstIso("x"), null);
});

test("반려 사유 — 이력의 반려 줄 설명 그대로 · 없으면 모른다고", () => {
  const events = [
    { status: "승인반려", comment: "대표 이미지에 타사 로고", by: "쿠팡 셀러 시스템", at: "2026-10-02T00:00:00.000Z" },
    { status: "승인대기중", comment: "대기", by: "민수", at: "2026-10-01T00:00:00.000Z" },
  ];
  assert.deepEqual(rejectionOf("rejected", events), { reason: "대표 이미지에 타사 로고", at: "2026-10-02T00:00:00.000Z" });
  assert.equal(rejectionOf("approved", events), null, "반려가 아니면 사유 없음");
  assert.equal(rejectionOf("rejected", [{ status: "승인반려", comment: "승인반려", by: null, at: null }])?.reason, REJECT_REASON_UNKNOWN, "상태어만 되풀이한 설명은 사유가 아니다");
  assert.equal(rejectionOf("rejected", [])?.reason, null, "이력을 못 읽었으면 null(점검 기록이 따로 말한다)");
});

const sold = (price: number, extra: Partial<Parameters<typeof marketRef>[0]> = {}) =>
  marketRef({ source: "draft", title: "같은 상품", price, shippingFee: 0, reviewCount: 50, at: daysAgo(3), url: null, ...extra }, NOW);

const base: PriceInput = {
  vendorItemId: "77",
  itemName: "화이트",
  salePrice: 14_900,
  cost: 5_200,
  shipping: 3_000,
  costNote: "원가 장부",
  feeRate: 0.108,
  minMarginRate: 0.1,
  minLabel: "국내 위탁 최소 10%",
  market: null,
  costAlert: null,
};
const marginRate = (price: number) => calcMargin({ sellPrice: price, costPrice: 5_200, shippingFee: 3_000, shippingBearer: "P", categoryFeeRate: 0.108 }).marginRate;

test("가격 제안 ① 최소마진 미달 → 최소마진가(10원 올림)로 올림", () => {
  const s = suggestPrice({ ...base, salePrice: 9_500 });
  assert.equal(s.action, "raise");
  assert.ok(s.suggested !== null && s.suggested % 10 === 0);
  assert.ok(marginRate(s.suggested!) >= 0.1, "올린 값의 마진은 최소 이상");
  assert.ok(marginRate(s.suggested! - 10) < 0.1, "10원 덜 받으면 최소 미달 — 가장 낮은 최소마진가");
  assert.equal(s.minPrice, s.suggested);
  assert.ok((s.marginRateAfter ?? 0) >= 0.1);
  assert.equal(s.applyBlock, null);
  assert.match(s.reasons[0] ?? "", /국내 위탁 최소 10%보다 낮습니다/);
});

test("가격 제안 ② 같은 상품 최저가보다 비싸면 → 그 값으로(최소마진가 아래면 이길 수 없음 · 대표님 2026-10-18)", () => {
  const m = suggestPrice({ ...base, market: sold(12_900) });
  assert.equal(m.action, "match");
  assert.equal(m.suggested, 12_900);
  assert.ok((m.marginRateAfter ?? 0) >= 0.1);
  const tooLow = suggestPrice({ ...base, market: sold(9_900) });
  assert.equal(tooLow.action, "keep", "따라가면 최소마진 아래 — 가격으로 못 이기니 유지");
  assert.equal(tooLow.suggested, null);
  assert.match(tooLow.reasons.join(" "), /최소마진가 .* 아래/);
  assert.match(tooLow.reasons.join(" "), /판매중지·상품 재검토/);
  const near = suggestPrice({ ...base, market: sold(14_000) });
  assert.equal(near.action, "match", "같은 물건 최저가보다 비싸면 차이가 작아도 그 값 이하로");
  assert.equal(near.suggested, 14_000);
  const unsold = suggestPrice({ ...base, market: sold(12_900, { reviewCount: 0 }) });
  assert.equal(unsold.action, "match", "리뷰 0 이어도 같은 물건이 그 값에 걸려 있으면 상한");
});

test("가격 제안 ③ 같은 상품이 10% 넘게 비쌈 → 그보다 10원 싸게 올림", () => {
  const s = suggestPrice({ ...base, salePrice: 11_000, market: sold(13_900) });
  assert.equal(s.action, "up");
  assert.equal(s.suggested, 13_890);
});

test("가격 제안 — 30일 넘은 근거만 참고로, 리뷰 0·배송비 모름은 근거로 쓴다(2026-10-18) · 여러 근거면 최저가", () => {
  assert.equal(sold(9_000, { reviewCount: 0 }).usable, true, "리뷰 0 도 같은 물건 값이다");
  const noShip = sold(9_000, { shippingFee: null });
  assert.equal(noShip.usable, true);
  assert.equal(noShip.total, 9_000, "배송비 모름 → 상품가가 합계(상한을 낮게)");
  const old = sold(9_000, { at: daysAgo(PRICE_RULES.maxDays + 5) });
  assert.equal(old.usable, false);
  assert.match(old.why ?? "", /일 전 값/);
  const s = suggestPrice({ ...base, market: old });
  assert.equal(s.action, "keep");
  assert.match(s.reasons.join(" "), /참고/);
  assert.equal(sold(12_000, { shippingFee: 3_000 }).total, 15_000, "고객이 내는 값 = 가격 + 배송비");
  const picked = pickMarket([sold(9_000, { reviewCount: 0, at: daysAgo(1) }), sold(12_000, { at: daysAgo(10) }), sold(8_000, { at: daysAgo(40) })]);
  assert.equal(picked?.price, 9_000, "쓸 수 있는 근거 중 가장 싼 것(30일 넘은 8,000원은 제외)");
});

test("판매 상태 요약 · 같은 상품 페이지 판정", () => {
  assert.equal(saleSummary([{ onSale: false }, { onSale: false }]).label, "판매중지");
  assert.equal(saleSummary([{ onSale: true, stock: 5 }, { onSale: true, stock: 3 }]).label, "판매중");
  assert.equal(saleSummary([{ onSale: true, stock: 5 }, { onSale: false }]).label, "판매중 1/2");
  assert.equal(saleSummary([{ onSale: true, stock: 0 }]).label, "품절");
  assert.equal(saleSummary([{ onSale: null }]).label, "판매 상태 모름");
  const page = { url: "https://www.coupang.com/vp/products/9558794823", winnerPrice: 6_210, winnerSeller: "가지고도", otherSellers: 17, samePrice: null, notOnSale: false };
  const lose = catalogSummary("9558794823", { page, error: null, at: "2026-10-18T00:00:00Z" }, [{ onSale: true, salePrice: 12_900 }]);
  assert.equal(lose?.losing, true, "실측 모양: 위너 6,210원 < 우리 12,900원");
  assert.match(lose?.note ?? "", /다른 판매자 17명/);
  const win = catalogSummary("9558794823", { page, error: null, at: "2026-10-18T00:00:00Z" }, [{ onSale: true, salePrice: 6_200 }]);
  assert.equal(win?.losing, false);
  const solo = catalogSummary("9777022331", { page: { ...page, otherSellers: 0, winnerPrice: null, notOnSale: true }, error: null, at: "x" }, []);
  assert.equal(solo?.losing, false);
  assert.match(solo?.note ?? "", /단독 페이지/);
  assert.equal(catalogSummary(null, null, []), null);
});

test("가격 제안 — 매입가 인상 경보가 열리면 내림·올림을 멈추고 원가부터 · 최소마진 올림은 유지", () => {
  const keep = suggestPrice({ ...base, market: sold(12_900), costAlert: "매입가 5,200원 → 5,900원" });
  assert.equal(keep.action, "keep");
  assert.match(keep.reasons.join(" "), /원가부터 갱신/);
  const raise = suggestPrice({ ...base, salePrice: 9_500, costAlert: "매입가 5,200원 → 5,900원" });
  assert.equal(raise.action, "raise");
  assert.match(raise.reasons.join(" "), /더 낮을 수 있습니다/);
});

test("가격 제안 — 바로 못 바꾸는 경우(임시저장 · 50% 넘는 변경) · 모름", () => {
  assert.match(suggestPrice({ ...base, salePrice: 9_500, vendorItemId: null }).applyBlock ?? "", /임시저장/);
  const big = suggestPrice({ ...base, salePrice: 5_000 });
  assert.equal(big.action, "raise");
  assert.match(big.applyBlock ?? "", /50%/);
  const noCost = suggestPrice({ ...base, cost: null, shipping: null, costNote: "원가 모름 — 원가 장부에 없음" });
  assert.equal(noCost.action, "unknown");
  assert.equal(noCost.reasons[0], "원가 모름 — 원가 장부에 없음");
  assert.equal(suggestPrice({ ...base, salePrice: null }).action, "unknown");
});

test("상품 요약 — 가장 급한 제안 · 옵션 몇 개", () => {
  const items = [suggestPrice({ ...base, salePrice: 9_500 }), suggestPrice({ ...base }), suggestPrice({ ...base, salePrice: 9_500 })];
  const sum = summarizePrice(items);
  assert.equal(sum.action, "raise");
  assert.equal(sum.needs, true);
  assert.match(sum.headline ?? "", /옵션 3개 중 2개/);
  assert.equal(summarizePrice([suggestPrice(base)]).needs, false);
});

// ─────────────────────────────────────────────────────────────────────────
// 점검 재료 · 순서
// ─────────────────────────────────────────────────────────────────────────

const listing: Listing = {
  coupang_product_id: "900",
  dome_no: "5001",
  market: "supply",
  name: "캐리어 네임텍",
  supplyPrice: 1_000,
  supplyPriceBasis: "purchaseCost",
  options: [
    { key: "00", label: "핑크", itemName: "네임텍-핑크", addPrice: 0 },
    { key: "01", label: "골드", itemName: "네임텍-골드", addPrice: 500 },
  ],
  draftId: "supply:5001@x",
  registered_at: "2026-10-10T00:00:00Z",
};

test("옵션별 원가 — 등록 원가(공급가+추가금)×묶음이 원가 장부와 맞을 때만, 아니면 장부 한 값", () => {
  const ledger = { cost: 1_500, shipping: 3_000, updatedAt: "2026-10-10T00:00:00Z" };
  const per = itemCostOf(listing, { optionItems: [{ key: "00", label: "핑크", units: 1 }, { key: "01", label: "골드", units: 1 }] }, ledger);
  assert.equal(per("네임텍-핑크").cost, 1_000);
  assert.equal(per("네임텍-골드").cost, 1_500);
  const edited = itemCostOf(listing, undefined, { ...ledger, cost: 2_000 });
  assert.equal(edited("네임텍-핑크").cost, 2_000, "사람이 장부를 고쳤으면 장부 값");
  assert.match(edited("네임텍-핑크").note, /옵션 공통/);
  assert.equal(itemCostOf(listing, undefined, undefined)("x").cost, null);
});

test("등록 기록 — 성공 줄의 상품ID · 보낸 값", () => {
  const m = createRecords([
    { at: "a", action: "product-create", target: "5001", result: "attempt", before: { categoryCode: 1 } },
    { at: "b", action: "product-create", target: "5001", result: "ok", worker: "민수", before: { categoryCode: 69835, draftId: "d" }, extra: { sellerProductId: 900 } },
    { at: "c", action: "item-price", target: "77", result: "ok" },
  ]);
  assert.deepEqual([...m.keys()], ["900"]);
  assert.equal(m.get("900")?.categoryCode, 69835);
  assert.equal(m.get("900")?.worker, "민수");
});

const detailOk = (statusName: string, salePrice = 8_900) => ({
  ok: true as const,
  data: { statusName, displayCategoryCode: 69835, items: [{ vendorItemId: statusName === "임시저장" ? null : 1, itemName: "네임텍-핑크", salePrice }] },
});

test("쿠팡 읽기 — 임시저장은 상품 조회만 · 반려면 이력까지 · 이력 실패는 상태를 지우지 않는다", async () => {
  let historyCalls = 0;
  const draft = await readLive("900", { detail: async () => ({ data: detailOk("임시저장"), cached: false }), histories: async () => ((historyCalls += 1), { data: { ok: true, data: {} }, cached: false }), gapMs: 0 });
  assert.equal(historyCalls, 0);
  assert.equal(draft.statusName, "임시저장");
  assert.equal(draft.items[0]?.vendorItemId, null);
  assert.equal(draft.categoryCode, "69835");
  const rejected = await readLive("900", {
    detail: async () => ({ data: detailOk("승인반려"), cached: true }),
    histories: async () => ({ data: { ok: true, data: { data: [{ statusName: "승인반려", comment: "이미지 로고", createdAt: "2026-10-10T10:00:00" }] } }, cached: false }),
    gapMs: 0,
  });
  const merged = mergeLive(null, "900", rejected, NOW);
  assert.equal(merged.rejectReason, "이미지 로고");
  assert.equal(merged.statusAt, "2026-10-10T01:00:00.000Z");
  assert.equal(merged.checkedAt, NOW.toISOString());
  const failed = mergeLive(merged, "900", { statusName: null, categoryCode: null, items: [], events: null, error: "상품 조회 실패 — 429", historyError: null }, new Date("2026-10-12T00:00:00Z"));
  assert.equal(failed.statusName, "승인반려", "조회 실패면 그 전 상태를 지우지 않는다");
  assert.equal(failed.checkedAt, NOW.toISOString(), "마지막으로 읽은 시각도 그대로");
  assert.equal(failed.error, "상품 조회 실패 — 429");
});

test("점검 순서 — 최근 등록 먼저 · 429 를 맞으면 남은 상품을 연타하지 않는다", async () => {
  const ls = ["1", "2", "3"].map((id, i) => ({ ...listing, coupang_product_id: id, registered_at: `2026-10-0${i + 1}T00:00:00Z` }));
  const seen: string[] = [];
  const r = await refreshChecks(ls, new Map(), {
    detail: async (id) => {
      seen.push(id);
      return id === "2" ? { data: { ok: false as const, status: 429, reason: "Too Many Requests" }, cached: false } : { data: detailOk("승인완료"), cached: false };
    },
    histories: async () => ({ data: { ok: true, data: { data: [] } }, cached: false }),
    gapMs: 0,
  }, NOW);
  assert.deepEqual(seen, ["3", "2"], "최근 등록(3) 먼저, 429(2)에서 멈춤");
  assert.equal(r.rows.length, 2);
  assert.match(r.truncated ?? "", /1개를 점검하지 못했습니다/);
  assert.match(r.errors[0] ?? "", /429/);
});

function inputs(stored: StoredCheck | null, extra: Partial<CheckInputs> = {}): CheckInputs {
  return {
    listings: [listing],
    creates: new Map([["900", { categoryCode: 69835, draftId: "supply:5001@x", worker: "민수", at: "x", optionItems: [{ key: "00", label: "핑크", units: 1 }, { key: "01", label: "골드", units: 1 }] }]]),
    costs: { "900": { cost: 1_500, shipping: 3_000, updatedAt: "2026-10-10T00:00:00Z" } },
    costAlerts: [],
    stored: stored ? new Map([["900", stored]]) : new Map(),
    evidence: () => ({ refs: [], band: null, issue: null }),
    categoryPath: () => ["생활용품", "수납/정리"],
    now: NOW,
    ...extra,
  };
}

test("상품 한 줄 점검 — 점검 전은 모름 · 임시저장은 승인요청 가능 · 옵션별 제안", () => {
  const before = assembleCheck(listing, inputs(null));
  assert.equal(before.checkedAt, null);
  assert.equal(before.price.action, "unknown");
  assert.match(before.price.headline ?? "", /점검 전/);
  assert.equal(before.approval.canRequest, false);
  const stored = mergeLive(null, "900", { statusName: "임시저장", categoryCode: "69835", items: [{ vendorItemId: null, itemName: "네임텍-핑크", salePrice: 3_500 }, { vendorItemId: null, itemName: "네임텍-골드", salePrice: 9_900 }], events: null, error: null, historyError: null }, NOW);
  const c = assembleCheck(listing, inputs(stored));
  assert.equal(c.chip, "draft");
  assert.equal(c.approval.canRequest, true);
  assert.equal(c.price.minMarginRate, 0.1);
  assert.equal(c.price.items[0]?.action, "raise", "핑크 3,500원 = 원가 1,000+배송 3,000 → 최소마진 미달");
  assert.match(c.price.items[0]?.applyBlock ?? "", /임시저장/, "임시저장이라 한 번 누르기로 못 바꾼다");
  assert.equal(c.price.items[1]?.cost, 1_500, "골드는 추가금 500원 포함 원가");
  assert.equal(c.price.needs, true);
  const alerted = assembleCheck(listing, inputs(stored, { costAlerts: [{ coupang_product_id: "900", dome_no: "5001", kind: "price_up", detail: "매입가 1,000원 → 1,400원" }] }));
  assert.match(alerted.price.warnings[0] ?? "", /매입가 인상 경보/);
});

// ─────────────────────────────────────────────────────────────────────────
// 검수 2026-10-11 지적 반영 — 묶음·옵션 비교 · 잰 날 · 돌려가며 점검
// ─────────────────────────────────────────────────────────────────────────

test("묶음·추가금 옵션은 같은 상품 값과 비교하지 않는다 — 2개 묶음 19,000원에 1개 값 10,000원으로 내리라 하지 않는다", () => {
  const market = sold(10_000);
  const bundle = compareBasis(market, { units: 2, addPrice: 0, packCount: 1 });
  assert.match(bundle.block ?? "", new RegExp(NOT_COMPARABLE));
  const s = suggestPrice({ ...base, salePrice: 19_000, cost: 10_400, market: bundle.market, marketBlock: bundle.block });
  assert.equal(s.action, "keep");
  assert.equal(s.suggested, null);
  assert.match(s.reasons.join(" "), /구성 수량·옵션이 달라 비교하지 않음/);
  assert.match(compareBasis(market, { units: 1, addPrice: 500, packCount: 1 }).block ?? "", /추가금/);
  assert.match(compareBasis(market, { units: null, addPrice: 0, packCount: 1 }).block ?? "", /찾지 못했습니다/);
  assert.match(compareBasis(market, { units: 1, addPrice: 0, packCount: null }).block ?? "", /우리 상품 제목의 수량 표기/);
  const fuzzy = sold(10_000, { title: "집게 2개입 3세트" });
  assert.equal(fuzzy.packCount, null, "수량 표기가 여러 뜻이면 모름");
  assert.match(compareBasis(fuzzy, { units: 1, addPrice: 0, packCount: 1 }).block ?? "", /같은 상품 제목/);
});

test("묶음 개수를 양쪽 다 알면 개당으로 환산해 비교한다", () => {
  const one = sold(5_000, { title: "실리콘 집게 1개" });
  const c = compareBasis(one, { units: 1, addPrice: 0, packCount: 2 });
  assert.equal(c.block, null);
  assert.equal(c.market?.total, 10_000, "1개 5,000원 → 우리 2개 = 10,000원");
  assert.deepEqual(c.market?.perUnit, { fromTotal: 5_000, fromCount: 1, toCount: 2 });
  assert.equal(compareBasis(sold(9_000), { units: 1, addPrice: 0, packCount: 1 }).market?.perUnit, null, "같은 개수면 그대로");
});

test("옵션 구성 — 등록 기록의 묶음 수량·추가금을 옵션 이름으로 잇는다", () => {
  const basis = itemBasisOf(listing, { unitsPerSale: 1, optionItems: [{ key: "00", label: "핑크", units: 1 }, { key: "01", label: "골드", units: 2 }] });
  assert.deepEqual(basis("네임텍-핑크"), { units: 1, addPrice: 0, packCount: 1 });
  assert.deepEqual(basis("네임텍-골드"), { units: 2, addPrice: 500, packCount: 1 });
  assert.equal(basis("없는 옵션").units, null);
  const single = itemBasisOf({ ...listing, options: undefined, unitsPerSale: 3 }, undefined);
  assert.equal(single("x").units, 3);
  const stored = mergeLive(null, "900", { statusName: "승인완료", categoryCode: null, items: [{ vendorItemId: "1", itemName: "네임텍-핑크", salePrice: 9_000 }, { vendorItemId: "2", itemName: "네임텍-골드", salePrice: 9_000 }], events: null, error: null, historyError: null }, NOW);
  const c = assembleCheck(listing, inputs(stored, { evidence: () => ({ refs: [sold(7_000, { title: "캐리어 네임텍" })], band: null, issue: null }) }));
  assert.equal(c.price.items[0]?.action, "match", "기본 옵션(추가금 0·1개)은 같은 상품 값으로 비교");
  assert.equal(c.price.items[1]?.action, "keep", "추가금 옵션은 비교하지 않음");
  assert.match(c.price.items[1]?.reasons.join(" ") ?? "", /구성 수량·옵션이 달라 비교하지 않음/);
});

test("잰 날 — 초안 근거는 근거 자신의 collectedAt(초안 만든 날 아님) → 없으면 market_item 스냅샷 → 없으면 모름", () => {
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  const ev = (title: string, price: number, collectedAt?: string) =>
    JSON.stringify({ matched: { title, price, shippingFee: 0, reviewCount: 12 }, band: { median: 9_000, sampleN: 5 }, ...(collectedAt ? { collectedAt } : {}) });
  const put = db.prepare("INSERT INTO product_draft (id, keyword, title, supply_source, supply_no, supply_url, supply_cost, price_basis, price_low, price_mid, price_high, price_floor, evidence_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  put.run("d0", "네임텍", "t", "도매매", "0", "u", 1000, "confirmed", 1, 1, 1, 1, ev("캐리어 네임텍 러기지택", 8_000, "2026-10-07T01:00:00.000Z"), "2026-10-09T10:00:00Z", "2026-10-10T00:00:00Z");
  put.run("d1", "네임텍", "t", "도매매", "1", "u", 1000, "confirmed", 1, 1, 1, 1, ev("캐리어 네임텍 러기지택", 8_000), "2026-10-09T10:00:00Z", "2026-10-10T00:00:00Z");
  put.run("d2", "네임텍", "t", "도매매", "2", "u", 1000, "confirmed", 1, 1, 1, 1, ev("다른 제목", 7_000), "2026-10-09T10:00:00Z", "2026-10-10T00:00:00Z");
  const mi = db.prepare("INSERT INTO market_item (snapshot_date, keyword, source, name, price) VALUES (?,?,?,?,?)");
  mi.run("2026-10-05", "네임텍", "naver", "캐리어 네임텍 러기지택", 8_000);
  mi.run("2026-10-12", "네임텍", "naver", "캐리어 네임텍 러기지택", 8_000);
  const read = evidenceReader(db, NOW);
  const own = read({ ...listing, dome_no: "" }, "d0");
  assert.equal(own.refs[0]?.at, "2026-10-07T01:00:00.000Z", "근거의 collectedAt(초안 created_at 10-09 아님)");
  assert.equal(own.band?.at, "2026-10-07T01:00:00.000Z");
  const a = read({ ...listing, dome_no: "" }, "d1");
  assert.equal(a.refs[0]?.at, "2026-10-05", "collectedAt 없는 옛 초안 — 그 값이 실린 스냅샷(초안 뒤 스냅샷은 보지 않는다)");
  assert.equal(a.refs[0]?.usable, true);
  assert.equal(a.band?.at, null, "밴드 잰 날을 모르면 null");
  const b = read({ ...listing, dome_no: "" }, "d2");
  assert.equal(b.refs[0]?.at, null);
  assert.equal(b.refs[0]?.usable, false);
  assert.match(b.refs[0]?.why ?? "", /언제 잰 값인지/);
  db.close();
});

test("돌려가며 점검 — 점검 전 먼저, 그다음 오래된 점검 · 자동 점검은 최근 등록 50개 안에서만", () => {
  const mk = (id: string, day: number) => ({ ...listing, coupang_product_id: id, registered_at: new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString() });
  const ls = Array.from({ length: 60 }, (_, i) => mk(String(1000 + i), i));
  const at = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
  const stored = (id: string, checkedAt: string | null, errorAt: string | null = null): StoredCheck => ({
    sellerProductId: id, statusName: "승인완료", statusAt: null, rejectReason: null, rejectAt: null, history: [], items: [], categoryCode: null,
    checkedAt, error: errorAt ? "x" : null, errorAt, approvalRequestedAt: null, approvalRequestedBy: null,
  });
  const prev = new Map<string, StoredCheck>(ls.slice(1).map((l, i) => [l.coupang_product_id, stored(l.coupang_product_id, at(i % 2 ? 1 : 2))]));
  prev.set("1059", stored("1059", null, at(30)));
  const order = checkOrder(ls, prev);
  assert.equal(order[0]?.coupang_product_id, "1000", "한 번도 시도 안 한 상품이 먼저(가장 오래 등록된 것이라도)");
  assert.equal(order[1]?.coupang_product_id, "1059", "그다음 마지막 시도(실패 포함)가 가장 오래된 것");
  assert.deepEqual(checksDue(ls, prev, NOW), { due: true, lastAt: at(30) }, "최근 50개 안의 30시간 전 시도 → 점검 필요");
  prev.set("1059", stored("1059", at(1)));
  const quiet = checksDue(ls, prev, NOW);
  assert.equal(quiet.due, false, "점검 전 상품(1000)이 최근 50개 밖뿐이면 자동 점검하지 않는다");
  prev.delete("1055");
  assert.equal(checksDue(ls, prev, NOW).due, true, "최근 50개 안에 점검 전이 있으면 자동 점검");
});
