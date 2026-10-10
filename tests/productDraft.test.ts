import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  draftFrom,
  judgeDraftSale,
  listDrafts,
  listRegistrationDrafts,
  readDraft,
  recordReview,
  saveDraft,
  saveSections,
  type ProductDraft,
} from "../lib/productDraft.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import type { ProductDetail } from "../lib/productResolve.ts";
import { judgeSale, type SaleDecision } from "../lib/margin.ts";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  return database;
}

const AT = () => new Date("2026-09-03T00:00:00.000Z");

/** 상세의 판정(lib/margin.ts judgeSale) — 초안이 evidence.judgement 로 그대로 옮겨 적는다 */
const PREDICTED: SaleDecision = judgeSale({
  cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, same: null,
  predicted: { price: 2_000, sampleN: 5, soldN: null, samples: [], label: "같은 종류 상품 5건 중앙값 2,000원" },
});
/** 판매 흔적 있는 동일상품(리뷰 312) — 동일상품가가 판매가 */
const SAME_SOLD: SaleDecision = judgeSale({
  cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, predicted: null,
  same: { price: 7_920, label: "danawa_live 같은 것", reviewCount: 312 },
});
/** 판매가 미상 — 같은 상품도 같은 종류 상품군도 없다(최소마진가 임시 기입) */
const UNKNOWN: SaleDecision = judgeSale({ cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1, same: null, predicted: null });

function detail(over: Partial<ProductDetail> = {}): ProductDetail {
  return {
    id: "supply:1",
    title: "테스트 상품",
    origin: "supply",
    quadrant: "band",
    supply: { no: "1", price: 1_000, moq: 1, shipFee: 0, shipBearer: "C", url: "https://domeggook.com/1" },
    sale: null,
    band: { samples: [1800, 1900, 2000, 2100, 2200].map((price, i) => ({ title: "테스트 상품", price, similarity: 0.95, link: `https://smartstore.naver.com/test/products/${i}`, reviewCount: 5 })), sampleN: 5, soldSamples: 5, low: 1_800, median: 2_000, high: 2_200, ratioMedian: 2 },
    competition: null,
    suggested: { price: 2_000, low: 1_900, high: 2_100, floor: 1_400, basis: "x", withinMarket: true, saleBasis: "predicted", margin: 400, marginRate: 0.2 },
    saleDecision: PREDICTED,
    overseas: [],
    margin: null,
    score: 70,
    grade: "B",
    action: "후보 비교",
    scored: { score: 70, blocked: null, components: [], evidence: { observed: 2, total: 4, coverage: 0.5 } },
    missing: [],
    supplyComparison: null,
    listing: null,
    operations: null,
    ...over,
  } as ProductDetail;
}

test("동일 상품이 확인되면 그 가격에 맞춘다 — 경쟁 상대가 정확히 그 값이다", () => {
  // 대표님 지침(2026-09-03): "동일상품 있으면 그거로 가고".
  const d = draftFrom(detail({
    sale: { source: "danawa_live", title: "같은 것", price: 7_920, url: "u", similarity: 0.95, basis: "image", confidence: "same", via: "live", ratio: 1.3, imageMatch: { distance: 1, verdict: "same", reason: null }, rating: 4.7, reviewCount: 312, mall: null, shippingFee: null, linkKind: "product", priceEvidence: "sold" },
    margin: { rate: 0.1, amount: 800, breakEven: 6_000, effectiveFeeRate: 0.1518 },
    suggested: null,
    saleDecision: SAME_SOLD,
  }), "수저통", AT)!;
  assert.equal(d.priceBasis, "confirmed");
  assert.equal(d.price.mid, 7_920);
  assert.equal(d.price.low, 7_920, "동일 상품이면 폭을 주지 않는다 — 그 값이 기준이다");
  assert.equal(d.evidence.matched?.basis, "image");
});

test("동일 상품이 없으면 비슷한 상품군 자리에 ±5% 로 건다", () => {
  // "이 상품이 1000원인데 비슷한 상품군이 2000원? 1900~2100원 사이로 잡고 판다"
  const d = draftFrom(detail(), "수저통", AT)!;
  assert.equal(d.priceBasis, "band");
  assert.deepEqual(d.price, { low: 1_900, mid: 2_000, high: 2_100, floor: 1_400 });
  assert.equal(d.supplyCost, 1_000);
  assert.equal(d.evidence.band?.median, 2_000);
});

