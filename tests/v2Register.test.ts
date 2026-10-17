import assert from "node:assert/strict";
import test from "node:test";
import { certOptions, parseRegister, rejection, reshapePrepare } from "../app/api/v2/_lib/register.ts";
import { certificationProblem, noticeProblems, noticeSuggestion } from "../ui/src/lib/api/contract/productNotices.ts";

/** #33·#35 어댑터 — 옛 등록 라우트 응답 ↔ v2 계약. 게이트 판단은 옛 라우트가 하고 여기서는 모양만 바꾼다. */

test("인증 유형 — NOT_REQUIRED·빈 값은 빼고 이름·필수 여부를 라벨로", () => {
  assert.deepEqual(
    certOptions([{ certificationType: "NOT_REQUIRED" }, { certificationType: "KC_SAFE", name: "안전인증", required: "MANDATORY", dataType: "CODE" }, null, { name: "x" }]),
    [{ value: "KC_SAFE", label: "안전인증 · MANDATORY", dataType: "CODE", required: "MANDATORY" }],
  );
});

test("고시 필수값은 메타를 따르고, 상세 참조는 실제 선택 사진을 근거로 확인해야 한다", () => {
  const category = { name: "기타", fields: [{ name: "사용기한", required: true }, { name: "재질", required: false }] };
  assert.deepEqual(noticeProblems(category, [], []), ["필수 고시 누락: 사용기한"]);
  assert.deepEqual(noticeProblems(category, [{ name: "사용기한", content: "2028년 10월까지" }], []), []);
  assert.match(noticeProblems(category, [{ name: "사용기한", content: "상세페이지 참조" }], ["a.jpg"])[0] ?? "", /상세사진/);
  assert.match(noticeProblems(category, [{ name: "사용기한", content: "상세페이지 참조", referenceImage: "removed.jpg" }], ["a.jpg"])[0] ?? "", /상세사진/);
  assert.deepEqual(noticeProblems(category, [{ name: "사용기한", content: "상세페이지 참조", referenceImage: "a.jpg" }], ["a.jpg"]), []);
  assert.match(noticeProblems(category, [{ name: "옛 카테고리 항목", content: "x" }], [])[0] ?? "", /없는 항목/);
  const input = { title: "보관통", spec: { modelNo: "A1", madeIn: "중국", size: "별도 표기" }, certification: "인증대상 아님" };
  assert.equal(noticeSuggestion("품명 및 모델명", input), "보관통 (모델명 A1)");
  assert.equal(noticeSuggestion("사용기한", input), "", "알 수 없는 값을 상세 참조로 자동 채우지 않는다");
  assert.equal(noticeSuggestion("크기", input), "", "사양의 근거 없는 참조 문구도 자동 채우지 않는다");
});

test("인증 메타 CODE는 번호 필수, NONE은 번호 없이 허용, 미확인 유형은 차단", () => {
  const choices = certOptions([{ certificationType: "A", dataType: "CODE" }, { certificationType: "B", dataType: "NONE" }, { certificationType: "C" }]);
  assert.match(certificationProblem("A", "", choices) ?? "", /실제 인증번호/);
  assert.equal(certificationProblem("A", "R-123", choices), null);
  assert.equal(certificationProblem("B", "", choices), null);
  assert.match(certificationProblem("C", "R-123", choices) ?? "", /확인하지 못했/);
  assert.match(certificationProblem("UNKNOWN", "R-123", choices) ?? "", /허용하지 않는/);
});

const DRAFT = {
  title: "모벵스턴 스텐 수저통 원형", keyword: "수저통",
  supplySource: "도매꾹" as const,
  priceBasis: "band" as const,
  price: { low: 11_400, mid: 12_000, high: 12_600, floor: 9_000 },
  evidence: {
    matched: null,
    band: { low: 10_000, median: 12_000, high: 14_000, sampleN: 5, soldSamples: 2,
      samples: [10_000, 11_000, 12_000, 13_000, 14_000].map((price, i) => ({ title: "스텐 수저통 원형", price, mall: `판매처${i}`, reviewCount: i < 2 ? 5 : 0 })) },
    competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-09-24T00:00:00.000Z",
  },
};

