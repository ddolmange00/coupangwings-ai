import { test } from "node:test";
import assert from "node:assert/strict";
import type { DraftEvidence } from "../src/lib/api/contract/drafts.ts";
import { afterDecision, editDiff, evidenceLines, formFrom, highlightLines, statusFrom, toggleImage } from "../src/lib/review/labels.ts";

const base = formFrom({ summary: "요약", highlights: ["하나", "둘"], spec: { modelNo: "K-3", madeIn: "중국" }, hero: "h.jpg", images: ["a.jpg", "b.jpg"], pool: ["a.jpg", "b.jpg", "c.jpg", "h.jpg"] });

test("편집 — 바뀐 칸만 보낸다, 안 바뀌면 null", () => {
  assert.equal(editDiff(base, { ...base, summary: " 요약 " }), null);
  assert.deepEqual(editDiff(base, { ...base, spec: { ...base.spec, modelNo: "K-4", madeIn: "" } }), { spec: { modelNo: "K-4", madeIn: "" } });
  assert.deepEqual(editDiff(base, { ...base, highlights: "하나\n\n 셋 " }), { highlights: ["하나", "셋"] });
  assert.deepEqual(editDiff(base, { ...base, images: toggleImage(base.images, "c.jpg"), hero: "c.jpg" }), { images: ["a.jpg", "b.jpg", "c.jpg"], hero: "c.jpg" });
  assert.deepEqual(toggleImage(["a", "b"], "a"), ["b"]);
  assert.deepEqual(highlightLines(" a \n\nb"), ["a", "b"]);
});

test("판정 뒤 다음 초안 — 다음, 없으면 앞, 없으면 목록", () => {
  assert.equal(afterDecision({ prev: "p", next: "n" }), "n");
  assert.equal(afterDecision({ prev: "p", next: null }), "p");
  assert.equal(afterDecision({ prev: null, next: null }), null);
});

test("상태 주소 — 모르는 값은 검수할 것(ai_reviewed)", () => {
  assert.equal(statusFrom("approved"), "approved");
  assert.equal(statusFrom("x"), "ai_reviewed");
  assert.equal(statusFrom(null), "ai_reviewed");
});

test("근거 줄 — 같은 상품·밴드가 없으면 그렇다고 말한다", () => {
  const e: DraftEvidence = { matched: null, band: null, competition: { sellerCount: 3, coupangLowest: null }, alternatives: [], quality: null, marketQuality: null, collectedAt: "" };
  const lines = evidenceLines(e);
  assert.match(lines[0] ?? "", /못 찾음/);
  assert.equal(lines[1], "판매처 3곳");
});

import type { RegisterPrepare } from "../src/lib/api/contract/drafts.ts";
import { bundleQtyValue, canRegister, formFromPrepare, normalizeAttr, noticeInputs, registerGate, registrationComposition, registrationSelection, unitsPerSale } from "../src/lib/review/register.ts";

const prep: RegisterPrepare = {
  draftId: "d", no: "1", market: "supply", title: "t", categoryCode: "100", predictedCategory: { id: "100", name: "의자" }, categoryPredictionError: null,
  source: { costPrice: 5000, costNote: null, shippingFee: 3000, shippingBearer: "P", inventory: 5, priceSupply: 5000, priceDome: 4000, domeMoq: 5, apiModel: "", imageReusable: true, heroImage: "h", categoryPath: [] },
  spec: { modelNo: "K-1", madeIn: "중국", color: "검정" },
  meta: {
    mandatoryAttributes: [
      { name: "모델명/품번", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] },
      { name: "색상", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] },
      // 실측 카테고리 79995 메타: 수량 = NUMBER · 기본 단위 개 · 쓸 수 있는 단위 개·박스·세트
      { name: "수량", hint: null, dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스", "세트"], inputValues: [] },
    ],
    noticeGroups: ["기타"],
    noticeCategories: [{ name: "기타", fields: [{ name: "제품소재", required: false }] }],
    certifications: [{ value: "KC", label: "KC", dataType: "CODE" }],
  },
  margin: null, sellPrice: 12000,
  sale: { basis: "same", basisLabel: "동일상품", minMarginPrice: 9000, minMarginRate: 0.1, resaleMinimum: null, judgement: "추천", reason: "동일상품가 12,000원 ≥ 최소마진가 9,000원" },
  blockers: [],
  options: null,
  optionsError: null,
  titleCheck: { supplier: "[도매라인] 접이식 의자", suggested: "접이식 캠핑 의자", removed: ["[도매라인]"], problems: [] },
  legal: { hits: [], certNeeded: false },
  hero: { url: "h", width: 760, height: 760, problems: [], warnings: [] },
  imageScan: { scannedAt: "2026-10-01T00:00:00Z", model: "m", urls: ["h"], hero: null, findings: [], error: null },
  shipping: { outboundDays: 2, basis: "공급사 준비기간 즉시 · 평균 발송 0.3일 → 발송 1일 + 위탁 발주 1일 = 2일", warning: null, vacation: null, supplier: "주식회사 디에이치트레이딩", extraFee: { jeju: 3000, islands: 7000 } },
};