test("SKU에서 초안·검수까지 무료배송 판매가와 공급 C 배송비를 한 번씩 적용한다", () => {
  const title = "브랜드X 스텐 수저통 물빠짐 홀더";
  const decision = judgeSale({ cost: 5000, shippingFee: 3000, shippingBearer: "C", minMarginRate: 0.1,
    same: { price: 10000, shippingFee: 3000, reviewCount: 10, label: title }, predicted: null });
  const d = draftFrom(detail({ title,
    supply: { no: "1", price: 5000, moq: 1, shipFee: 3000, shipBearer: "C", url: "https://domeggook.com/1" },
    sale: { source: "brightdata_naver", title, price: 10000, shippingFee: 3000, reviewCount: 10, rating: null,
      url: "https://smartstore.naver.com/test/products/1", similarity: 0.95, confidence: "same", basis: "title", via: "live", ratio: 2, imageMatch: null, mall: "판매몰", linkKind: "product", priceEvidence: "sold" },
    saleDecision: decision, margin: { rate: decision.margin!.marginRate, amount: decision.margin!.margin, breakEven: decision.margin!.breakEvenPrice, effectiveFeeRate: decision.margin!.effectiveFeeRate },
  }), "수저통", AT)!;
  assert.equal(d.price.mid, 13000);
  assert.equal(d.supplyCost, 8000);
  assert.equal(d.evidence.matched?.price, 10000, "원문 상품가 보존");
  const review = judgeDraftSale(d, { cost: d.supplyCost, costNote: null, shippingFee: 0, shippingBearer: "S" });
  assert.equal(review.price, 13000, "경쟁 배송비를 두 번 더해 16000원으로 계산하지 않는다");
  assert.equal(review.margin?.margin, decision.margin?.margin);
  const changedTitle = { ...d, title: "사람이 편집한 판매 제목" };
  assert.equal(judgeDraftSale(changedTitle, { cost: 8000, costNote: null, shippingFee: 0, shippingBearer: "S" }).price, 13000, "매칭은 보존된 공급 원제로 재검사");
});

test("옛 초안의 다른 모델·잘린 표본은 재검수에서 과대 마진으로 살아나지 않는다", () => {
  const base = draftFrom(detail(), "계산기", AT)!;
  const title = "[ABC0339] 공학용계산기 전자계산기 계산기 한국당일발송";
  const old = { ...base, title, priceBasis: "confirmed" as const, evidence: { ...base.evidence, sourceTitle: title,
    matched: { title: "카시오 공학용계산기 FX-991CW 전자계산기 본사직영 스토어", price: 39040, url: null, basis: "title" as const, priceEvidence: "sold" as const, reviewCount: 650 } } };
  const costs = { cost: 5900, costNote: null, shippingFee: 0, shippingBearer: "S" };
  assert.equal(judgeDraftSale(old, costs).margin, null);
  const truncated = { ...base, evidence: { ...base.evidence, band: { ...base.evidence.band!, sampleN: 12 } } };
  assert.equal(judgeDraftSale(truncated, costs).basis, "unknown");
});

test("시세를 못 봤으면 근거를 floor 로 적는다 — 약한 근거임을 숨기지 않는다", () => {
  const d = draftFrom(detail({
    band: null,
    suggested: { price: 1_400, low: 1_400, high: 1_500, floor: 1_400, basis: "하한만", withinMarket: false, saleBasis: "unknown", margin: 200, marginRate: 0.14 },
    saleDecision: UNKNOWN,
  }), "수저통", AT)!;
  assert.equal(d.priceBasis, "floor");
  assert.equal(d.evidence.band, null);
});

test("초안은 원가 분해와 만들 때의 판정을 함께 남긴다 — 검수·등록 화면이 같은 숫자를 다시 판다", () => {
  // 원가 분해 — 실질원가(supplyCost)는 원가 + 셀러 부담 배송비라 SKU 화면의 원가와 달라 보였다(실측 2026-09-24: 4,050 vs 7,050)
  const d = draftFrom(detail({ supply: { no: "1", price: 1_000, moq: 1, shipFee: 3_000, shipBearer: "P", url: "u" } }), "수저통", AT)!;
  assert.deepEqual(d.evidence.cost, { unit: 1_000, shipBorne: 3_000, shipFee: 3_000, shipBearer: "P" });
  assert.equal(d.supplyCost, 4_000);
  assert.deepEqual(d.evidence.judgement, {
    basis: "predicted",
    judgement: "추천",
    reason: PREDICTED.reason,
    minMarginPrice: PREDICTED.minMarginPrice,
  });
});