/** 시장 근거 재료 — 이 파일의 등록 재료 시험은 두 시장 상세 조회 실패(사유)로 둔다(시장 근거 조립은 tests/marketEvidence.test.ts) */
const MARKET = {
  got: { supply: { ok: false as const, reason: "도매꾹 위탁 상세 조회 실패 — 시험" }, dome: { ok: false as const, reason: "도매꾹 사입 상세 조회 실패 — 시험" } },
  outboundShippingFee: 3_000,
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
    options: null, optionsError: null,
  }, DRAFT, MARKET);
  assert.equal(p.source.costPrice, 4200);
  assert.match(p.source.costNote ?? "", /최소 주문 1개/);
  assert.equal(p.sellPrice, 12000);
  // 판정 — 지금 원가(4,200 + 선불 배송 3,000)·사입 최소마진 15%로 초안 판매가(12,000원)를 다시 판다
  assert.equal(p.sale.basis, "predicted");
  assert.equal(p.sale.judgement, "추천");
  assert.equal(p.sale.minMarginPrice, 9_863, "⌈(4,200 + 3,000) ÷ (1 − 0.12 − 0.15)⌉");
  assert.equal(p.sale.resaleMinimum, null, "재판매가 0 = 미설정 → null");
  assert.deepEqual(p.spec, { modelNo: "K-3", madeIn: "중국" }, "빈 칸·extra 는 싣지 않는다");
  assert.deepEqual(p.meta?.mandatoryAttributes, [
    { name: "색상", hint: "EXPOSED · 단위 없음", dataType: null, basicUnit: null, usableUnits: [], inputValues: [] },
    { name: "수량", hint: "NUMBER · 단위 개", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스"], inputValues: [] },
  ], "단위 규격을 화면에 넘긴다 — 쿠팡 '없음'은 null");
  assert.equal(p.sale.minMarginRate, 0.15, "사입 최소마진");
  assert.deepEqual([p.source.priceSupply, p.source.priceDome, p.source.domeMoq], [5000, 4200, null], "원가 내역 — 최소 주문 수량을 모르면 null");
  assert.deepEqual(p.blockers, ["도매꾹 재고 0"]);
  // 시장 근거 — 판정은 sale 과 같은 결정 · 두 시장 조회 실패는 칸마다 사유(0 으로 메우지 않는다)
  assert.equal(p.marketEvidence.sale.judgement, p.sale.judgement);
  assert.equal(p.marketEvidence.sale.basisLabel, p.sale.basisLabel);
  assert.equal(p.marketEvidence.sale.myPrice, 12_000);
  assert.deepEqual([p.marketEvidence.supply?.supply.available, p.marketEvidence.supply?.supply.reason, p.marketEvidence.supply?.supply.unitPrice], [false, "도매꾹 위탁 상세 조회 실패 — 시험", null]);
  assert.equal(p.marketEvidence.supply?.dome.current, true, "초안 매입 시장 = 사입");
  assert.match(p.marketEvidence.supply?.bundles.dome[0]?.note ?? "", /사입 상세 조회 실패/);
  assert.equal(p.marketEvidence.sellers.length, 5, "재검증에 쓴 전체 표본 5건");
  assert.deepEqual(p.marketEvidence.sellers[0]?.unrecorded, ["shippingFee"], "저장되지 않은 배송비는 기록 없음");
});