test("등록 게이트 — 상품명·법무 확인·인증 사유·대표이미지·이미지 문구(create 가 같은 것을 다시 막는다)", () => {
  const f = formFromPrepare(prep);
  assert.equal(f.title, "접이식 캠핑 의자", "처음 값은 쿠팡 규칙으로 다듬은 제안");
  const failed = (form: typeof f, p = prep) => registerGate(p, form).filter((i) => !i.ok).map((i) => i.id);
  assert.deepEqual(failed(f), []);
  assert.deepEqual(failed({ ...f, title: "[도매라인]최저가*의자" }), ["title"], "고친 제목도 쿠팡 규칙으로 다시 본다");

  const cert = { ...prep, legal: { hits: [{ id: "cert-living", level: "CERT" as const, label: "생활용품", action: "KC 확인", matchedOn: "\"가구\"" }], certNeeded: true } };
  assert.deepEqual(failed(f, cert), ["legalAck", "certExempt"], "확인 표시도 인증 사유도 없으면 막는다");
  assert.deepEqual(failed({ ...f, legalAck: ["cert-living"], certExemptReason: "짧음" }, cert), ["certExempt"], "사유는 10자 이상");
  assert.deepEqual(failed({ ...f, legalAck: ["cert-living"], certExemptReason: "USB 5V 전원 — 전기용품 안전관리 대상 아님" }, cert), []);
  assert.deepEqual(failed({ ...f, legalAck: ["cert-living"], certType: "KC", spec: { ...f.spec, kcCert: "CB061R1234-5001" } }, cert), [], "인증번호가 있으면 사유가 필요 없다");
  const block = { ...prep, legal: { hits: [{ id: "block-alcohol", level: "BLOCK" as const, label: "주류", action: "불가", matchedOn: "\"소주\"" }], certNeeded: false } };
  assert.deepEqual(failed(f, block), ["legalAck"], "차단은 확인 표시로 풀 수 없다");

  assert.deepEqual(failed(f, { ...prep, hero: { ...prep.hero, problems: ["719×760px — 정사각형이어야 합니다"] } }), ["hero"]);
  assert.deepEqual(failed(f, { ...prep, imageScan: null }), ["imageScan"], "검사하지 않았으면 막는다");
  const found = { ...prep, imageScan: { ...prep.imageScan!, findings: [{ kind: "claim" as const, label: "시험 주장", text: "항균 99.9%", url: "a" }] } };
  assert.deepEqual(failed(f, found), ["imageScan"], "찾은 것이 있으면 확인 표시가 있어야 한다");
  assert.deepEqual(failed({ ...f, claimAck: true }, found), []);
  // 공급사 휴가 중이면 막고(create 도 409), 공급사 이름을 모르면 경고만
  assert.deepEqual(failed(f, { ...prep, shipping: { ...prep.shipping, vacation: { block: true, reason: "공급사 휴가 중" } } }), ["shipping"]);
  const noName = registerGate({ ...prep, shipping: { ...prep.shipping, supplier: null } }, f).find((i) => i.id === "shipping");
  assert.deepEqual([noName?.ok, noName?.warn], [true, true]);
});