test("🔴 초안은 만들 때의 공급사 최소 재판매가를 남기고, 초안 판정(judgeDraftSale)이 그 값으로 재판매가 규칙을 다시 본다", () => {
  const ops = { model: "위탁" as const, moq: null, initialCapital: 0, inventory: 50, tiers: [], returnShippingFee: 0, stockRisk: "보통" as const };
  const bound = draftFrom(detail({ operations: { ...ops, resaleMinimum: 3_000 } }), "수저통", AT)!;
  assert.equal(bound.evidence.resaleMinimum, 3_000);
  assert.equal(draftFrom(detail({ operations: { ...ops, resaleMinimum: null } }), "수저통", AT)!.evidence.resaleMinimum, null);
  // 초안 판매가(예측 2,000원) < 재판매가 3,000원 → 최소마진은 넘어도 비추천
  const cost = { cost: 1_000, costNote: null, shippingFee: 0, shippingBearer: "C" };
  const recorded = judgeDraftSale(bound, cost);
  assert.equal(recorded.judgement, "비추천");
  assert.equal(recorded.reason, "예측가 2,000원 < 공급사 최소 재판매가 3,000원 — 그 값으로는 공급사 규정 위반입니다");
  // 호출자가 지금 도매꾹 값을 주면 그것이 앞선다(등록 준비) — null 은 "지금은 미설정"
  assert.equal(judgeDraftSale(bound, { ...cost, resaleMinimum: null }).judgement, "추천");
  assert.equal(judgeDraftSale(bound, { ...cost, resaleMinimum: 1_500 }).judgement, "추천");
});

test("살 곳이 없거나 원가가 0이면 초안을 만들지 않는다 — 팔 수 없는 것을 초안으로 남기지 않는다", () => {
  assert.equal(draftFrom(detail({ supply: null, supplyComparison: null }), "수저통", AT), null);
  assert.equal(draftFrom(detail({ supply: { no: "1", price: 0, moq: 1, shipFee: 0, shipBearer: "C", url: "u" } }), "수저통", AT), null);
});

test("🔴 재검증에 필요한 것을 함께 저장한다 — 초안만 읽고 다듬는 건 검수가 아니라 윤문이다", () => {
  const d = draftFrom(detail({
    competition: { sellerCount: 8, lowestTotal: 7_920, coupangLowest: 7_920, coupangListings: 1, offers: [], image: null, priceUsed: 7_920, priceSource: "쿠팡 게시가" },
  }), "수저통", AT)!;
  assert.equal(d.evidence.competition?.sellerCount, 8, "그때 경쟁이 몇 곳이었는지");
  assert.equal(d.evidence.collectedAt, AT().toISOString(), "언제 모은 근거인지");
  assert.ok(d.supplyUrl, "매입 원문 — 나중에 다시 열어 대조해야 한다");
});

test("더 싼 후보를 제안으로 남긴다 — 최선이 품절나거나 사람이 확인했을 때 쓴다", () => {
  const opt = (source: string, cost: number) => ({
    source: source as never, title: source, url: `https://${source}`, price: cost, landedCost: cost,
    costIsFloor: false, moq: null, initialCapital: null, rating: null, reviewCount: null, notes: [],
  });
  const best = opt("1688", 1_000);
  const d = draftFrom(detail({
    supplyComparison: { options: [best, opt("도매매", 1_500), opt("테무", 1_800)], best, bestReason: "x", excluded: [] },
  }), "수저통", AT)!;
  // 🔴 매입처는 실제 조회한 상품이다(확인 안 된 해외를 확정하지 않는다).
  //    여기서는 도매 매입가가 1,000원이므로 그보다 싼 후보만 제안으로 남는다.
  assert.equal(d.supplySource, "도매매");
  assert.equal(d.supplyCost, 1_000);
  assert.deepEqual(d.evidence.alternatives, [], "1,000원보다 싼 후보가 없으면 제안도 없다");

  // 더 싼 후보가 있으면 제안으로 나온다.
  const cheap = opt("1688", 400);
  const d2 = draftFrom(detail({
    supplyComparison: { options: [cheap, opt("도매매", 1_500)], best: cheap, bestReason: "x", excluded: [] },
  }), "수저통", AT)!;
  assert.deepEqual(d2.evidence.alternatives.map((a) => a.source), ["1688"]);
});

