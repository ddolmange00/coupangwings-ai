import assert from "node:assert/strict";
import test from "node:test";

import { cleanSpecValue, isRealMaker, isRealModel, isRealSpecValue } from "../ui/src/lib/api/contract/specValues.ts";
import { factSections, type CopyFacts } from "../lib/draftCopy.ts";
import { renderDraft } from "../lib/draftRender.ts";
import { draftSpecValues } from "../lib/draftEdit.ts";
import { reshapePrepare } from "../app/api/v2/_lib/register.ts";
import type { ProductDraft } from "../lib/productDraft.ts";

// 실제 초안(2026-10-10, 살아 있는 540건)에 실려 있던 값들 — 이것이 modelNo·제조자 고시로 나갈 수 있었다
const JUNK_MODEL = [",", ".", "1", "상세정보 별도표기", "상세페이지 참조", "-", " , "];
const JUNK_MAKER = [",", "상세정보 별도표기", "상세참조", "상세설명참조", "상세정보참조", "상세정보참고", "OEM", "협력사", "조은마켓 협력사", "1", "중국 수입제품"];
const JUNK_ANY = ["상단 참고", "옵션참고", "상세페이지내 표기..", "제품 별도 표기/해당사항 없음", "위에 옵션란 참조", "상세정보별도표기"];

test("🔴 공급사 자리표시자는 모델명·제조자가 아니다 — 정확히 같은 글자만 거르던 구멍", () => {
  for (const v of JUNK_MODEL) assert.equal(isRealModel(v), false, `모델명 "${v}"`);
  for (const v of JUNK_MAKER) assert.equal(isRealMaker(v), false, `제조자 "${v}"`);
  for (const v of JUNK_ANY) assert.equal(isRealSpecValue(v), false, `"${v}"`);
});

test("실제 값은 통과한다 — 짧은 모델명·회사 이름·숫자 모델명", () => {
  for (const v of ["SB-12", "203", "L3", "H9", "K-3", "MSIP-REI-PO7"]) assert.equal(isRealModel(v), true, v);
  for (const v of ["(주)한담컴퍼니", "데몬하우스", "로에드", "효정무역"]) assert.equal(isRealMaker(v), true, v);
  for (const v of ["중국", "PP", "화이트", "가로 6.6cm, 세로 5.6cm"]) assert.equal(isRealSpecValue(v), true, v);
});

test("괄호 안내만 떼고 실제 치수는 지킨다", () => {
  assert.equal(cleanSpecValue("size", "800 X 370 X 160mm (하단 참조)"), "800 X 370 X 160mm");
  assert.equal(cleanSpecValue("size", "가로 18cm x 세로 6cm (사이즈 오차가 있을 수 있습니다)"), "가로 18cm x 세로 6cm (사이즈 오차가 있을 수 있습니다)");
  assert.equal(cleanSpecValue("size", "상단 참조"), null);
});

const facts = (over: Partial<CopyFacts>): CopyFacts => ({
  optionCount: 1, country: "중국", manufacturer: "", model: null, categoryPath: [], shipFee: 0, shipBearer: "P", returnShippingFee: null,
  marketTitles: [], mainImage: "https://img/x.jpg", detailImages: ["https://img/d.jpg"], ...over,
});
const draft = (sections: ProductDraft["sections"], over: Partial<ProductDraft> = {}): ProductDraft => ({
  id: "supply:1@2026-10-10", keyword: "수납함", title: "투명 수납함", supplySource: "도매매", supplyNo: "1", supplyUrl: "u", supplyCost: 1_000,
  priceBasis: "band", price: { low: 1, mid: 2_000, high: 3, floor: 1 }, marginRate: 0.2,
  evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-10-10" },
  sections, status: "ai_reviewed", reviewNotes: null, createdAt: "", updatedAt: "", reviewedAt: null, ...over,
});

test("🔴 초안 만들기 — 도매 원문·이미지 판독의 자리표시자는 사양 조각에 실리지 않고 판독값이 그 자리를 채운다", () => {
  const s = factSections(draft(null), facts({ manufacturer: "상세정보 별도표기", model: ",", visionSpec: { modelNo: "SB-12", maker: "(주)한담컴퍼니" } }));
  const data = s.find((x) => x.kind === "spec")!.data!;
  assert.equal(data["모델"], "SB-12");
  assert.equal(data["제조"], "(주)한담컴퍼니");
});

test("🔴 옛 초안 조각의 자리표시자는 렌더·편집 시작값·등록 사양에서 빠진다(이미 저장된 16+42건)", () => {
  const d = draft([
    { kind: "spec", heading: "상품 정보", from: "supply", body: "", data: { 모델: ",", 제조: "상세정보 별도표기", 원산지: "중국" } },
    { kind: "image", heading: "대표이미지", body: "https://img/x.jpg", from: "supply" },
    { kind: "image", heading: "상품 사진", body: "https://img/d.jpg", from: "supply" },
  ]);
  const r = renderDraft(d);
  assert.equal(r.spec.modelNo, undefined);
  assert.equal(r.spec.maker, undefined);
  assert.equal(r.spec.madeIn, "중국");
  assert.ok(!r.html.includes("상세정보 별도표기"));
  assert.deepEqual(r.placeholderDropped, ['모델 ","', '제조 "상세정보 별도표기"']);
  // 등록을 막는 부족 목록에는 넣지 않는다(사람이 등록 화면에서 채운다)
  assert.deepEqual(r.missing, []);
  assert.deepEqual(draftSpecValues(d), { madeIn: "중국" });
});

test("🔴 등록 준비 — 도매꾹 모델명 '1' 이나 화면 사양 ',' 를 모델명 시작값으로 쓰지 않는다", () => {
  const legacy = {
    no: "1", market: "supply" as const, title: "t", categoryCode: "1", predictedCategory: null, categoryPredictionError: null, draft: { id: "d", price: { mid: 2_000 } },
    source: { costPrice: 1_000, costNote: null, priceSupply: 1_000, priceDome: 0, resaleMinimum: 0, shippingFee: 0, shippingBearer: "P", inventory: 10, apiModel: "1", imageReusable: true, heroImage: "h", categoryPath: [] },
    vision: { spec: { modelNo: ",", maker: "OEM", madeIn: "중국" } }, meta: null, margin: null, blockers: [], options: null, optionsError: null,
  };
  const side = { ok: false as const, reason: "x" };
  const core = reshapePrepare("d", legacy, draft(null), { got: { supply: side, dome: side }, outboundShippingFee: 3_000 });
  assert.deepEqual(core.spec, { madeIn: "중국" });
});