test("등록 재료 — 원가 미확인이면 판단 보류, 옛 키워드 표본가(pool) 초안은 판매가 미상, 리뷰 0 동일상품 초안은 동일상품 기준으로 말한다", () => {
  const legacy = {
    no: "3", market: "dome" as const, title: "수저통", categoryCode: "7890", predictedCategory: null, categoryPredictionError: null,
    draft: { id: "dome:3@x", price: { mid: 12000 } },
    source: { costPrice: 0, costNote: "원가 미확인 — 사입(도매꾹) 구매 단위가 10개입니다(개당가×단위 여부 미확인)", priceSupply: 0, priceDome: 400, resaleMinimum: 0, shippingFee: 0, shippingBearer: "C", inventory: 40, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: ["주방"] },
    vision: { error: "없음" }, meta: null, margin: null, blockers: [],
    options: null, optionsError: null,
  };
  const unknownCost = reshapePrepare("dome:3@x", legacy, DRAFT, MARKET);
  assert.equal(unknownCost.source.costPrice, 0);
  assert.equal(unknownCost.sale.judgement, "판단 보류");
  assert.match(unknownCost.sale.reason, /구매 단위가 10개/);
  assert.equal(unknownCost.sale.minMarginPrice, null);
  const pool = reshapePrepare("dome:3@x", { ...legacy, source: { ...legacy.source, costPrice: 4200, costNote: null } }, { ...DRAFT, priceBasis: "pool" }, MARKET);
  assert.equal(pool.sale.basis, "unknown");
  assert.equal(pool.sale.judgement, "판단 보류");
  assert.match(pool.sale.basisLabel, /판매가 미상 — 초안 가격은 판매가 근거가 아닙니다\(옛 키워드 표본가\)/);
  // 🔴 옛 confirmed 초안의 리뷰 0 동일상품가 — 판매 흔적 규칙 폐기(대표님 2026-10-18): 동일상품이 기준이고 리뷰 0 은 문구로만 남는다.
  //    초안 가격이 임시값·표본가가 아니므로 judgeSale 의 근거 문구를 그대로(덮지 않는다)
  const listed = reshapePrepare("dome:3@x", { ...legacy, source: { ...legacy.source, costPrice: 4200, costNote: null } }, {
    ...DRAFT,
    priceBasis: "confirmed",
    evidence: { ...DRAFT.evidence, band: null, matched: { title: "모벵스턴 스텐 수저통 원형", price: 12_000, url: null, basis: "title", priceEvidence: "listed", reviewCount: 0 } },
  }, MARKET);
  assert.equal(listed.sale.basis, "same");
  assert.equal(listed.sale.judgement, "추천");
  assert.match(listed.sale.basisLabel, /^동일상품 최저가 · .*모벵스턴 스텐 수저통 원형.* · 리뷰 0건\(그래도 같은 물건이 이 값에 걸려 있다\)$/);
  assert.equal(listed.marketEvidence.sale.basisLabel, listed.sale.basisLabel, "시장 근거 패널도 같은 문구");
});

test("🔴 등록 재료 — 초안 판매가(예측 12,000원)가 지금 공급사 최소 재판매가 아래면 비추천 + 사유, 재판매가를 계약에 싣는다", () => {
  const legacy = {
    no: "3", market: "dome" as const, title: "수저통", categoryCode: "7890", predictedCategory: null, categoryPredictionError: null,
    draft: { id: "dome:3@x", price: { mid: 12000 } },
    source: { costPrice: 4200, costNote: null, priceSupply: 5000, priceDome: 4200, resaleMinimum: 15_000, shippingFee: 3000, shippingBearer: "P", inventory: 40, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: ["주방"] },
    vision: { error: "없음" }, meta: null, margin: null, blockers: [],
    options: null, optionsError: null,
  };
  const p = reshapePrepare("dome:3@x", legacy, DRAFT, MARKET);
  assert.equal(p.sale.resaleMinimum, 15_000);
  assert.equal(p.sale.judgement, "비추천", "최소마진가(9,863원)는 넘지만 공급사 규정 아래");
  assert.equal(p.sale.reason, "같은 종류 시세 평균 12,000원 < 공급사 최소 재판매가 15,000원 — 그 값으로는 공급사 규정 위반입니다");
  assert.equal(p.sale.minMarginPrice, 9_863, "문턱은 그대로 보인다");
  // 지금 도매꾹 값이 초안 기록보다 앞선다 — 초안에 재판매가가 없어도(옛 초안) 등록 준비는 지금 값으로 판다
  assert.equal(reshapePrepare("dome:3@x", { ...legacy, source: { ...legacy.source, resaleMinimum: 12_000 } }, DRAFT, MARKET).sale.judgement, "추천");
});

