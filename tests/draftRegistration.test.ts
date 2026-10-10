import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { judgeDraftSale, readDraft, saveDraft, saveRegistration, type DraftSection, type ProductDraft } from "../lib/productDraft.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import { renderDraft, searchTags } from "../lib/draftRender.ts";
import { applyDraftEdit } from "../lib/draftEdit.ts";
import { emptyRegistration, parseRegistration, searchTagsForCoupang } from "../ui/src/lib/api/contract/registration.ts";
import { commonAttributeValues, normalizeAttributeValue } from "../lib/coupangAttributes.ts";
import { defaultSellPrice, parseRegister, untypedPlaceholderPrice } from "../app/api/v2/_lib/register.ts";
import { parseEdit, registrationChange } from "../app/api/v2/_lib/drafts.ts";
import { buildDetailContent, checkLine, mergeContentSections, normalize, type ContentSource } from "../lib/draftDetailContent.ts";
import { policyLines } from "../lib/detailPage.ts";
import type { PriceRecommendation } from "../lib/pricing.ts";

const SECTIONS: DraftSection[] = [
  { kind: "spec", heading: "상품 정보", from: "supply", body: "원산지 · 중국\n제조 · 데몬하우스", data: { 원산지: "중국", 제조: "데몬하우스" } },
  { kind: "seo", heading: "검색어", body: "보스턴백, 여행가방", from: "generated" },
  { kind: "image", heading: "대표이미지", body: "https://img/h.jpg", from: "supply" },
  { kind: "image", heading: "상품 사진", body: "https://img/a.jpg\nhttps://img/b.jpg", from: "supply" },
];

const draft = (over: Partial<ProductDraft> = {}): ProductDraft => ({
  id: "supply:36144599@2026-09-30", keyword: "보스턴백", title: "트래벌 보스턴 백", supplySource: "도매매", supplyNo: "36144599", supplyUrl: "u",
  supplyCost: 9_000, priceBasis: "band", price: { low: 18_000, mid: 19_000, high: 20_000, floor: 12_000 }, marginRate: 0.2,
  evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-09-30" },
  sections: SECTIONS, status: "ai_reviewed", reviewNotes: null, createdAt: "2026-09-30", updatedAt: "2026-09-30", reviewedAt: null, ...over,
});

test("🔴 등록 입력은 초안에 남는다 — 저장·다시 읽기, 초안 재저장(saveDraft)이 덮지 않는다", () => {
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  ensureSourcingSchema(db); // 두 번 불러도 열은 한 번만 가산된다(운영 DB 에서 매번 부른다)
  const d = draft({ status: "draft" });
  saveDraft(db, d);
  assert.equal(readDraft(db, d.id)?.registration, null, "옛 행은 null = 아직 안 정함");
  const reg = { ...emptyRegistration("2026-10-10T00:00:00.000Z"), category: { code: "62681", name: "여행가방", how: "predicted" as const }, notice: { group: "가방", values: { 종류: "보스턴백" }, references: {} }, attributes: { 수량: "1개" } };
  saveRegistration(db, d.id, reg);
  assert.deepEqual(readDraft(db, d.id)?.registration, reg);
  saveDraft(db, { ...d, supplyCost: 9_500 });
  assert.deepEqual(readDraft(db, d.id)?.registration?.category, reg.category, "재생성이 사람이 정한 카테고리를 지우지 않는다");
});

test("등록 입력 모양 — 카테고리 코드는 숫자, 추가 이미지는 9장까지, 초안 사진 밖이면 저장 거절", () => {
  assert.equal(parseRegistration({ category: { code: "abc", how: "human" } }).ok, false);
  const ten = Array.from({ length: 10 }, (_, i) => `https://img/${i}.jpg`);
  assert.match((parseRegistration({ extraImages: ten }) as { reason: string }).reason, /9장/);
  const ok = parseRegistration({ extraImages: ["https://img/a.jpg"], sellPrice: 0 });
  assert.ok(ok.ok);
  assert.equal(ok.ok && ok.value.sellPrice, null, "0 원은 안 정한 것");
  const outside = registrationChange(draft(), { ...emptyRegistration(), extraImages: ["https://evil/x.jpg"] });
  assert.equal(outside.ok, false);
  const same = registrationChange(draft({ registration: emptyRegistration("a") }), emptyRegistration("b"));
  assert.deepEqual(same, { ok: true, changed: false }, "저장 시각만 다른 것은 바뀐 것이 아니다");
  assert.ok(parseEdit({ registration: { category: { code: "1", how: "human" } } }).ok);
});