test("등록 게이트 — 필수옵션은 라벨이 같은 사양만 미리 채우고(수량은 1개 구성), 빈 것은 막는다", () => {
  const f = formFromPrepare(prep);
  assert.deepEqual(f.attrs, { "모델명/품번": "K-1", 색상: "검정", 수량: "1개" });
  assert.equal(canRegister(registerGate(prep, f)), true);
  const g = registerGate(prep, { ...f, attrs: { ...f.attrs, 색상: "" } });
  assert.equal(canRegister(g), false);
  assert.match(g.find((i) => i.id === "attributes")?.why ?? "", /색상/);
});

test("고시 폼은 필수 누락을 막고, 사진 참조 확인과 인증 NONE을 반영한다", () => {
  const p: RegisterPrepare = { ...prep, meta: { ...prep.meta!, certifications: [{ value: "NO_CODE", label: "번호 없는 유형", dataType: "NONE" }], noticeCategories: [{ name: "기타", fields: [{ name: "사용기한", required: true }, { name: "원문", required: false }] }] } };
  const f = formFromPrepare(p);
  const gate = () => registerGate(p, f).filter((item) => !item.ok).map((item) => item.id);
  assert.deepEqual(gate(), ["notice"]);
  f.noticeValues["사용기한"] = "상세페이지 참조";
  assert.deepEqual(gate(), ["notice"]);
  f.noticeReferences["사용기한"] = "h";
  f.certType = "NO_CODE";
  assert.deepEqual(gate(), []);
  assert.equal(noticeInputs(p, f)[0]?.referenceImage, "h");
  f.noticeValues["사용기한"] = "";
  assert.deepEqual(gate(), ["notice"], "지운 필수 고시를 자동 생성하지 않는다");
});

test("묶음 가격은 수량별 사입 입고 배분비를 보존하고 미확인 배송비는 차단한다", () => {
  const p: RegisterPrepare = { ...prep, market: "dome", source: { ...prep.source, shippingFee: 3300, shippingNote: "입고 300 + 출고 3,000", shippingBasis: { market: "dome", supplierFee: 3000, supplierBearer: "C", domeMoq: 10, outboundShippingFee: 3000 }, shippingByUnits: [{ units: 1, fee: 3300, reason: null }, { units: 3, fee: 3900, reason: null }] } };
  const f = { ...formFromPrepare(p), bundleUnits: [1, 3] };
  assert.equal(bundleLines(p, f)[1]?.sellPrice, 30000, "12,000 × 3 − 3,300 × 3 + 3,900");
  const unknown: RegisterPrepare = { ...p, source: { ...p.source, shippingByUnits: [{ units: 1, fee: 3300, reason: null }, { units: 3, fee: null, reason: "규칙 미확인" }] } };
  assert.equal(registerGate(unknown, f).find((item) => item.id === "shippingCost")?.ok, false);
});

test("구매옵션 값 규격 — 숫자는 단위와 함께, 글자 칸은 값 하나(쿠팡 '유효하지 않은 구매 옵션 값 혹은 단위' 사고 2026-09-25)", () => {
  const [, color, qty] = prep.meta!.mandatoryAttributes;
  assert.deepEqual(normalizeAttr("5", qty!), { ok: true, value: "5개" }, "숫자만 넣으면 기본 단위를 붙인다");
  assert.deepEqual(normalizeAttr("2 박스", qty!), { ok: true, value: "2박스" });
  assert.equal(normalizeAttr("5kg", qty!).ok, false, "쓸 수 없는 단위");
  assert.equal(normalizeAttr("블루, 화이트, 핑크", color!).ok, false, "여러 색상은 단일 상품에 못 싣는다");
  assert.deepEqual(normalizeAttr(" 블루 ", color!), { ok: true, value: "블루" });
  const f = formFromPrepare(prep);
  const bad = registerGate(prep, { ...f, attrs: { ...f.attrs, 색상: "블루, 화이트" } }).find((i) => i.id === "attributes");
  assert.equal(bad?.ok, false);
  assert.match(bad?.why ?? "", /값이 여러 개/);
});