test("등록 본문 — 초안 id·카테고리·판매가·고시·승인요청 여부가 없으면 사유", () => {
  const good = { draftId: "a", previewDigest: "a".repeat(64), notices: [], categoryCode: "7890", sellPrice: 12000, noticeGroup: "주방용품", certificationType: "", requestApproval: false, spec: { modelNo: "K" }, attributes: [{ attributeTypeName: "색상", attributeValueName: "흰색" }], title: "스테인리스 수저통" };
  const r = parseRegister(good);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.req.categoryCode, 7890);
    assert.equal(r.req.certificationType, "NOT_REQUIRED");
    // 확인 표시는 안 보내면 "확인 안 함"이다 — create 가 확인 대상이 있으면 거절한다
    assert.deepEqual([r.req.legalAck, r.req.certExemptReason, r.req.claimAck], [[], "", false]);
  }
  assert.equal(parseRegister({ ...good, title: " " }).ok, false, "상품명은 화면이 늘 보낸다");
  assert.equal(parseRegister({ ...good, previewDigest: undefined }).ok, false, "현재 미리보기를 확인한 요청만 등록한다");
  assert.equal(parseRegister({ ...good, previewDigest: "old" }).ok, false, "지문 형식이 잘못된 요청을 거절한다");
  assert.equal(parseRegister({ ...good, notices: undefined }).ok, false, "화면에서 확인한 고시가 없는 요청을 거절한다");
  assert.equal(parseRegister({ ...good, notices: [{ name: "a", content: 1 }] }).ok, false);
  assert.equal(parseRegister({ ...good, legalAck: "cert-living" }).ok, false);
  assert.equal(parseRegister({ ...good, claimAck: "yes" }).ok, false);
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

test("등록 재료 — 매입처 옵션·옵션 원본 오류를 그대로 옮긴다(거르지 않는다 — 판매 가능·숨김·재고는 create 가 다시 본다)", () => {
  const options = {
    sets: [{ name: "컬러", values: ["네이비", "블랙"] }],
    items: [
      { key: "00", values: ["네이비"], label: "네이비", addPrice: 0, stock: 0, sellable: true, hidden: false },
      { key: "01", values: ["블랙"], label: "블랙", addPrice: 500, stock: 10, sellable: true, hidden: true },
    ],
  };
  const legacy = {
    no: "3", market: "supply" as const, title: "티셔츠", categoryCode: "7890", predictedCategory: null, categoryPredictionError: null,
    draft: { id: "supply:3@x", price: { mid: 12000 } },
    source: { costPrice: 4200, costNote: null, priceSupply: 4200, priceDome: 0, resaleMinimum: 0, shippingFee: 3000, shippingBearer: "P", inventory: 10, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: [] },
    vision: { error: "없음" }, meta: null, margin: null, blockers: [],
    options, optionsError: null,
  };
  const p = reshapePrepare("supply:3@x", legacy, DRAFT, MARKET);
  assert.deepEqual(p.options, options);
  assert.equal(p.optionsError, null);
  const broken = reshapePrepare("supply:3@x", { ...legacy, options: null, optionsError: "매입처 옵션(selectOpt)을 읽지 못했습니다 — JSON 형식 오류" }, DRAFT, MARKET);
  assert.equal(broken.options, null);
  assert.match(broken.optionsError ?? "", /JSON 형식 오류/);
});