test("🔴 저장된 등록 입력의 사양·상품명이 미리보기에 그대로 — 새로고침해도 사람이 채운 모델명이 남는다", () => {
  const reg = { ...emptyRegistration(), title: "트래벌 보스턴 백 대용량", spec: { modelNo: "TB-20" } };
  const r = renderDraft(draft({ registration: reg }));
  assert.equal(r.spec.modelNo, "TB-20");
  assert.equal(r.title, "트래벌 보스턴 백 대용량");
  assert.deepEqual(r.overriddenSpec, ["모델"]);
  // 이번 요청의 화면 값이 저장값 위에 덮인다
  assert.equal(renderDraft(draft({ registration: reg }), { spec: { modelNo: "TB-30" } }).spec.modelNo, "TB-30");
});

test("🔴 쿠팡 검색어 규칙 — 20자·20개·허용 특수문자. 편집은 어긋나면 거절, 등록은 맞춰 보낸다", () => {
  const { tags, dropped } = searchTagsForCoupang(["보스턴백", "여행 가방", "보스턴백", "아주아주아주긴검색어하나둘셋넷다섯여섯일곱", "가방(대)"]);
  assert.deepEqual(tags, ["보스턴백", "여행 가방", "가방 대"]);
  assert.equal(dropped.length, 1);
  assert.equal(applyDraftEdit(draft(), { searchTags: ["아주아주아주긴검색어하나둘셋넷다섯여섯일곱"] }).ok, false);
  const edited = applyDraftEdit(draft(), { searchTags: ["보스턴백", "기내용 가방"] });
  assert.ok(edited.ok);
  assert.deepEqual(searchTags({ ...draft(), sections: edited.ok ? edited.sections : [] }), ["보스턴백", "기내용 가방"]);
});