test("저장하고 되읽는다", () => {
  const database = db();
  const d = draftFrom(detail(), "수저통", AT)!;
  assert.equal(saveDraft(database, d).saved, true);
  const back = readDraft(database, d.id)!;
  assert.equal(back.title, d.title);
  assert.deepEqual(back.price, d.price);
  assert.equal(back.evidence.band?.median, 2_000, "근거가 JSON 왕복에서 살아남는다");
  assert.equal(back.status, "draft");
  database.close();
});

test("🔴 사람이 손댄 초안을 덮지 않는다 — 승인해 뒀는데 draft 로 되돌아가면 승인이 무의미하다", () => {
  const database = db();
  const d = draftFrom(detail(), "수저통", AT)!;
  saveDraft(database, d);
  recordReview(database, d.id, "approved", "확인함");

  const again = saveDraft(database, { ...d, price: { low: 1, mid: 1, high: 1, floor: 1 } });
  assert.equal(again.saved, false);
  assert.match(again.reason ?? "", /이미 approved/);
  assert.equal(readDraft(database, d.id)!.price.mid, 2_000, "덮이지 않았다");
  database.close();
});

test("상세페이지는 조각으로 저장한다 — 통짜면 한 줄 고치려고 전부 다시 만들어야 한다", () => {
  const database = db();
  const d = draftFrom(detail(), "수저통", AT)!;
  saveDraft(database, d);
  saveSections(database, d.id, [
    { kind: "hero", heading: "제목", body: "카피", from: "generated" },
    { kind: "spec", heading: "규격", body: "원문 그대로", from: "supply" },
  ]);
  const back = readDraft(database, d.id)!;
  assert.equal(back.sections?.length, 2);
  // 🔴 지어낸 문장과 원문에서 온 문장을 구별한다 — 검수 AI 가 대조 대상을 갈라야 한다.
  assert.equal(back.sections?.find((s) => s.kind === "spec")?.from, "supply");
  assert.equal(back.sections?.find((s) => s.kind === "hero")?.from, "generated");
  database.close();
});

test("검수 자동화가 집을 수 있게 상태별로 뽑힌다", () => {
  const database = db();
  const a = draftFrom(detail(), "수저통", AT)!;
  const b: ProductDraft = { ...a, id: "supply:2@2026-09-03", title: "다른 상품" };
  saveDraft(database, a);
  saveDraft(database, b);
  recordReview(database, b.id, "ai_reviewed", "가격 여전히 타당");

  assert.equal(listDrafts(database, "draft").length, 1);
  assert.equal(listDrafts(database, "ai_reviewed").length, 1);
  assert.equal(listDrafts(database).length, 2);
  assert.equal(readDraft(database, b.id)!.reviewNotes, "가격 여전히 타당", "사유 없이 상태만 바꾸지 않는다");
  database.close();
});

test("상품 등록 목록에는 자동 생성 draft·AI검수·승인 초안이 모두 보인다", () => {
  const database = db();
  const base = draftFrom(detail(), "수저통", AT)!;
  const drafts: ProductDraft[] = [
    base,
    { ...base, id: "supply:2@2026-09-03", title: "AI 검수 상품" },
    { ...base, id: "supply:3@2026-09-03", title: "승인 상품" },
    { ...base, id: "supply:4@2026-09-03", title: "등록 완료 상품" },
    { ...base, id: "supply:5@2026-09-03", title: "접은 상품" },
  ];
  for (const draft of drafts) saveDraft(database, draft);
  recordReview(database, drafts[1].id, "ai_reviewed", "AI 검수 완료");
  recordReview(database, drafts[2].id, "approved", "사람 승인");
  recordReview(database, drafts[3].id, "listed", "쿠팡 등록 완료");
  recordReview(database, drafts[4].id, "dropped", "접음");

  const visible = listRegistrationDrafts(database);
  assert.deepEqual(
    visible.map((d) => d.status).sort(),
    ["ai_reviewed", "approved", "draft"].sort(),
  );
  assert.ok(visible.some((d) => d.id === base.id), "자동 생성 직후 draft도 등록 페이지에서 보여야 한다");
  assert.ok(!visible.some((d) => d.status === "listed" || d.status === "dropped"), "완료/접음은 기본 등록 목록에서 뺀다");
  database.close();
});

