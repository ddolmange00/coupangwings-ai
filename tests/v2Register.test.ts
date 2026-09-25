import assert from "node:assert/strict";
import test from "node:test";
import { certOptions, parseRegister, rejection, reshapePrepare } from "../app/api/v2/_lib/register.ts";

/** #33·#35 어댑터 — 옛 등록 라우트 응답 ↔ v2 계약. 게이트 판단은 옛 라우트가 하고 여기서는 모양만 바꾼다. */

test("인증 유형 — NOT_REQUIRED·빈 값은 빼고 이름·필수 여부를 라벨로", () => {
  assert.deepEqual(
    certOptions([{ certificationType: "NOT_REQUIRED" }, { certificationType: "KC_SAFE", name: "안전인증", required: "MANDATORY" }, null, { name: "x" }]),
    [{ value: "KC_SAFE", label: "안전인증 · MANDATORY" }],
  );
});

const DRAFT = {
  supplySource: "도매꾹" as const,
  priceBasis: "band" as const,
  price: { low: 11_400, mid: 12_000, high: 12_600, floor: 9_000 },
  evidence: {
    matched: null,
    band: { low: 10_000, median: 12_000, high: 14_000, sampleN: 5, soldSamples: 2, samples: [{ title: "비슷한 수저통", price: 12_000 }] },
    competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-09-24T00:00:00.000Z",
  },
};