test("🔴 구매옵션 값 — 30자 넘으면 보내기 전에 거절 · 메타가 검색필터(exposed NONE)라 하면 그 표시를 싣는다", () => {
  const long = normalizeAttributeValue("가로 39cm 세로 29.5cm 넓이 10.5cm 오차 4cm 내외", { attributeTypeName: "사이즈", dataType: "STRING" });
  assert.equal(long.ok, false);
  assert.equal(normalizeAttributeValue("1", { attributeTypeName: "수량", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개"] }).ok, true);
  const meta = new Map([["색상", { exposed: "EXPOSED", dataType: "STRING" }], ["상품 재질", { exposed: "NONE", dataType: "STRING", inputValues: ["나일론"] }]]);
  const { values } = commonAttributeValues(new Map([["색상", "블랙"], ["상품 재질", "나일론"]]), meta, new Set());
  assert.deepEqual(values, [
    { attributeTypeName: "색상", attributeValueName: "블랙" },
    { attributeTypeName: "상품 재질", attributeValueName: "나일론", exposed: "NONE" },
  ]);
});

const rec = (over: Partial<PriceRecommendation>): PriceRecommendation => ({
  salePrice: 18_900, originalPrice: 18_900, originalPriceNote: "", range: { low: 17_000, high: 18_900 }, minViablePrice: 15_000, floorBinding: "margin",
  expected: null, fee: { rate: 0.078, source: "coupang-path", label: "가전 7.8%" }, position: { anchor: 19_000, diff: -100, label: "" },
  ad: { status: "none", includedInMargin: false, bid: null, cvr: null, perOrder: null, marginAfterAd: null, marginRateAfterAd: null, note: "" },
  returns: { applied: false, note: "" }, reasons: ["추천가 없음"], ...over,
});

test("🔴 판매가 시작값 — 추천 판매가가 있으면 그것, 추천가가 없으면 빈 칸, 옛 floor 초안도 빈 칸", () => {
  assert.equal(defaultSellPrice(draft({ evidence: { ...draft().evidence, pricing: rec({}) } })), 18_900);
  assert.equal(defaultSellPrice(draft({ evidence: { ...draft().evidence, pricing: rec({ salePrice: null }) } })), 0);
  assert.equal(defaultSellPrice(draft({ priceBasis: "floor" })), 0);
  assert.equal(defaultSellPrice(draft()), 19_000, "옛 근거 있는 초안은 초안 가격");
  // 등록 — 임시값 그대로면 거절, 사람이 바꾼 값·근거 있는 초안은 통과
  const floor = draft({ priceBasis: "floor" });
  assert.match(untypedPlaceholderPrice(floor, 19_000, { sellPrice: 19_000 }) ?? "", /직접 정한/);
  assert.equal(untypedPlaceholderPrice(floor, 19_000, { sellPrice: 21_000 }), null);
  assert.match(untypedPlaceholderPrice(floor, 19_000, { sellPrice: 21_000, items: [{ salePrice: 19_500, addPrice: 500, units: 1 }] }) ?? "", /옵션/);
  assert.equal(untypedPlaceholderPrice(draft(), 19_000, { sellPrice: 19_000 }), null);
});

test("🔴 판정은 초안의 카테고리 수수료로 — 고정 상한 요율로 다시 보면 저수수료 카테고리의 최소마진가가 높게 나온다", () => {
  const d = draft({ priceBasis: "floor" });
  const cost = { cost: 9_000, costNote: null, shippingFee: 0, shippingBearer: "C" };
  const withFee = judgeDraftSale({ ...d, evidence: { ...d.evidence, pricing: rec({ salePrice: null }) } }, cost);
  const without = judgeDraftSale(d, cost);
  assert.ok(withFee.minMarginPrice! < without.minMarginPrice!, `${withFee.minMarginPrice} < ${without.minMarginPrice}`);
});

test("등록 본문 — 상품군 이름·추가 이미지(9장)·배송 숫자 모양", () => {
  const base = { draftId: "d", previewDigest: "a".repeat(64), notices: [], categoryCode: 1, sellPrice: 1000, noticeGroup: "기타", certificationType: "NOT_REQUIRED", requestApproval: false, title: "t" };
  const ok = parseRegister({ ...base, generalProductName: "보스턴백", extraImages: ["https://img/a.jpg"], policy: { initialFee: 3000, returnFee: 3000, outboundDays: 2, phone: "02-000-0000" } });
  assert.ok(ok.ok);
  assert.equal(ok.ok && ok.req.generalProductName, "보스턴백");
  assert.equal(parseRegister({ ...base, extraImages: Array.from({ length: 10 }, (_, i) => `https://img/${i}.jpg`) }).ok, false);
  assert.equal(parseRegister({ ...base, policy: { initialFee: -1, returnFee: 0, outboundDays: 2 } }).ok, false);
});

test("🔴 배송·반품·AS 안내는 보내는 값과 같은 말 — 무료배송 · 반품 때 첫 배송비 + 반품 배송비 · 출고일 · 연락처", () => {
  const lines = policyLines({ initialFee: 3_000, returnFee: 3_500, outboundDays: 2, phone: "02-123-4567" }).join("\n");
  assert.match(lines, /무료배송 상품/);
  assert.match(lines, /반품 배송비 3,500원과 처음 무료로 보내 드린 배송비 3,000원/);
  assert.match(lines, /2일 안에/);
  assert.match(lines, /02-123-4567/);
  const html = renderDraft(draft(), { policy: { initialFee: 3_000, returnFee: 3_500, outboundDays: 2, phone: null } }).html;
  assert.ok(!html.includes("왕복 배송비는 구매자 부담"), "예전 숫자 없는 문구가 아니다");
  assert.ok(html.includes("3,500원"));
});

// 실제 사진 글자(초안 supply:36144599 이미지 문구 검사 lines_json 일부)
const OCR: ContentSource = {
  sourceTitle: "트래벌 보스턴 백",
  specLines: ["원산지 · 중국"],
  ocr: [{ url: "https://img/s11.jpg", lines: [
    "트래벌 보스턴 백", "많은 양의 짐을 한 번에 보관/수납할 수 있는 실용적인 보스턴 백", "멀티 수납 공간", "편리한 구분 수납", "가볍고 편한 휴대성", "생활 방수 기능",
    "BLACK 블랙", "GRAY 그레이", "20cm", "30cm", "8cm", "18cm", "39cm", "※ 사이즈는 측정 위치, 방법에 따라 오차가 ±1~2 CM 정도 생길 수 있습니다",
    "방수 분리 수납으로 더 편리하게", "내부 사이드포켓으로 귀중품을 안전하게",
  ] }],
};

test("🔴 내용 블록 — 원문에 근거가 있는 줄만 싣고, 지어낸 근거·숫자·광고 문구는 버리고, 근거 없는 블록은 '채울 것'으로", async () => {
  const answer = {
    points: [
      { text: "많은 짐을 한 번에 수납하는 넉넉한 보스턴 백", quote: "많은 양의 짐을 한 번에 보관/수납할 수 있는 실용적인 보스턴 백" },
      { text: "방수 분리 수납으로 젖은 물건을 따로 보관", quote: "방수 분리 수납으로 더 편리하게" },
      { text: "가볍고 편하게 들고 다닙니다", quote: "가볍고 편한 휴대성" },
      { text: "업계 1위 내구성", quote: "가볍고 편한 휴대성" },
      { text: "완전 방수로 비에도 안심", quote: "비가 와도 젖지 않는 완전 방수" },
    ],
    composition: [],
    size: [{ label: "가로", value: "39cm", quote: "39cm" }, { label: "세로", value: "45cm", quote: "30cm" }],
    options: [{ text: "블랙 · 그레이 2가지 색상", quote: "BLACK 블랙" }],
    usage: [], care: [],
    caution: [{ text: "사이즈는 측정 방법에 따라 ±1~2cm 오차가 생길 수 있습니다", quote: "사이즈는 측정 위치, 방법에 따라 오차가 ±1~2 CM 정도 생길 수 있습니다" }],
  };
  const r = await buildDetailContent(draft(), OCR, async () => JSON.stringify(answer));
  const hl = r.sections.find((s) => s.kind === "highlight")!;
  assert.deepEqual(hl.body.split("\n"), ["많은 짐을 한 번에 수납하는 넉넉한 보스턴 백", "방수 분리 수납으로 젖은 물건을 따로 보관", "가볍고 편하게 들고 다닙니다"]);
  assert.equal(hl.from, "generated");
  assert.ok(hl.data?.quotes?.includes("방수 분리 수납으로 더 편리하게"), "줄마다 근거가 남는다");
  assert.equal(r.sections.find((s) => s.data?.block === "size")?.body, "가로 · 39cm", "원문에 없는 45cm 는 버린다");
  assert.ok(r.rejected.some((x) => /1위/.test(x)), "광고 규칙 위반은 버린다");
  assert.ok(r.rejected.some((x) => /원문에 없음/.test(x)), "지어낸 근거는 버린다");
  assert.ok(r.rejected.some((x) => /45/.test(x)));
  assert.deepEqual(r.missing.map((m) => m.split(" — ")[0]).sort(), ["관리·보관", "구성품", "사용 방법"].sort());
  // 렌더 — 블록이 상세페이지에 실린다
  const html = renderDraft({ ...draft(), sections: mergeContentSections(SECTIONS, r.sections) }).html;
  for (const s of ["이런 점이 좋아요", "사이즈 · 규격", "옵션 안내", "주의사항", "39cm"]) assert.ok(html.includes(s), s);
  assert.ok(!html.includes("구성품"), "근거 없는 블록은 싣지 않는다");
});

test("내용 블록 — 사진 글자가 없으면 LLM 을 부르지 않고, 사람이 고친 블록은 다시 만들기가 덮지 않는다", async () => {
  let called = 0;
  const none = await buildDetailContent(draft(), { ...OCR, ocr: [] }, async () => { called++; return "{}"; });
  assert.equal(called, 0);
  assert.match(none.missing[0] ?? "", /사진 글자/);
  const human: DraftSection = { kind: "detail", heading: "주의사항", body: "직사광선을 피해 보관", from: "human", data: { block: "caution" } };
  const fresh: DraftSection = { kind: "detail", heading: "주의사항", body: "다른 문장", from: "generated", data: { block: "caution" } };
  const merged = mergeContentSections([...SECTIONS, human], [fresh]);
  assert.deepEqual(merged.filter((s) => s.kind === "detail").map((s) => s.body), ["직사광선을 피해 보관"]);
});

test("근거 대조는 띄어쓰기·문장부호를 무시하고, 숫자는 원문에 있어야 한다", () => {
  const corpus = normalize(OCR.ocr[0]!.lines.join("\n"));
  const nums = new Set(["20", "30", "8", "18", "39", "1", "2"]);
  assert.equal(checkLine("수납이 넉넉합니다", "많은 양의 짐을 한번에 보관 / 수납할 수 있는", corpus, nums).ok, true);
  assert.equal(checkLine("가로 40cm", "39cm", corpus, nums).ok, false);
});

test("근거가 원문 두 줄을 ' / '로 이은 것이면 조각마다 원문에 있어야 한다(실측 gemma4)", () => {
  const corpus = normalize(["튼튼하고 견고한 손잡이", "내구성이 강한 지퍼", "생활 방수 기능"].join("\n"));
  assert.equal(checkLine("손잡이와 지퍼가 튼튼합니다", "튼튼하고 견고한 손잡이 / 내구성이 강한 지퍼", corpus, new Set()).ok, true);
  assert.equal(checkLine("손잡이와 지퍼가 튼튼합니다", "튼튼하고 견고한 손잡이 / 방수 지퍼", corpus, new Set()).ok, false);
});