test("🔴 확인 안 된 해외 후보를 매입처로 확정하지 않는다 — 같은 물건이라는 근거가 없다", () => {
  // 실사고(2026-09-03): 국내 도매 상품의 초안이 "알리바바 13,606원에 사서 32,700원에 판다"로
  // 나왔는데, 그 알리바바 상품이 이 상품이라는 근거가 없었다.
  // 해외 후보는 **키워드로 찾은 것**이라 상품군 시세이지 동일 상품가가 아니다.
  const opt = (source: string, cost: number) => ({
    source: source as never, title: source, url: `https://${source}`, price: cost, landedCost: cost,
    costIsFloor: false, moq: null, initialCapital: null, rating: null, reviewCount: null, notes: [],
  });
  const cheaper = opt("알리바바", 500);
  const d = draftFrom(detail({
    supply: { no: "1", price: 1_000, moq: 1, shipFee: 0, shipBearer: "C", url: "https://domeggook.com/1" },
    supplyComparison: { options: [cheaper, opt("도매매", 1_000)], best: cheaper, bestReason: "x", excluded: [] },
  }), "수저통", AT)!;

  assert.equal(d.supplySource, "도매매", "실제로 조회한 그 상품이 매입처다");
  assert.equal(d.supplyCost, 1_000, "확인 안 된 해외 원가를 쓰지 않는다");
  assert.equal(d.supplyUrl, "https://domeggook.com/1");
  // 더 싼 곳은 제안으로만 남는다 — 사람이 원문을 열어 같은 물건인지 봐야 한다.
  assert.deepEqual(d.evidence.alternatives.map((a) => a.source), ["알리바바"]);
});

test("무료배송 초안은 공급처 선불·착불 모두 판매자 배송 원가에 넣는다", () => {
  const 선불 = draftFrom(detail({ supply: { no: "1", price: 1_000, moq: 1, shipFee: 3_000, shipBearer: "P", url: "u" } }), "수저통", AT)!;
  assert.equal(선불.supplyCost, 4_000);
  const 착불 = draftFrom(detail({ supply: { no: "1", price: 1_000, moq: 1, shipFee: 3_000, shipBearer: "C", url: "u" } }), "수저통", AT)!;
  assert.equal(착불.supplyCost, 4_000);
  const 무료 = draftFrom(detail({ supply: { no: "1", price: 1_000, moq: 1, shipFee: 0, shipBearer: "S", url: "u" } }), "수저통", AT)!;
  assert.equal(무료.supplyCost, 1_000);
});

test("🔴 키워드 표본에 걸친 값을 'band' 라 부르지 않는다 — 대표님이 거부한 어림짐작이다", () => {
  // 실측(2026-09-03): "[홈앤비전]걸이형 타공 스텐 사각 수저통" 초안이 근거를 band 로 적었는데
  // evidence.band 는 null 이었다. 상품별 밴드가 아니라 키워드 표본에서 나온 값이었고,
  // 이름이 그 사실을 가리고 있어 검수도 사람도 값의 무게를 구별할 수 없었다.
  // 🔴 규칙 변경(2026-09-24): 키워드 전체 표본은 판매가 근거가 아니다 — productResolve 가 판매가 미상(saleBasis unknown)으로 낸다.
  //    새 초안은 pool 을 만들지 않고 floor(판매가 미상 · 최소마진가 임시값)로 적는다. pool 은 옛 초안 표기로만 남는다.
  const pool = draftFrom(detail({
    sale: null,
    band: null,
    suggested: { price: 9_000, low: 9_000, high: 9_900, floor: 9_000, basis: "판매가 미상", withinMarket: false, saleBasis: "unknown", margin: 900, marginRate: 0.1 },
    saleDecision: UNKNOWN,
  }), "수저통", AT)!;
  assert.equal(pool.priceBasis, "floor", "상품별 밴드가 없으면 band 가 아니다 — 판매가 미상");

  const band = draftFrom(detail({
    sale: null,
    band: { samples: [{ title: "비슷한 수저통", price: 11_000, similarity: 0.5, link: null }], low: 9_000, median: 11_000, high: 13_000, ratioMedian: 2, soldSamples: 0 },
    suggested: { price: 11_000, low: 10_450, high: 11_550, floor: 9_000, basis: "밴드 중앙값", withinMarket: true, saleBasis: "predicted", margin: 4_000, marginRate: 0.36 },
  }), "수저통", AT)!;
  assert.equal(band.priceBasis, "band");
  assert.equal(band.evidence.band?.median, 11_000, "band 면 근거가 함께 저장돼야 검수가 대조할 수 있다");

  // 시세를 못 봐서 최소 마진 하한만으로 낸 값 — suggested 는 있지만 시장 안에 못 든다.
  const floor = draftFrom(detail({
    sale: null,
    band: null,
    suggested: { price: 1_400, low: 1_400, high: 1_400, floor: 1_400, basis: "최소 마진 하한", withinMarket: false, saleBasis: "unknown", margin: 400, marginRate: 0.28 },
    saleDecision: UNKNOWN,
  }), "수저통", AT)!;
  assert.equal(floor.priceBasis, "floor");

  // suggested 자체가 없으면 초안이 성립하지 않는다 — 팔 값을 모르는데 등록할 수는 없다.
  assert.equal(draftFrom(detail({ sale: null, band: null, suggested: null, saleDecision: UNKNOWN }), "수저통", AT), null);
});