test("등록 재료 — 원가는 옛 prepare 가 purchaseCost 로 낸 값 그대로, 필수옵션 힌트를 붙인다", () => {
  const p = reshapePrepare("dome:3@x", {
    no: "3", market: "dome", title: "수저통", categoryCode: "7890", predictedCategory: { id: "7890", name: "수저통" }, categoryPredictionError: null,
    draft: { id: "dome:3@x", price: { mid: 12000 } },
    source: { costPrice: 4200, costNote: "사입(도매꾹) 상세 공급가 · 최소 주문 1개 기준 개당 4,200원", priceSupply: 5000, priceDome: 4200, resaleMinimum: 0, shippingFee: 3000, shippingBearer: "P", inventory: 40, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: ["주방"] },
    vision: { spec: { modelNo: "K-3", madeIn: "중국", extra: { a: "b" }, brand: " " } },
    meta: { mandatoryAttributes: [{ attributeTypeName: "색상", exposureStandard: "EXPOSED", basicUnit: "없음" }, { attributeTypeName: "수량", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스"] }], noticeGroups: ["주방용품"], certifications: [] },
    margin: null,
    blockers: ["도매꾹 재고 0"],
  }, DRAFT);
  assert.equal(p.source.costPrice, 4200);
  assert.match(p.source.costNote ?? "", /최소 주문 1개/);
  assert.equal(p.sellPrice, 12000);
  // 판정 — 지금 원가(4,200 + 선불 배송 3,000)·사입 최소마진 15%로 초안 판매가(예측 12,000원)를 다시 판다
  assert.equal(p.sale.basis, "predicted");
  assert.equal(p.sale.judgement, "추천");
  assert.equal(p.sale.minMarginPrice, 10_313, "⌈(4,200 + 3,000) ÷ (1 − 0.1518 − 0.15)⌉");
  assert.equal(p.sale.resaleMinimum, null, "재판매가 0 = 미설정 → null");
  assert.deepEqual(p.spec, { modelNo: "K-3", madeIn: "중국" }, "빈 칸·extra 는 싣지 않는다");
  assert.deepEqual(p.meta?.mandatoryAttributes, [
    { name: "색상", hint: "EXPOSED · 단위 없음", dataType: null, basicUnit: null, usableUnits: [], inputValues: [] },
    { name: "수량", hint: "NUMBER · 단위 개", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스"], inputValues: [] },
  ], "단위 규격을 화면에 넘긴다 — 쿠팡 '없음'은 null");
  assert.equal(p.sale.minMarginRate, 0.15, "사입 최소마진");
  assert.deepEqual([p.source.priceSupply, p.source.priceDome, p.source.domeMoq], [5000, 4200, null], "원가 내역 — 최소 주문 수량을 모르면 null");
  assert.deepEqual(p.blockers, ["도매꾹 재고 0"]);
});

test("등록 재료 — 원가 미확인이면 판단 보류, 옛 키워드 표본가(pool) 초안은 판매가 미상으로 말한다", () => {
  const legacy = {
    no: "3", market: "dome" as const, title: "수저통", categoryCode: "7890", predictedCategory: null, categoryPredictionError: null,
    draft: { id: "dome:3@x", price: { mid: 12000 } },
    source: { costPrice: 0, costNote: "원가 미확인 — 사입(도매꾹) 구매 단위가 10개입니다(개당가×단위 여부 미확인)", priceSupply: 0, priceDome: 400, resaleMinimum: 0, shippingFee: 0, shippingBearer: "C", inventory: 40, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: ["주방"] },
    vision: { error: "없음" }, meta: null, margin: null, blockers: [],
  };
  const unknownCost = reshapePrepare("dome:3@x", legacy, DRAFT);
  assert.equal(unknownCost.source.costPrice, 0);
  assert.equal(unknownCost.sale.judgement, "판단 보류");
  assert.match(unknownCost.sale.reason, /구매 단위가 10개/);
  assert.equal(unknownCost.sale.minMarginPrice, null);
  const pool = reshapePrepare("dome:3@x", { ...legacy, source: { ...legacy.source, costPrice: 4200, costNote: null } }, { ...DRAFT, priceBasis: "pool" });
  assert.equal(pool.sale.basis, "unknown");
  assert.equal(pool.sale.judgement, "판단 보류");
  assert.match(pool.sale.basisLabel, /판매가 미상 — 초안 가격은 판매가 근거가 아닙니다/);
});

test("🔴 등록 재료 — 초안 판매가(예측 12,000원)가 지금 공급사 최소 재판매가 아래면 비추천 + 사유, 재판매가를 계약에 싣는다", () => {
  const legacy = {
    no: "3", market: "dome" as const, title: "수저통", categoryCode: "7890", predictedCategory: null, categoryPredictionError: null,
    draft: { id: "dome:3@x", price: { mid: 12000 } },
    source: { costPrice: 4200, costNote: null, priceSupply: 5000, priceDome: 4200, resaleMinimum: 15_000, shippingFee: 3000, shippingBearer: "P", inventory: 40, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: ["주방"] },
    vision: { error: "없음" }, meta: null, margin: null, blockers: [],
  };
  const p = reshapePrepare("dome:3@x", legacy, DRAFT);
  assert.equal(p.sale.resaleMinimum, 15_000);
  assert.equal(p.sale.judgement, "비추천", "최소마진가(10,313원)는 넘지만 공급사 규정 아래");
  assert.equal(p.sale.reason, "예측가 12,000원 < 공급사 최소 재판매가 15,000원 — 그 값으로는 공급사 규정 위반입니다");
  assert.equal(p.sale.minMarginPrice, 10_313, "문턱은 그대로 보인다");
  // 지금 도매꾹 값이 초안 기록보다 앞선다 — 초안에 재판매가가 없어도(옛 초안) 등록 준비는 지금 값으로 판다
  assert.equal(reshapePrepare("dome:3@x", { ...legacy, source: { ...legacy.source, resaleMinimum: 12_000 } }, DRAFT).sale.judgement, "추천");
});

test("등록 본문 — 초안 id·카테고리·판매가·고시·승인요청 여부가 없으면 사유", () => {
  const good = { draftId: "a", categoryCode: "7890", sellPrice: 12000, noticeGroup: "주방용품", certificationType: "", requestApproval: false, spec: { modelNo: "K" }, attributes: [{ attributeTypeName: "색상", attributeValueName: "흰색" }] };
  const r = parseRegister(good);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.req.categoryCode, 7890);
    assert.equal(r.req.certificationType, "NOT_REQUIRED");
  }
  assert.equal(parseRegister({ ...good, draftId: "" }).ok, false);
  assert.equal(parseRegister({ ...good, sellPrice: 0 }).ok, false);
  assert.equal(parseRegister({ ...good, requestApproval: "yes" }).ok, false);
  assert.equal(parseRegister({ ...good, attributes: [{ attributeTypeName: 1 }] }).ok, false);
});

test("거절 결과 — 사유 원문·막힌 칸·보낸 본문을 그대로", () => {
  assert.deepEqual(rejection(400, { error: "원산지를 반드시 입력해야 합니다", field: "madeIn" }), { created: false, reason: "원산지를 반드시 입력해야 합니다", field: "madeIn", missing: [], payload: null, httpStatus: 400 });
  const r = rejection(502, { error: "쿠팡 400", payload: { a: 1 } });
  assert.deepEqual(r.payload, { a: 1 });
  assert.match(rejection(500, {}).reason, /HTTP 500/);
});