test("판매 한 건 개수 — 수량 N개면 N, 박스·세트는 셀 수 없음, 수량 칸이 없으면 1", () => {
  const f = formFromPrepare(prep);
  assert.equal(unitsPerSale(prep, { ...f, attrs: { ...f.attrs, 수량: "5" } }), 5);
  assert.equal(unitsPerSale(prep, { ...f, attrs: { ...f.attrs, 수량: "1박스" } }), null);
  assert.equal(unitsPerSale({ ...prep, meta: { ...prep.meta!, mandatoryAttributes: [] } }, f), 1);
});

test("시장 근거 [이 묶음으로 수량 설정] — 수량 칸에 'N개'(unitsPerSale 이 N 으로 다시 읽는 값) · 못 넣으면 사유", () => {
  assert.deepEqual(bundleQtyValue(prep, 3), { ok: true, attr: "수량", value: "3개" });
  const f = formFromPrepare(prep);
  assert.equal(unitsPerSale(prep, { ...f, attrs: { ...f.attrs, 수량: "3개" } }), 3);
  const noQty = { ...prep, meta: { ...prep.meta!, mandatoryAttributes: prep.meta!.mandatoryAttributes.filter((a) => a.name !== "수량") } };
  assert.deepEqual(bundleQtyValue(noQty, 1), { ok: true, attr: null, value: "" }, "수량 칸이 없으면 1개만");
  const two = bundleQtyValue(noQty, 2);
  assert.match(two.ok ? "" : two.reason, /'수량' 칸이 없어/);
  const boxOnly = { ...prep, meta: { ...prep.meta!, mandatoryAttributes: [{ name: "수량", hint: null, dataType: "NUMBER", basicUnit: "박스", usableUnits: ["박스"], inputValues: [] }] } };
  assert.equal(bundleQtyValue(boxOnly, 2).ok, false, "개 단위를 못 쓰면 억지로 넣지 않는다");
  assert.equal(bundleQtyValue({ ...prep, meta: null }, 2).ok, false, "메타가 없으면 수량 칸을 모른다");
});

test("모델명 — 비었을 때만 '확보 실패'로 막고, 넣으면 통과", () => {
  const f = formFromPrepare(prep);
  const empty = registerGate(prep, { ...f, spec: { ...f.spec, modelNo: "" } }).find((i) => i.id === "modelNo");
  assert.equal(empty?.ok, false);
  assert.match(empty?.why ?? "", /모델명 확보 실패/);
  assert.equal(registerGate(prep, f).find((i) => i.id === "modelNo")?.ok, true);
});

test("등록 게이트 — 인증·원산지·카테고리 변경·재고", () => {
  const f = { ...formFromPrepare(prep), attrs: { 색상: "검정", 수량: "1개" } };
  const failed = (form: typeof f, p = prep) => registerGate(p, form).filter((i) => !i.ok).map((i) => i.id);
  assert.deepEqual(failed({ ...f, spec: { ...f.spec, kcCert: "상세페이지 참조" } }), ["cert"]);
  assert.deepEqual(failed({ ...f, spec: { ...f.spec, kcCert: "R-R-123" } }), ["cert"], "번호만 있고 유형이 없으면 허위 '인증대상 아님'");
  assert.deepEqual(failed({ ...f, certType: "KC", spec: { ...f.spec, kcCert: "R-R-123" } }), []);
  assert.deepEqual(failed({ ...f, spec: { ...f.spec, madeIn: "" } }), ["madeIn"]);
  assert.deepEqual(failed({ ...f, category: "200" }), ["category"], "카테고리를 바꾸면 다시 불러와야 한다");
  assert.deepEqual(failed(f, { ...prep, source: { ...prep.source, inventory: 0 } }), ["inventory"]);
  assert.equal(registerGate(prep, f).find((i) => i.id === "cert")?.warn, true, "인증 항목이 있는 카테고리는 확인 표시");
  // 공급사 최소 재판매가 미만은 create 가 400 으로 거절한다 — 화면에서 먼저 막는다
  const resale = { ...prep, sale: { ...prep.sale, resaleMinimum: 11000 } };
  assert.deepEqual(failed({ ...f, sellPrice: 10900 }, resale), ["sellPrice"]);
  assert.deepEqual(failed({ ...f, sellPrice: 11000 }, resale), []);
});

// ── 옵션 등록 — 매입처 옵션을 쿠팡 한 상품의 아이템 여러 개로 ──
import type { SupplyOptionItem } from "../src/lib/api/contract/drafts.ts";