test("🔴 판매 흔적 없는 동일상품가(리뷰 0 등록가)를 확정가로 쓰지 않는다 — 도매매 24218943 모양", () => {
  // 실측(2026-09-26): 동일상품 10,200원 리뷰 0 · 판매 흔적 있는 같은 종류 6건 1,580~4,180원(중앙 2,250).
  //    옛 규칙은 10,200원을 확정가(confirmed)로 초안에 적었다 — 아무도 안 산 값이다.
  const listed = { source: "brightdata_naver", title: "같은 물건", price: 10_200, url: "https://smartstore.naver.com/main/products/1", similarity: 0.9, basis: "title" as const, confidence: "same" as const, via: "live" as const, ratio: 3.4, imageMatch: null, rating: null, reviewCount: 0, mall: "어느몰", shippingFee: 3_000, linkKind: "product" as const, priceEvidence: "listed" as const };
  const prices = [1_580, 1_900, 2_100, 2_400, 3_300, 4_180];
  const samples = prices.map((price, i) => ({ title: `같은 종류 ${i}`, price, similarity: 0.6, link: `https://smartstore.naver.com/main/products/${i + 10}`, reviewCount: 5 + i, mall: `몰${i}`, shippingFee: i % 2 ? 0 : 3_000, linkKind: "product" as const }));
  const decision = judgeSale({
    cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1,
    same: { price: 10_200, label: "brightdata_naver 같은 물건", reviewCount: 0, shippingFee: 3_000 },
    predicted: { price: 2_250, sampleN: 6, soldN: 6, samples: samples.slice(0, 3), label: "같은 종류 상품 6건 중앙값 2,250원" },
  });
  assert.equal(decision.basis, "predicted");
  assert.ok(decision.basisLabel.includes("판매 흔적 없음(리뷰 0건) — 등록가일 뿐"), decision.basisLabel);
  const d = draftFrom(detail({
    quadrant: "confirmed",
    title: "같은 물건",
    sale: listed,
    margin: { rate: 0.8, amount: 8_000, breakEven: 1_500, effectiveFeeRate: 0.15 },
    band: { samples, sampleN: 6, low: 1_580, median: 2_250, high: 4_180, ratioMedian: 2.2, soldSamples: 6 },
    suggested: { price: 2_250, low: 2_200, high: 2_400, floor: 1_400, basis: "판매가 예측", withinMarket: true, saleBasis: "predicted", margin: 500, marginRate: 0.22 },
    saleDecision: decision,
  }), "수저통", AT)!;
  assert.equal(d.priceBasis, "band", "판매 흔적 있는 같은 종류 예측으로 간다");
  assert.equal(d.price.mid, 2_250);
  assert.equal(d.marginRate, 0.22, "마진율도 예측가 기준 — 등록가 마진(0.8)을 싣지 않는다");
  // 근거는 그대로 남긴다 — 판매처·배송비·링크·리뷰 수와 실제 표본 수
  assert.deepEqual(d.evidence.matched, { title: "같은 물건", price: 10_200, url: "https://smartstore.naver.com/main/products/1", basis: "title", priceEvidence: "listed", reviewCount: 0, mall: "어느몰", shippingFee: 3_000, linkKind: "product" });
  assert.equal(d.evidence.band?.sampleN, 6);
  assert.deepEqual(d.evidence.band?.samples[0], { title: "같은 종류 0", price: 1_580, mall: "몰0", shippingFee: 3_000, url: "https://smartstore.naver.com/main/products/10", linkKind: "product", reviewCount: 5 });
  // 초안 판정을 다시 돌려도 같은 결론 — band 초안은 판매가 예측
  assert.equal(judgeDraftSale(d, { cost: 1_000, costNote: null, shippingFee: 0, shippingBearer: "C" }).basis, "predicted");

  // 같은 종류 표본에도 판매 흔적이 없으면 판매가를 모른다 — 짝 없는 판매가 미상과 같이 최소마진가 임시 기입(floor) 초안
  const held = judgeSale({
    cost: 1_000, shippingFee: 0, shippingBearer: "C", minMarginRate: 0.1,
    same: { price: 10_200, label: "brightdata_naver 같은 물건", reviewCount: 0 },
    predicted: { price: 2_250, sampleN: 6, soldN: 0, samples: [], label: "같은 종류 상품 6건 중앙값 2,250원" },
  });
  assert.equal(held.judgement, "판단 보류");
  assert.ok(held.reason.startsWith("판매 흔적 없음 — 동일상품가는 등록가일 뿐 — 판단 보류"), held.reason);
  const floorDraft = draftFrom(detail({
    quadrant: "confirmed",
    title: "같은 물건",
    sale: listed,
    suggested: { price: 1_338, low: 1_338, high: 1_500, floor: 1_338, basis: "판매가 미상 — 동일상품 등록가는 판매 흔적 없음(리뷰 0건)이고 …", withinMarket: false, saleBasis: "unknown", margin: 135, marginRate: 0.1 },
    saleDecision: held,
  }), "수저통", AT)!;
  assert.equal(floorDraft.priceBasis, "floor");
  assert.equal(floorDraft.price.mid, 1_338);
  assert.equal(floorDraft.evidence.matched?.priceEvidence, "listed");
  // 검수 화면 판정(judgeDraftSale)도 짝이 등록가일 뿐이라는 사유를 낸다 — 판매가는 미상(짝 가격으로 바꾸지 않는다)
  const again = judgeDraftSale(floorDraft, { cost: 1_000, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.deepEqual([again.basis, again.price], ["unknown", null]);
  assert.ok(again.reason.startsWith("판매 흔적 없음 — 동일상품가는 등록가일 뿐"), again.reason);
});

test("🔴 옛 confirmed 초안의 리뷰 0 동일상품가는 초안 판정에서 판단 보류로 다시 판다", () => {
  const base = draftFrom(detail(), "수저통", AT)!;
  const old: ProductDraft = {
    ...base,
    priceBasis: "confirmed",
    price: { low: 10_200, mid: 10_200, high: 10_200, floor: 1_400 },
    evidence: { ...base.evidence, matched: { title: base.title, price: 10_200, url: null, basis: "title", priceEvidence: "listed", reviewCount: 0 } },
  };
  const again = judgeDraftSale(old, { cost: 1_000, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.equal(again.basis, "unknown");
  assert.equal(again.judgement, "판단 보류");
  const sold = judgeDraftSale({ ...old, evidence: { ...old.evidence, matched: { ...old.evidence.matched!, priceEvidence: "sold", reviewCount: 12 } } }, { cost: 1_000, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.equal(sold.basis, "same");
  assert.equal(sold.judgement, "추천");
});

test("🔴 초안은 자기를 찾은 키워드를 기억한다 — 제목을 넣으면 표본을 되찾을 수 없다", () => {
  // 실측(2026-09-03): keyword 자리에 detail.title 이 들어가 있었다. 그래서 검수가
  // readMarketItems(db, keyword) 로 키워드 표본을 다시 못 찾았고("시세를 다시 찾지 못했습니다"),
  // 시장 재검색의 앵커도 상품 제목이 되어 사다리가 헛돌았다.
  // 초안은 "키워드 표본으로 낸 값"이라 적어 놓고 그 표본을 되찾을 수 없는 상태였다.
  const d = draftFrom(detail({ title: "[홈앤비전]걸이형 타공 스텐 사각 수저통" }), "수저통", AT)!;
  assert.equal(d.keyword, "수저통");
  assert.notEqual(d.keyword, d.title);
});