test("🔴 등록 본문 options — 1~200개·키 글자·판매가 정수·키 중복 금지·setAttributes 비지 않은 글자 배열", () => {
  const good = { draftId: "a", previewDigest: "a".repeat(64), notices: [], categoryCode: 7890, sellPrice: 12000, noticeGroup: "의류", certificationType: "", requestApproval: false, spec: {}, attributes: [], title: "남성 반팔 티셔츠" };
  const opt = { items: [{ key: "00_00", label: "네이비/95", sellPrice: 12000 }, { key: "00_01", label: "네이비/100", sellPrice: 13000 }], setAttributes: ["색상", " 사이즈 "] };
  const r = parseRegister({ ...good, options: opt });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.req.options, { items: opt.items, setAttributes: ["색상", "사이즈"] });
  const none = parseRegister(good);
  assert.ok(none.ok && none.req.options === undefined, "options 가 없으면 아이템 1개 옛 방식");
  const bad = (options: unknown) => parseRegister({ ...good, options });
  assert.equal(bad(null).ok, false);
  assert.equal(bad({ ...opt, items: [] }).ok, false, "빈 옵션");
  assert.equal(bad({ ...opt, items: Array.from({ length: 201 }, (_, i) => ({ key: String(i), sellPrice: 1000 })) }).ok, false, "쿠팡 아이템 최대 200개");
  assert.equal(bad({ ...opt, items: [{ key: "", sellPrice: 1000 }] }).ok, false);
  assert.equal(bad({ ...opt, items: [{ key: "00", sellPrice: 1000.5 }] }).ok, false);
  assert.equal(bad({ ...opt, items: [{ key: "00", sellPrice: 0 }] }).ok, false);
  assert.equal(bad({ ...opt, items: [{ key: "00", sellPrice: 100_000_001 }] }).ok, false);
  const dup = bad({ ...opt, items: [{ key: "00", label: "a", sellPrice: 1000 }, { key: "00", label: "a", sellPrice: 2000 }] });
  assert.equal(bad({ ...opt, items: [{ key: "00", sellPrice: 1000 }] }).ok, false, "label(고를 때 본 조합 이름)이 없으면 서버가 대조할 수 없다");
  assert.equal(dup.ok, false);
  assert.match(dup.ok ? "" : dup.reason, /두 번/);
  assert.equal(bad({ ...opt, setAttributes: [] }).ok, false);
  assert.equal(bad({ ...opt, setAttributes: ["색상", " "] }).ok, false);
  assert.equal(bad({ ...opt, setAttributes: "색상" }).ok, false);
});

test("등록 본문 — 묶음: 옵션 상품은 options.items[].units(같은 키를 개수별로), 옵션 없는 상품은 bundles", () => {
  const base = { draftId: "a", previewDigest: "a".repeat(64), notices: [], categoryCode: 7890, sellPrice: 6900, noticeGroup: "기타 재화", certificationType: "", requestApproval: false, spec: {}, attributes: [], title: "A4 클립보드" };
  const withOpt = parseRegister({ ...base, options: { items: [{ key: "01", label: "화이트", sellPrice: 6900, units: 1 }, { key: "01", label: "화이트", sellPrice: 10800, units: 2 }], setAttributes: ["색상"] } });
  assert.ok(withOpt.ok, withOpt.ok ? "" : withOpt.reason);
  assert.equal(parseRegister({ ...base, options: { items: [{ key: "01", label: "화이트", sellPrice: 6900, units: 2 }, { key: "01", label: "화이트", sellPrice: 6900, units: 2 }], setAttributes: ["색상"] } }).ok, false, "같은 키·개수 두 번");
  const bundles = parseRegister({ ...base, bundles: [{ units: 1, sellPrice: 6900 }, { units: 3, sellPrice: 14700 }] });
  assert.ok(bundles.ok && bundles.req.bundles?.length === 2);
  assert.equal(parseRegister({ ...base, bundles: [{ units: 0, sellPrice: 6900 }] }).ok, false);
  assert.equal(parseRegister({ ...base, bundles: [{ units: 2, sellPrice: 1 }], options: { items: [{ key: "01", label: "x", sellPrice: 1 }], setAttributes: ["색상"] } }).ok, false, "둘을 같이 보내지 않는다");
});