const opt = (key: string, values: string[], patch: Partial<SupplyOptionItem> = {}): SupplyOptionItem => ({ key, values, label: values.join("/"), addPrice: 0, stock: 10, sellable: true, hidden: false, ...patch });
// 실측 44642098 모양 — 컬러 × 사이즈, 일부 품절·숨김·이 시장 불가 · 큰 사이즈 추가금
const shirt: RegisterPrepare = {
  ...prep,
  spec: { ...prep.spec, color: "블랙" },
  options: {
    sets: [{ name: "컬러", values: ["블랙", "화이트"] }, { name: "사이즈", values: ["95", "100"] }],
    items: [
      opt("00_00", ["블랙", "95"]),
      opt("00_01", ["블랙", "100"], { addPrice: 1000 }),
      opt("01_00", ["화이트", "95"], { stock: 0 }),
      opt("01_01", ["화이트", "100"], { hidden: true }),
    ],
  },
};

test("옵션 폼 — 팔 수 있는 조합만 기본 선택 · 판매가 = 권장가 + 추가금 · 컬러→색상, 메타에 없는 사이즈는 그대로", () => {
  const f = formFromPrepare(shirt);
  assert.deepEqual(f.options?.picked, ["00_00", "00_01"]);
  assert.equal(f.options?.prices["00_01"], 13000);
  assert.equal(f.options?.prices["01_00"], 12000, "고르지 않은 조합도 판매가를 가진다");
  assert.deepEqual(f.options?.setAttributes, ["색상", "사이즈"]);
  // 옵션이 채우는 색상은 공통 칸에서 빠지고 사양(color)으로 미리 채우지도 않는다
  assert.equal(f.attrs["색상"], undefined);
  assert.equal(canRegister(registerGate(shirt, f)), true);
  assert.match(registerGate(shirt, f).find((i) => i.id === "attributes")?.why ?? "", /색상 = 옵션마다/);
  // 메타에 사이즈가 있으면 크기 → 사이즈
  const meta = { ...shirt.meta!, mandatoryAttributes: [...shirt.meta!.mandatoryAttributes, { name: "사이즈", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] }] };
  const sized = { ...shirt, meta, options: { ...shirt.options!, sets: [{ name: "컬러", values: [] }, { name: "크기", values: [] }] } };
  assert.deepEqual(formFromPrepare(sized).options?.setAttributes, ["색상", "사이즈"]);
  assert.equal(formFromPrepare(prep).options, null, "옵션 없는 상품은 지금 그대로");
});

test("판매 구성은 실제 선택 옵션과 묶음 1·3개만: 등록 본문과 미리보기 입력이 같은 선택을 사용한다", () => {
  const fifth = { ...shirt, options: { ...shirt.options!, items: [...shirt.options!.items, opt("02_00", ["레드", "95"])] } };
  const f = formFromPrepare(fifth);
  f.options!.picked = ["00_00", "00_01"];
  f.bundleUnits = [1, 3];
  const selection = registrationSelection(fifth, f);
  const composition = registrationComposition(fifth, f);
  assert.ok(composition.ok);
  if (!composition.ok) return;
  assert.deepEqual(composition.value, [
    { label: "블랙/95", units: 1 }, { label: "블랙/95", units: 3 },
    { label: "블랙/100", units: 1 }, { label: "블랙/100", units: 3 },
  ]);
  assert.deepEqual(selection.options?.items.map(({ label, units }) => ({ label, units })), composition.value);
  f.options!.picked = ["00_00"];
  assert.notDeepEqual(registrationComposition(fifth, f), composition, "옵션 해제는 미리보기 요청 입력을 바꾼다");
  f.bundleUnits = [1, 2];
  assert.deepEqual(registrationComposition(fifth, f), { ok: true, value: [{ label: "블랙/95", units: 1 }, { label: "블랙/95", units: 2 }] });
  f.options!.picked = [];
  assert.equal(registrationComposition(fifth, f).ok, false, "빈 선택을 기본 구성으로 꾸미지 않는다");
});

test("묶음 외 공통 수량·옵션 없는 묶음도 실제 구성 수량과 단일 색상을 반영한다", () => {
  const f = formFromPrepare(prep);
  f.attrs = { 색상: "검정", 수량: "4개" };
  assert.deepEqual(registrationComposition(prep, f), { ok: true, value: [{ label: "검정", units: 4 }] });
  f.bundleUnits = [1, 3];
  assert.deepEqual(registrationComposition(prep, f), { ok: true, value: [{ label: "", units: 1 }, { label: "", units: 3 }] });
  const options = formFromPrepare(shirt);
  options.attrs.수량 = "4개";
  assert.deepEqual(registrationComposition(shirt, options), { ok: true, value: [{ label: "블랙/95", units: 4 }, { label: "블랙/100", units: 4 }] });
});

test("옵션 게이트 — 품절·숨김 선택 거절 · 0개 · 같은 이름 두 단계 · 재판매가 미달 · 값 규격", () => {
  const f = formFromPrepare(shirt);
  const o = f.options!;
  const gateOf = (id: string, form = f, p = shirt) => registerGate(p, form).find((i) => i.id === id);
  const soldOut = gateOf("options", { ...f, options: { ...o, picked: ["00_00", "01_00", "01_01"] } });
  assert.equal(soldOut?.ok, false);
  assert.match(soldOut?.why ?? "", /화이트\/95\(품절/);
  assert.match(soldOut?.why ?? "", /화이트\/100\(공급사 숨김/);
  assert.match(gateOf("options", { ...f, options: { ...o, picked: [] } })?.why ?? "", /고른 옵션이 없습니다/);
  const dup = gateOf("optionAttrs", { ...f, options: { ...o, setAttributes: ["색상", "색상"] } });
  assert.equal(dup?.ok, false);
  assert.match(dup?.why ?? "", /두 단계/);
  const resale = { ...shirt, sale: { ...shirt.sale, resaleMinimum: 12500 } };
  const low = gateOf("optionPrices", f, resale);
  assert.equal(low?.ok, false);
  assert.match(low?.why ?? "", /재판매가.*블랙\/95/);
  // 수량은 옵션 이름으로 못 쓴다 — 옵션마다 한 건 개수가 달라지면 원가를 셀 수 없다(서버 buildOptionItems 와 같은 규칙)
  const bad = gateOf("optionAttrs", { ...f, options: { ...o, setAttributes: ["수량", "사이즈"] } });
  assert.equal(bad?.ok, false);
  assert.match(bad?.why ?? "", /옵션 이름으로 쓸 수 없습니다/);
});

test("옵션 원본을 못 읽음 — 옵션 폼 없이 단일 등록 · 경고로 알린다", () => {
  const broken = { ...shirt, options: null, optionsError: "selectOpt 파싱 실패" };
  const f = formFromPrepare(broken);
  assert.equal(f.options, null);
  const g = registerGate(broken, f).find((i) => i.id === "options");
  assert.equal(g?.ok, true);
  assert.equal(g?.warn, true);
  assert.match(g?.why ?? "", /하나만/);
});

// ── 옵션 이름 연결 · 묶음 판매(대표님 2026-10-01 — "색상칸이 하나밖에 안 떠서 다 입력이 안 된다" · "(라) 무료배송 + 묶음") ──
import { bundleLines, coupangOptionName, isBundle, optionBlockReason, optionCovered } from "../src/lib/review/register.ts";

test("고를 수 없는 이유 — 판매종료(hid 1)와 숨김(hid 2)을 가른다, ended 가 없는 옛 응답은 숨김", () => {
  assert.equal(optionBlockReason(shirt, opt("01_01", ["화이트", "100"], { hidden: true, ended: true })), "공급사 판매종료");
  assert.equal(optionBlockReason(shirt, opt("01_01", ["화이트", "100"], { hidden: true, ended: false })), "공급사 숨김");
  assert.equal(optionBlockReason(shirt, opt("01_01", ["화이트", "100"], { hidden: true })), "공급사 숨김");
  assert.equal(optionBlockReason(shirt, opt("00_00", ["블랙", "95"])), null);
});

test("옵션 단계 이름 → 쿠팡 '색상' — 이름이 품고 있거나(색상선택·컬러 선택), 값이 색 이름이면('옵션': 블루·화이트…)", () => {
  const meta = ["색상", "사이즈"];
  assert.equal(coupangOptionName("컬러", meta), "색상");
  assert.equal(coupangOptionName("색상선택", meta), "색상");
  assert.equal(coupangOptionName("백팩 타입색상선택", meta), "색상");
  assert.equal(coupangOptionName("옵션", meta, ["블루", "화이트", "핑크", "그린"]), "색상", "값이 색이면 색상");
  assert.equal(coupangOptionName("옵션", meta, ["1단", "2단", "3단"]), "옵션", "색이 아니면 단계 이름 그대로(자유 옵션)");
  assert.equal(coupangOptionName("옵션", ["사이즈"], ["블루"]), "옵션", "카테고리에 색상 구매옵션이 없으면 바꾸지 않는다");
});

test("🔴 묶음 판매 — 옵션 × 개수마다 한 줄 · 가격 = 1개 × N − 배송비 × (N−1) · 수량은 공통 칸에서 빠진다", () => {
  const f = { ...formFromPrepare(prep), bundleUnits: [1, 2, 3] };
  assert.equal(isBundle(f), true);
  assert.deepEqual(bundleLines(prep, f).map((l) => [l.units, l.sellPrice]), [[1, 12_000], [2, 21_000], [3, 30_000]], "1개 12,000 · 배송비 3,000(선불)");
  assert.ok(optionCovered(prep, f).has("수량"), "묶음이면 수량은 아이템마다");
  const gate = registerGate(prep, f).find((i) => i.id === "bundle");
  assert.equal(gate?.ok, true);
  assert.match(gate?.why ?? "", /2개 21,000원/);
  assert.equal(registerGate(prep, formFromPrepare(prep)).find((i) => i.id === "bundle"), undefined, "1개만이면 묶음 줄이 없다");
  const resale = { ...prep, sale: { ...prep.sale, resaleMinimum: 10_600 } };
  assert.equal(registerGate(resale, f).find((i) => i.id === "bundle")?.ok, false, "개당 10,500원(2개 21,000) < 재판매가 10,600원");
});

test("🔴 판매가 근거가 없는 초안(floor) — 판매가 칸은 비어 시작하고, 임시값을 그대로 적으면 막는다", () => {
  const floor: RegisterPrepare = { ...prep, sellPrice: 0, priceRequired: { placeholder: 9000, why: "판매가 미상 — 최소마진가 임시값" } };
  const f = formFromPrepare(floor);
  assert.equal(f.sellPrice, 0);
  const why = (form: typeof f) => registerGate(floor, form).find((i) => i.id === "sellPrice");
  assert.equal(why(f)?.ok, false);
  assert.match(why(f)?.why ?? "", /직접 정하십시오/);
  assert.equal(why({ ...f, sellPrice: 9000 })?.ok, false, "임시값 그대로는 사람이 정한 값이 아니다");
  assert.equal(why({ ...f, sellPrice: 11900 })?.ok, true);
  const opt: RegisterPrepare = { ...floor, options: { sets: [{ name: "색상", values: ["블랙"] }], items: [{ key: "00", values: ["블랙"], label: "블랙", addPrice: 500, stock: 3, sellable: true, hidden: false }] } };
  assert.deepEqual(formFromPrepare(opt).options?.prices, { "00": 0 }, "옵션 판매가도 추가금만으로 채우지 않는다");
});

import { registrationOf, suggestNoticeGroup } from "../src/lib/review/register.ts";
import { contentDiff, contentFormFrom, contentMissing, previewBlocking, tagsDiff } from "../src/lib/review/detailEditor.ts";
import { emptyRegistration } from "../src/lib/api/contract/registration.ts";

test("🔴 저장된 등록 입력이 다시 불러와도 남는다 — 고시 그룹·값·구매옵션·판매가·카테고리 확인", () => {
  const p: RegisterPrepare = { ...prep, meta: { ...prep.meta!, noticeGroups: ["기타", "가방"], noticeCategories: [{ name: "기타", fields: [{ name: "제품소재", required: false }] }, { name: "가방", fields: [{ name: "종류", required: true }] }] } };
  const saved = { ...emptyRegistration(), category: { code: "100", name: "의자", how: "human" as const }, notice: { group: "가방", values: { 종류: "보스턴백" }, references: {} }, attributes: { 색상: "네이비" }, sellPrice: 13900, spec: { modelNo: "K-9" } };
  const f = formFromPrepare(p, saved);
  assert.equal(f.noticeGroup, "가방");
  assert.equal(f.noticeValues["종류"], "보스턴백");
  assert.equal(f.attrs["색상"], "네이비");
  assert.equal(f.sellPrice, 13900);
  assert.equal(f.spec.modelNo, "K-9");
  assert.equal(f.categoryHow, "human");
  // 저장 → 다시 불러오기: 같은 값이 나온다(사람 손댄 사양만 저장)
  const reg = registrationOf(p, f);
  assert.deepEqual(reg.spec, { modelNo: "K-9" });
  assert.deepEqual(formFromPrepare(p, reg).attrs, f.attrs);
  // 다른 카테고리를 불러왔으면 그 카테고리의 고시·구매옵션은 버리고 제안값을 쓴다
  const other = formFromPrepare({ ...p, categoryCode: "200" }, saved);
  assert.equal(other.noticeValues["종류"], undefined);
});

test("🔴 고시 그룹 — 카테고리·상품명과 하나만 맞을 때만 고른다(예전에는 늘 첫 그룹)", () => {
  const groups = (names: string[]): RegisterPrepare => ({ ...prep, predictedCategory: { id: "62681", name: "여행가방" }, source: { ...prep.source, categoryPath: ["패션잡화", "가방"] }, meta: { ...prep.meta!, noticeGroups: names } });
  assert.equal(suggestNoticeGroup(groups(["가정용 전기제품(냉장고/세탁기)", "가방", "기타 재화"]), "보스턴백"), "가방");
  assert.equal(suggestNoticeGroup(groups(["주방용품", "생활화학제품", "기타 재화"]), "보스턴백"), "", "모르면 비워 두고 사람이 고른다");
  assert.equal(suggestNoticeGroup(groups(["기타 재화"]), "보스턴백"), "기타 재화");
  const f = formFromPrepare(groups(["주방용품", "가방(백팩)", "기타 재화"]));
  assert.equal(f.noticeGroup, "가방(백팩)");
  const g = registerGate(groups(["주방용품", "생활화학제품"]), formFromPrepare(groups(["주방용품", "생활화학제품"]))).find((i) => i.id === "notice");
  assert.equal(g?.ok, false);
  assert.match(g?.why ?? "", /고르십시오/);
});

test("상세 내용·검색어 편집 — 바뀐 블록만 보내고, 빈 블록은 '빠진 내용'으로", () => {
  const content = [
    { block: "points" as const, label: "핵심 셀링포인트", lines: ["가볍다"], from: "generated" as const, source: null, quotes: [] },
    { block: "size" as const, label: "사이즈·규격", lines: ["가로 · 39cm"], from: "generated" as const, source: null, quotes: [] },
    { block: "usage" as const, label: "사용 방법", lines: [], from: null, source: null, quotes: [] },
  ];
  const base = contentFormFrom(content);
  assert.equal(contentDiff(base, { ...base }), null);
  assert.deepEqual(contentDiff(base, { ...base, usage: " 지퍼를 연다 \n\n 넣는다" }), { usage: ["지퍼를 연다", "넣는다"] });
  assert.equal(tagsDiff(["가방", "보스턴백"], "가방, 보스턴백"), null);
  assert.deepEqual(tagsDiff(["가방"], "가방\n여행가방"), ["가방", "여행가방"]);
  const miss = contentMissing(content).map((m) => m.label);
  assert.deepEqual(miss, ["핵심 셀링포인트", "사용 방법"]);
  // 대표이미지·사진·사양표 부족은 등록을 막는다 — 빨간 목록으로, 사진 칸으로 이동
  const block = previewBlocking({ html: "", heroImage: null, detailImages: [], spec: {}, summary: null, highlights: [], missing: ["대표이미지 — 쿠팡은 대표이미지 없이 등록되지 않습니다"], overriddenSpec: [] });
  assert.equal(block[0]?.anchor, "w-photos");
});
