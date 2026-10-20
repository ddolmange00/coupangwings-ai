import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  ALL_CARS,
  NOT_PROVIDED,
  QUALITY_STANDARD,
  autofillRegistration,
  cautionLines,
  countryExact,
  cutOcrValue,
  gateSummary,
  noticePhotos,
  notProvidedSource,
  ocrValue,
  sourceReads,
  summarizeAutofill,
  titleColors,
  titleCount,
  type AutofillFacts,
  type SupplierReadView,
} from "../lib/registrationAutofill.ts";
import { runSupplierRead, type ContentFetch } from "../lib/supplierRead.ts";
import { normalizeAttributeValue } from "../lib/coupangAttributes.ts";
import { readDraft, saveDraft, saveRegistration, saveRegistrationIf, type DraftSection, type ProductDraft } from "../lib/productDraft.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import { renderDraft } from "../lib/draftRender.ts";
import type { AutofillDraftResult, RegisterPrepare } from "../ui/src/lib/api/contract/drafts.ts";
import { noticeProblems, noticeSuggestion } from "../ui/src/lib/api/contract/productNotices.ts";
import { emptyRegistration, liveAutoMarks, mergeRegistration, parseRegistration, type DraftRegistration } from "../ui/src/lib/api/contract/registration.ts";
import { isCountryName } from "../ui/src/lib/api/contract/specValues.ts";
import { formFromPrepare, noticeGroupWords, noticeImages, noticeInputs, registrationOf, selectedNoticeCategory } from "../ui/src/lib/review/register.ts";

/**
 * 빈 칸 자동 채우기 — 재료 모양은 운영 등록 준비 응답(2026-10-11 승인 초안 12건, GET /api/v2/register/prepare)을 줄여 옮겼다.
 * 쿠팡 고시 항목 이름·필수 구매옵션 단위는 그 응답 그대로다.
 */

const NOW = "2026-10-11T00:00:00.000Z";
const PHONE = "010-0000-0000";
const F = (name: string) => ({ name, required: true });
const GROUP = {
  bag: { name: "가방", fields: ["종류", "소재", "색상", "크기", "제조자(수입자)", "제조국", "취급시 주의사항", "품질보증기준", "A/S 책임자와 전화번호"].map(F) },
  fashion: { name: "패션잡화(모자/벨트/액세서리 등)", fields: ["종류", "소재", "치수", "제조자(수입자)", "제조국", "취급시 주의사항", "품질보증기준", "A/S 책임자와 전화번호"].map(F) },
  kids: { name: "어린이제품", fields: ["품명 및 모델명", "KC 인증정보", "크기", "중량", "색상", "재질", "사용연령 또는 권장사용연령", "크기∙체중의 한계", "동일모델의 출시년월", "제조자(수입자)", "제조국", "취급방법 및 취급시 주의사항, 안전표시", "품질보증기준", "A/S 책임자와 전화번호"].map(F) },
  other: { name: "기타 재화", fields: ["품명 및 모델명", "인증/허가 사항", "제조국(원산지)", "제조자(수입자)", "소비자상담 관련 전화번호"].map(F) },
  car: {
    name: "자동차용품 (자동차부품/기타 자동차용품 등)",
    fields: ["품명 및 모델명", "동일모델 출시년월", "KC 인증정보(자동차관리법에 따른 자기인증 대상 자동차부품에 한함)", "제조자(수입자)", "제조국", "크기", "적용차종", "제품사용으로 인한 위험 및 유의사항(연료절감장치에 한함)", "품질보증기준", "검사합격증 번호 (대기환경보전법에 따른 첨가제·촉매제에 한함)", "A/S 책임자와 전화번호"].map(F),
  },
  kitchen: { name: "주방용품", fields: ["품명 및 모델명", "재질", "구성품", "크기", "출시년월", "제조자(수입자)", "제조국", "수입신고 문구 여부", "품질보증기준", "A/S 책임자와 전화번호"].map(F) },
};
const ATTR = {
  color: { name: "색상", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] as string[] },
  fashionSize: { name: "패션의류/잡화 사이즈", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] as string[] },
  size: { name: "사이즈", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] as string[] },
  qty: { name: "수량", hint: null, dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스", "세트"], inputValues: [] as string[] },
  perPack: { name: "개당 수량", hint: null, dataType: "NUMBER", basicUnit: "개", usableUnits: ["개입", "롤", "매", "매입", "세트"], inputValues: [] as string[] },
};

type Over = Partial<Omit<RegisterPrepare, "source" | "meta">> & {
  source?: Partial<RegisterPrepare["source"]>;
  groups?: { name: string; fields: { name: string; required: boolean }[] }[];
  attrs?: NonNullable<RegisterPrepare["meta"]>["mandatoryAttributes"];
};

function prep(o: Over = {}): RegisterPrepare {
  const groups = o.groups ?? [GROUP.other];
  const { source, groups: _g, attrs, ...rest } = o;
  return {
    draftId: "supply:68173981@2026-10-05", no: "68173981", market: "supply", title: "원문", categoryCode: "69284", predictedCategory: { id: "69284", name: "여성토트백" }, categoryPredictionError: null,
    source: {
      costPrice: 13_400, costNote: null, shippingFee: 0, shippingBearer: "S", inventory: 50, priceSupply: 13_400, priceDome: 12_000, domeMoq: 1, apiModel: "해당없음",
      imageReusable: true, heroImage: "https://img/h.jpg", categoryPath: ["패션잡화", "여성가방", "토트백"],
      supplierFacts: { countryRaw: "수입산_아시아_중국", countryName: "중국", manufacturer: "", model: "해당없음" },
      ...source,
    },
    spec: { madeIn: "중국" },
    meta: {
      mandatoryAttributes: attrs ?? [ATTR.color, ATTR.fashionSize],
      noticeGroups: groups.map((g) => g.name),
      noticeCategories: groups,
      certifications: [],
      allowSingleItem: true,
    },
    margin: null,
    sellPrice: 24_020,
    priceRequired: null,
    sale: { basis: "same", basisLabel: "동일상품", minMarginPrice: 18_000, minMarginRate: 0.1, resaleMinimum: null, judgement: "추천", reason: "시험" },
    blockers: [],
    options: null,
    optionsError: null,
    titleCheck: { supplier: "원문", suggested: "대형 토트백 대용량 캔버스 가방", removed: [], problems: [] },
    legal: { hits: [], certNeeded: false },
    hero: { url: "https://img/h.jpg", width: 800, height: 800, problems: [], warnings: [] },
    imageScan: { scannedAt: NOW, model: "m", urls: ["https://img/h.jpg", "https://img/a.jpg", "https://img/b.jpg"], hero: null, findings: [], error: null },
    shipping: { outboundDays: 2, basis: "시험", warning: null, vacation: null, supplier: "공급사", extraFee: { jeju: null, islands: null } },
    policy: { initialFee: 3000, returnFee: 3000, outboundDays: 2, phone: PHONE },
    registrationImages: ["https://img/a.jpg", "https://img/b.jpg"],
    extraImageCheck: [],
    ...rest,
  } as unknown as RegisterPrepare;
}

const facts = (o: Partial<AutofillFacts> = {}): AutofillFacts => ({ supplyNo: "68173981", mode: "domestic", ocr: [], detail: {}, supplier: null, ...o });
const run = (p: RegisterPrepare, saved: DraftRegistration | null = null, f: Partial<AutofillFacts> = {}) => autofillRegistration(p, saved, facts(f), NOW);
const leftOf = (r: ReturnType<typeof run>, field: string) => r.left.find((l) => l.field === field);
const titled = (suggested: string) => ({ titleCheck: { supplier: "원문", suggested, removed: [], problems: [] } });

/** 공급사 상세 글·사진을 다 읽은 기록(사진 3장) — 항목 말 없음 */
const FULL: SupplierReadView = {
  descOk: true,
  desc: [{ key: "item", text: "튼튼하고 가벼운 가방입니다" }, { key: "deli", text: "평일 오후 2시 이전 주문 당일 출고" }],
  images: [
    { url: "https://cdn/1.jpg", section: "item", ok: true, lines: ["넉넉한 수납"] },
    { url: "https://cdn/2.jpg", section: "item", ok: true, lines: ["가벼운 무게"] },
    { url: "https://cdn/3.jpg", section: "deli", ok: true, lines: ["배송 안내"] },
  ],
  total: 3,
  covered: 3,
  error: null,
};
const PHOTOS_READ = [{ url: "https://img/a.jpg", lines: ["튼튼한 가방"] }, { url: "https://img/b.jpg", lines: ["넉넉한 수납"] }];

// ─────────────────────────────────────────────────────────────────────────
// 모델명 · 원산지 · 제조자 — 사진 글자 값 자르기(H2) · 공급사 제조사(M1) · 수입원(L5) · 사람 값(L4)
// ─────────────────────────────────────────────────────────────────────────

test("M7 모델명 — 판매자 품번 DG-번호, 고시 '품명 및 모델명'은 저장하지 않고 등록 화면이 '(판매자 품번 …)'으로 만든다", () => {
  const p = prep({ groups: [GROUP.kids, GROUP.other], ...titled("주방 정리 수납함"), attrs: [], source: { categoryPath: ["생활용품", "수납"] } });
  const r = run(p);
  assert.equal(r.registration.spec.modelNo, "DG-68173981");
  assert.equal(r.registration.auto?.["spec.modelNo"]?.source, "판매자 품번(공급사 상품번호)");
  assert.equal(r.registration.notice?.values["품명 및 모델명"], undefined, "저장하지 않는다");
  const f = formFromPrepare(p, r.registration);
  assert.equal(noticeInputs(p, f).find((n) => n.name === "품명 및 모델명")?.content, "주방 정리 수납함 (판매자 품번 DG-68173981)");
  // 사람이 상품명을 고치면 고시도 따라간다
  const edited = { ...f, title: "주방 수납함 대형" };
  assert.equal(noticeInputs(p, edited).find((n) => n.name === "품명 및 모델명")?.content, "주방 수납함 대형 (판매자 품번 DG-68173981)");
  assert.equal(noticeSuggestion("품명 및 모델명", { title: "수저통", spec: { modelNo: "A1" }, certification: "" }), "수저통 (모델명 A1)");
  assert.equal(noticeSuggestion("품명", { title: "원목 의자", spec: {}, certification: "" }), "원목 의자", "'품명'도 상품명으로 그때그때");
});

test("M7 상세페이지 사양표 — 모델 칸이 판매자 품번이면 '모델명'이 아니라 '판매자 품번'", () => {
  const d = { id: "supply:1@x", keyword: "k", title: "t", supplySource: "도매매", supplyNo: "1", supplyUrl: "u", supplyCost: 1, priceBasis: "band", price: { low: 1, mid: 1, high: 1, floor: 1 }, marginRate: 0.2,
    evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "x" },
    sections: [{ kind: "image", heading: "대표이미지", body: "https://img/h.jpg", from: "supply" }, { kind: "image", heading: "상품 사진", body: "https://img/a.jpg", from: "supply" }] as DraftSection[],
    status: "approved", reviewNotes: null, createdAt: "x", updatedAt: "x", reviewedAt: null } as ProductDraft;
  const dg = renderDraft(d, { spec: { modelNo: "DG-1" } }).html;
  assert.match(dg, />판매자 품번<\/th>[^]*?DG-1/);
  assert.doesNotMatch(dg, />모델명<\/th>/);
  assert.match(renderDraft(d, { spec: { modelNo: "KK-901" } }).html, />모델명<\/th>/);
});

test("H2 사진 글자 값 — 다음 라벨 · ' / ' · '|' · 두 칸 띄움에서 자르고, 쌍점이 남으면 버린다", () => {
  assert.equal(cutOcrValue("HLB-2016  제조국: 중국"), "HLB-2016");
  assert.equal(cutOcrValue("HLB-2016 제조국: 중국"), "HLB-2016");
  assert.equal(cutOcrValue("중국 / 재질 : PP"), "중국");
  assert.equal(cutOcrValue("중국 | 재질 : PP"), "중국");
  assert.equal(cutOcrValue("a:b"), null);
  const line = ["모델명: HLB-2016  제조국: 중국 | 재질: PP / 제조사: (주)한담컴퍼니"];
  const ocr = [{ url: "x", lines: line }];
  assert.equal(ocrValue(ocr, /모델\s*명/, (v) => v)?.value, "HLB-2016");
  assert.equal(ocrValue(ocr, /제조\s*국/, countryExact)?.value, "중국");
  assert.equal(ocrValue(ocr, /제조\s*사/, (v) => v)?.value, "(주)한담컴퍼니");
  // 여러 항목 한 줄에서 모델명 자리에 상품명이 붙은 것은 모델명이 아니다
  const r = run(prep(), null, { ocr: [{ url: "x", lines: ["모델명 : 미니 화장품 파우치  색상: 블랙"] }] });
  assert.equal(r.registration.spec.modelNo, "DG-68173981");
});

test("모델명 — 쓸 만한 공급사 모델명 → 사진 글자 → 판매자 품번, 해외 초안은 품번을 붙이지 않는다", () => {
  assert.equal(run(prep({ source: { supplierFacts: { countryRaw: "", countryName: "", manufacturer: "", model: "KK-901" } } })).registration.spec.modelNo, "KK-901");
  const photo = run(prep(), null, { ocr: [{ url: "https://img/a.jpg", lines: ["모델명 : HLB-2016  제조국 : 중국"] }] });
  assert.equal(photo.registration.spec.modelNo, "HLB-2016");
  assert.match(photo.registration.auto?.["spec.modelNo"]?.source ?? "", /사진 글자 "모델명 : HLB-2016/);
  const overseas = run(prep(), null, { mode: "overseas_proxy" });
  assert.equal(overseas.registration.spec.modelNo, undefined);
  assert.match(leftOf(overseas, "spec.modelNo")?.reason ?? "", /해외/);
});

test("H2 원산지 — 나라 이름과 정확히 같을 때만(공급사·사진 글자), 대륙·'수입산'·시군구·'중국산 제품'은 아니다", () => {
  const p = (countryName: string, countryRaw: string) => prep({ spec: {}, source: { supplierFacts: { countryRaw, countryName, manufacturer: "", model: "" } } });
  const fromSupplier = run(p("베트남", "수입산_아시아_베트남"));
  assert.equal(fromSupplier.registration.spec.madeIn, "베트남");
  assert.match(fromSupplier.registration.auto?.["spec.madeIn"]?.source ?? "", /공급사 원산지.*수입산_아시아_베트남/);
  assert.equal(run(p("아시아", "수입산_아시아")).registration.spec.madeIn, undefined);
  assert.match(leftOf(run(p("아시아", "수입산_아시아")), "spec.madeIn")?.reason ?? "", /수입산_아시아/);
  assert.equal(run(p("수입산", "수입산__"), null, { ocr: [{ url: "x", lines: ["제조국(원산지) : 중국  재질: PP"] }] }).registration.spec.madeIn, "중국");
  assert.equal(run(p("수입산", "수입산__"), null, { ocr: [{ url: "x", lines: ["원산지: 중국산 제품"] }] }).registration.spec.madeIn, undefined);
  assert.equal(countryExact("중국산"), "중국");
  assert.equal(countryExact("강릉시"), null);
  assert.equal(countryExact("아시아"), null);
  assert.equal(countryExact("방글라데시"), "방글라데시");
  assert.equal(isCountryName("방글라데시"), true);
  const city = run(prep({ spec: { madeIn: "강릉시" } }));
  assert.equal(city.registration.spec.madeIn, undefined);
  assert.ok(city.warnings.some((w) => /강릉시/.test(w)));
});

test("L4 사람이 저장한 사양은 이상해 보여도 바꾸지 않고 경고만", () => {
  const saved: DraftRegistration = { ...emptyRegistration(NOW), category: { code: "69284", name: "여성토트백", how: "human" }, spec: { modelNo: "1", madeIn: "강릉시", maker: "중국OEM" } };
  const r = run(prep({ spec: {} }), saved);
  assert.deepEqual(r.registration.spec, { modelNo: "1", madeIn: "강릉시", maker: "중국OEM" });
  assert.equal(r.warnings.filter((w) => /사람이 넣은 값이라 바꾸지 않았습니다/.test(w)).length, 3);
});

test("M1·L5 제조자 — 공급사 값이 회사가 아니면(OEM·협력사) 미제공이 아니라 '확인', 수입원은 제조자가 아니다, 한 회사·40자 이하만", () => {
  const p = (manufacturer: string) => prep({ spec: { madeIn: "중국" }, source: { supplierFacts: { countryRaw: "", countryName: "", manufacturer, model: "" } } });
  assert.equal(run(p("(주)한담컴퍼니")).registration.spec.maker, "(주)한담컴퍼니");
  const oem = run(p("중국OEM"), null, { ocr: PHOTOS_READ, supplier: FULL });
  assert.equal(oem.registration.spec.maker, undefined);
  assert.equal(leftOf(oem, "notice.values.제조자(수입자)")?.reason, "공급사 값 '중국OEM'는 제조사 이름이 아님 — 확인");
  assert.ok(!oem.filled.some((f) => f.value === NOT_PROVIDED));
  assert.equal(run(p(""), null, { ocr: [{ url: "x", lines: ["수입원 : (주)한담무역"] }] }).registration.spec.maker, undefined, "수입원은 제조자가 아니다");
  assert.equal(run(p(""), null, { ocr: [{ url: "x", lines: ["제조사: (주)한담컴퍼니 / 원산지: 중국"] }] }).registration.spec.maker, "(주)한담컴퍼니");
  assert.equal(run(p(""), null, { ocr: [{ url: "x", lines: ["제조사: (주)가나산업, (주)다라무역"] }] }).registration.spec.maker, undefined, "회사 둘");
  assert.equal(run(p(""), null, { ocr: [{ url: "x", lines: [`제조사: (주)${"가".repeat(45)}산업`] }] }).registration.spec.maker, undefined, "40자 넘음");
});

test("사람이 저장한 값은 덮지 않는다 · L6 같은 결과로 다시 돌리면 바뀐 것이 없다(사유 글 차이는 무시)", () => {
  const p = prep({ groups: [GROUP.bag, GROUP.fashion, GROUP.other], attrs: [ATTR.color, { ...ATTR.fashionSize, inputValues: ["FREE", "S", "M"] }] });
  const saved: DraftRegistration = {
    ...emptyRegistration(NOW),
    category: { code: "69284", name: "여성토트백", how: "human" },
    spec: { modelNo: "ABC-1" },
    attributes: { 색상: "블랙", "패션의류/잡화 사이즈": "M" },
    notice: { group: "가방", values: { 품질보증기준: "구입 후 1년" }, references: {} },
  };
  const r = run(p, saved);
  assert.equal(r.registration.spec.modelNo, "ABC-1");
  assert.equal(r.registration.attributes["패션의류/잡화 사이즈"], "M");
  assert.equal(r.registration.notice?.values["품질보증기준"], "구입 후 1년");
  assert.equal(r.registration.category?.how, "human");
  const again = run(p, r.registration);
  assert.equal(again.changed, false);
  // 못 읽은 사진 수만 달라진 다시 시도 사유 → 저장할 것이 아니다
  const partial = (covered: number) => ({ supplier: { ...FULL, covered, images: FULL.images.map((i, n) => ({ ...i, ok: n < covered })) }, ocr: PHOTOS_READ });
  const first = run(p, r.registration, partial(1));
  assert.match(leftOf(first, "notice.values.취급시 주의사항")?.reason ?? "", /3장 중 1장만 읽음/);
  const second = run(p, first.registration, partial(2));
  assert.equal(second.changed, false);
});

// ─────────────────────────────────────────────────────────────────────────
// 필수 구매옵션 — 개수 · FREE(M3) · 색(M4) · 옵션 못 읽음(M2)
// ─────────────────────────────────────────────────────────────────────────

test("마스크 '10개' — 개당 수량 10개입(쿠팡 단위로), 수량은 상품명으로 채우지 않는다 · 상품명 색 하나(투명)", () => {
  const p = prep({ attrs: [ATTR.perPack, ATTR.qty, ATTR.color], ...titled("투명 위생 플라스틱 조리용 주방 마스크 10개"), spec: { modelNo: "(BD-4670)", madeIn: "중국" } });
  const r = run(p);
  assert.equal(r.registration.attributes["개당 수량"], "10개입");
  assert.equal(r.registration.auto?.["attributes.개당 수량"]?.source, '상품명 "10개"');
  assert.equal(r.registration.attributes["수량"], undefined);
  assert.equal(formFromPrepare(p, r.registration).attrs["수량"], "1개");
  assert.equal(r.registration.attributes["색상"], "투명");
  assert.equal(r.registration.auto?.["attributes.색상"]?.source, "상품명");
  assert.equal(titleCount("마스크 10개 2세트 5개"), "ambiguous");
  assert.equal(titleCount("1박2일 여행가방"), null);
  assert.deepEqual(titleCount("도어가드 4p"), { n: 4, word: "p" });
});

test("M2 옵션을 못 읽으면 색상·사이즈·개당 수량을 채우지 않는다(다시 시도)", () => {
  const r = run(prep({ optionsError: "조합 \"05\" 의 hid=\"2\"", attrs: [ATTR.color, ATTR.fashionSize, ATTR.perPack], ...titled("블랙 카드지갑 10개") }));
  for (const name of ["색상", "패션의류/잡화 사이즈", "개당 수량"]) {
    assert.equal(r.registration.attributes[name], undefined, name);
    const l = leftOf(r, `attributes.${name}`);
    assert.match(l?.reason ?? "", /^옵션을 못 읽음.*· 다시 시도$/);
    assert.equal(l?.retry, true);
  }
});

test("M3 가방 FREE — 쿠팡 값 목록이든 자유 입력이든 '사이즈 없는 잡화'이고 사이즈 말이 없을 때만", () => {
  const options = { sets: [{ name: "색상", values: ["녹색", "연보라색"] }], items: [
    { key: "00", values: ["녹색"], label: "녹색", addPrice: 0, stock: 5, sellable: true, hidden: false },
    { key: "01", values: ["연보라색"], label: "연보라색", addPrice: 0, stock: 5, sellable: true, hidden: false },
  ] };
  const listed = run(prep({ options, attrs: [ATTR.color, { ...ATTR.fashionSize, inputValues: ["FREE", "S", "M", "L"] }] }));
  assert.equal(listed.registration.attributes["패션의류/잡화 사이즈"], "FREE");
  assert.equal(listed.registration.attributes["색상"], undefined, "색상은 옵션 단계가 맡는다");
  const free = run(prep({ options }));
  assert.equal(free.registration.attributes["패션의류/잡화 사이즈"], "FREE");
  assert.equal(free.registration.auto?.["attributes.패션의류/잡화 사이즈"]?.source, "사이즈 없는 잡화 — FREE");
  // 사이즈 말 — 옵션 M·L / 상품명 '사이즈 95' / 신발 230mm — 값 목록에 FREE 가 있어도 넣지 않는다
  for (const o of [
    { options: { sets: [{ name: "사이즈", values: ["M", "L"] }], items: [] } },
    { ...titled("에코백 사이즈 95") },
    { ...titled("슈즈 파우치 230mm") },
  ] as Over[]) {
    const r = run(prep({ ...o, attrs: [{ ...ATTR.fashionSize, inputValues: ["FREE"] }] }));
    assert.equal(r.registration.attributes["패션의류/잡화 사이즈"], undefined, JSON.stringify(o));
    assert.match(leftOf(r, "attributes.패션의류/잡화 사이즈")?.reason ?? "", /사이즈 말/);
  }
  // 잡화가 아니면 값 목록에 FREE 가 있어도 넣지 않는다
  const notGoods = run(prep({ source: { categoryPath: ["생활용품", "수납"] }, predictedCategory: { id: "69284", name: "수납함" }, ...titled("주방 수납함"), attrs: [{ ...ATTR.fashionSize, inputValues: ["FREE"] }] }));
  assert.equal(notGoods.registration.attributes["패션의류/잡화 사이즈"], undefined);
});

test("M4 색상 — 여러 색이면 사람이(혼합색상 쓰지 않음), 꾸밈말이 붙은 색 말은 색이 아니다", () => {
  assert.deepEqual(titleColors("블루 라이트 차단 안경"), []);
  assert.deepEqual(titleColors("레드 와인 잔"), []);
  assert.deepEqual(titleColors("골드 키위 1kg"), []);
  assert.deepEqual(titleColors("반투명 그린티 컵"), []);
  assert.deepEqual(titleColors("투명 위생 마스크").map((c) => c.word), ["투명"]);
  assert.deepEqual(titleColors("안경 케이스 (블루) 라이트형").map((c) => c.word), ["블루"], "괄호 안이면 색");
  assert.deepEqual(titleColors("색상 블랙 라이트 키링").map((c) => c.word), ["블랙"], "'색상' 뒤면 색");
  assert.deepEqual(titleColors("블랙 화이트 검정 클립보드").map((c) => c.canon), ["블랙", "화이트"]);
  const many = run(prep({ spec: { madeIn: "중국" }, attrs: [{ ...ATTR.color, inputValues: [] }], ...titled("클립보드 블랙 화이트 레드") }));
  assert.equal(many.registration.attributes["색상"], undefined);
  assert.match(leftOf(many, "attributes.색상")?.reason ?? "", /색이 여러 개/);
  const specMany = run(prep({ spec: { madeIn: "중국", color: "블랙,화이트,레드" }, attrs: [{ ...ATTR.color, inputValues: ["블랙", "혼합색상"] }] }));
  assert.equal(specMany.registration.attributes["색상"], undefined, "값 목록에 혼합색상이 있어도 쓰지 않는다");
  const blueLight = run(prep({ spec: { madeIn: "중국" }, attrs: [ATTR.color], ...titled("블루 라이트 차단 안경") }));
  assert.equal(blueLight.registration.attributes["색상"], undefined);
});

// ─────────────────────────────────────────────────────────────────────────
// 고시 그룹 — 동점 · '기타 재화'(H3)
// ─────────────────────────────────────────────────────────────────────────

test("고시 그룹 동점 — 카테고리 경로의 가장 깊은 마디와 맞는 그룹, 같은 깊이면 사람이", () => {
  const r = run(prep({ groups: [GROUP.bag, GROUP.fashion, GROUP.other] }));
  assert.equal(r.registration.notice?.group, "가방");
  assert.match(r.registration.auto?.["notice.group"]?.source ?? "", /여성가방/);
  const tie = run(prep({ groups: [GROUP.bag, GROUP.fashion, GROUP.other], source: { categoryPath: ["패션잡화 가방"] } }));
  assert.equal(tie.registration.notice, null);
  assert.match(leftOf(tie, "notice.group")?.reason ?? "", /가방 · 패션잡화/);
});

test("H3 '기타 재화' — 다른 후보가 어린이제품뿐이고 아동 표지가 없을 때만. 다른 그룹이 있거나 해외 초안 경로가 없으면 사람이", () => {
  const kidsOrOther = (title: string, path = ["생활용품"]) => run(prep({ groups: [GROUP.kids, GROUP.other], attrs: [], ...titled(title), source: { categoryPath: path }, predictedCategory: { id: "69284", name: "수납함" } }));
  assert.equal(kidsOrOther("주방 수납함").registration.notice?.group, "기타 재화");
  assert.match(kidsOrOther("주방 수납함").registration.auto?.["notice.group"]?.source ?? "", /어린이제품이\(가\) 아님/);
  assert.equal(kidsOrOther("유아 식판 수납함").registration.notice, null);
  assert.equal(kidsOrOther("수납함", ["출산/유아동", "수유용품"]).registration.notice, null);
  assert.equal(kidsOrOther("어린이 블록 장난감").registration.notice?.group, "어린이제품");
  // 카드홀더 — 자동차용품·어린이제품·기타 재화 중 맞는 그룹이 없고 차량·아동 표지도 없다 → '기타 재화'(2026-10-20 — 판정 그룹 확대)
  const card = run(prep({ groups: [GROUP.car, GROUP.kids, GROUP.other], attrs: [], source: { categoryPath: ["디지털/가전", "휴대폰액세서리"] }, predictedCategory: { id: "62681", name: "기타 휴대폰 액세서리" }, categoryCode: "62681", ...titled("맥세이프 카드홀더") }));
  assert.equal(card.registration.notice?.group, "기타 재화");
  assert.match(card.registration.auto?.["notice.group"]?.source ?? "", /자동차용품.*아님/);
  // 차량 표지가 있으면 자동차용품일 수 있다 → 사람이
  const holder = run(prep({ groups: [GROUP.car, GROUP.kids, GROUP.other], attrs: [], source: { categoryPath: ["디지털/가전", "휴대폰액세서리"] }, predictedCategory: { id: "62681", name: "기타 휴대폰 액세서리" }, categoryCode: "62681", ...titled("차량용 휴대폰 거치대") }));
  assert.equal(holder.registration.notice, null);
  assert.match(leftOf(holder, "notice.group")?.reason ?? "", /자동차용품/);
  // 가구·기타 재화 — 가구 표지가 없으면 '기타 재화'(서랍 칸막이 실측), 있으면 사람이
  const furniture = (title: string) => run(prep({ groups: [{ name: "가구(침대 / 소파 / 싱크대 / DIY제품 등)", fields: ["품명", "KC 인증정보", "색상", "구성품", "주요 소재", "제조자(수입자)", "제조국", "크기", "배송·설치비용", "품질보증기준", "A/S 책임자와 전화번호"].map(F) }, GROUP.other], attrs: [], source: { categoryPath: ["생활용품", "수납/정리"] }, predictedCategory: { id: "64550", name: "서랍칸막이/속옷정리" }, ...titled(title) }));
  assert.equal(furniture("서랍 칸막이 수납 칸막이").registration.notice?.group, "기타 재화");
  assert.equal(furniture("조립식 철제 선반").registration.notice, null);
  const overseas = run(prep({ groups: [GROUP.kids, GROUP.other], attrs: [], source: { categoryPath: [] }, ...titled("수납함") }), null, { mode: "overseas_proxy" });
  assert.equal(overseas.registration.notice, null);
  assert.match(leftOf(overseas, "notice.group")?.reason ?? "", /해외 초안/);
  assert.ok(noticeGroupWords("의류").includes("의류"), "'의류'가 '의'로 줄지 않는다");
});

test("기타 재화 — 원산지·제조자·연락처·인증은 제안값, 모델명은 판매자 품번 → 고시 통과", () => {
  const p = prep({ groups: [GROUP.kids, GROUP.other], attrs: [], spec: { madeIn: "중국", maker: "KLAND" }, source: { categoryPath: ["디지털/가전"] }, predictedCategory: { id: "62681", name: "휴대폰 액세서리" }, ...titled("맥세이프 카드홀더 자석 카드지갑") });
  const r = run(p);
  assert.equal(r.registration.notice?.group, "기타 재화");
  const f = formFromPrepare(p, r.registration);
  assert.deepEqual(noticeProblems(selectedNoticeCategory(p, f), noticeInputs(p, f), noticeImages(p)), []);
  const g = gateSummary(p, r.registration);
  assert.ok(!g.blockers.some((b) => ["notice", "modelNo", "madeIn", "attributes"].includes(b.id)), JSON.stringify(g.blockers));
});

test("가방 그룹 — 종류·색상(옵션 값)·소재·품질보증기준을 채우고, 크기는 사양 제안값", () => {
  const options = { sets: [{ name: "옵션", values: ["블랙", "그레이"] }], items: [
    { key: "00", values: ["블랙"], label: "블랙", addPrice: 0, stock: 5, sellable: true, hidden: false },
    { key: "01", values: ["그레이"], label: "그레이", addPrice: 0, stock: 5, sellable: true, hidden: false },
  ] };
  const p = prep({
    groups: [GROUP.bag, GROUP.fashion, GROUP.kids, GROUP.other], options,
    predictedCategory: { id: "69830", name: "보스톤가방" }, categoryCode: "69830",
    source: { categoryPath: ["스포츠/레저", "골프", "골프백", "보스턴백"] },
    spec: { madeIn: "중국", maker: "디에이치트레이딩", material: "폴리에스터", size: "50x30x25cm" },
    ...titled("1박2일 여행가방 보스턴백 폴딩백"),
  });
  const r = run(p);
  const v = r.registration.notice?.values ?? {};
  assert.equal(r.registration.notice?.group, "가방");
  assert.equal(v["종류"], "보스톤가방");
  assert.equal(v["색상"], "블랙, 그레이");
  assert.equal(v["소재"], "폴리에스터");
  assert.equal(v["크기"], undefined);
  assert.equal(noticeInputs(p, formFromPrepare(p, r.registration)).find((n) => n.name === "크기")?.content, "50x30x25cm");
  assert.equal(v["품질보증기준"], QUALITY_STANDARD);
  assert.equal(leftOf(r, "notice.values.취급시 주의사항")?.retry, true, "공급사 상세를 안 읽었으면 미제공이 아니라 다시 시도");
});

test("M5 자동차용품 — '…에 한함' 항목은 자동으로 '해당 없음'이라 하지 않는다 · 적용차종은 '공용' 표기가 있을 때만", () => {
  const base = { groups: [GROUP.car, GROUP.other], categoryCode: "78730", predictedCategory: { id: "78730", name: "가드용품" }, source: { categoryPath: ["생활용품", "자동차용품", "익스테리어용품", "가드"] }, spec: { modelNo: "차량용품 도어가드", madeIn: "중국" }, attrs: [ATTR.qty] };
  const r = run(prep({ ...base, ...titled("자동차 도어가드 실리콘 문콕방지 범퍼 가드 4p") }));
  const v = r.registration.notice?.values ?? {};
  for (const name of ["KC 인증정보(자동차관리법에 따른 자기인증 대상 자동차부품에 한함)", "제품사용으로 인한 위험 및 유의사항(연료절감장치에 한함)", "검사합격증 번호 (대기환경보전법에 따른 첨가제·촉매제에 한함)"]) {
    assert.equal(v[name], undefined, name);
    assert.match(leftOf(r, `notice.values.${name}`)?.reason ?? "", /자동으로 '해당 없음'이라 하지 않습니다/);
  }
  assert.equal(v["품질보증기준"], QUALITY_STANDARD);
  assert.match(leftOf(r, "notice.values.적용차종")?.reason ?? "", /공용/);
  assert.equal(run(prep({ ...base, ...titled("자동차 도어가드 범용 문콕방지 4p") })).registration.notice?.values["적용차종"], ALL_CARS);
});

// ─────────────────────────────────────────────────────────────────────────
// 고시 사진 참조 · 주의 문구
// ─────────────────────────────────────────────────────────────────────────

test("상품정보고시 사진 — 라벨 3가지 이상 · 등록 사진 안이면 '상세페이지 참조' + 그 사진, 주의 문구 줄은 그 글이 먼저", () => {
  const p = prep({ groups: [GROUP.bag, GROUP.other], spec: { madeIn: "중국", maker: "디에이치트레이딩", size: "30cm" }, predictedCategory: { id: "69284", name: "토트백" }, source: { categoryPath: ["가방"] } });
  const table = { url: "https://img/b.jpg", lines: ["상품정보제공고시", "제조사 디에이치트레이딩", "제조국 중국", "재질 PU", "취급시 주의사항 물세탁 금지"] };
  const r = run(p, null, { ocr: [table, { url: "https://img/a.jpg", lines: [] }] });
  assert.equal(r.registration.notice?.values["소재"], "상세페이지 참조");
  assert.equal(r.registration.notice?.references["소재"], "https://img/b.jpg");
  assert.equal(r.registration.notice?.values["취급시 주의사항"], "취급시 주의사항 물세탁 금지");
  const f = formFromPrepare(p, r.registration);
  assert.deepEqual(noticeProblems(selectedNoticeCategory(p, f), noticeInputs(p, f), noticeImages(p)).filter((x) => /소재|취급/.test(x)), []);
  assert.deepEqual(noticePhotos([{ ...table, url: "http://img/b.jpg" }], noticeImages(p)).map((x) => x.url), ["https://img/b.jpg"]);
  assert.equal(noticePhotos([{ ...table, url: "https://img/other.jpg" }], noticeImages(p)).length, 0);
  assert.equal(noticePhotos([{ url: "https://img/b.jpg", lines: ["취급시 주의사항", "예쁜 가방"] }], noticeImages(p)).length, 0);
  const block = run(p, null, { ocr: [table], detail: { caution: { lines: ["물세탁하지 마십시오", "직사광선을 피하십시오"], from: "generated" } } });
  assert.equal(block.registration.notice?.values["취급시 주의사항"], "물세탁하지 마십시오 / 직사광선을 피하십시오");
  assert.deepEqual(cautionLines([{ url: "x", lines: ["취급시 주의사항", "경고", "보관함 대용량", "소지품을 따로따로 보관해 보세요!", "NO! 신발은 따로 보관하세요"] }]), []);
  assert.equal(cautionLines([{ url: "x", lines: ["직사광선을 피해 서늘한 곳에 보관", "보관 방법: 건조한 곳"] }]).length, 2);
});

// ─────────────────────────────────────────────────────────────────────────
// H1 '공급사 미제공' — 공급사 상세 글 + 상세 사진 **전부**를 읽었는데 없을 때만
// ─────────────────────────────────────────────────────────────────────────

const carPrep = (o: Over = {}) => prep({
  groups: [GROUP.kitchen, GROUP.other], categoryCode: "80644", predictedCategory: { id: "80644", name: "쿠킹호일" },
  source: { categoryPath: ["생활용품", "주방용품", "쿠킹호일"], supplierFacts: { countryRaw: "국산", countryName: "국산", manufacturer: "", model: "상세설명참조" } },
  spec: { madeIn: "국산" }, attrs: [], ...titled("쿠킹호일 30cm"),
  ...o,
});
const RELEASE = "notice.values.출시년월";
const MAKER = "notice.values.제조자(수입자)";

test("H1 미제공 — 공급사 상세 글·사진 N장을 다 읽고 초안 사진 검사도 온전한데 없으면 '공급사 미제공(상세 글·사진 N장 모두 확인)'", () => {
  const r = run(carPrep(), null, { ocr: PHOTOS_READ, supplier: FULL });
  const v = r.registration.notice?.values ?? {};
  for (const name of ["출시년월", "제조자(수입자)", "구성품"]) assert.equal(v[name], NOT_PROVIDED, name);
  assert.equal(r.registration.auto?.[RELEASE]?.source, notProvidedSource(3));
  assert.equal(notProvidedSource(3), "공급사 미제공(상세 글·사진 3장 모두 확인)");
  assert.equal(v["수입신고 문구 여부"], undefined, "수입신고는 미제공으로 채우지 않는다");
  assert.equal(r.left.some((l) => l.retry), false);
  const reads = sourceReads(carPrep(), facts({ ocr: PHOTOS_READ, supplier: FULL }));
  assert.deepEqual([reads.detail.ok, reads.content.ok, reads.scan.ok], [true, true, true]);
});

test("H1 미제공 금지 — 상세 사진을 일부만 읽었으면 'N장 중 M장만 읽음 · 다시 시도'", () => {
  const partial = { ...FULL, covered: 2, images: FULL.images.map((i, n) => ({ ...i, ok: n !== 1 })) };
  const r = run(carPrep(), null, { ocr: PHOTOS_READ, supplier: partial });
  assert.equal(r.registration.notice?.values["출시년월"], undefined);
  const l = leftOf(r, RELEASE)!;
  assert.equal(l.reason, "자료를 못 읽음 — 공급사 상세 사진 3장 중 2장만 읽음 · 다시 시도");
  assert.equal(l.retry, true);
  // covered 가 total 과 같아도 실패한 사진이 섞여 있으면 못 읽은 것이다
  const lying = { ...FULL, images: FULL.images.map((i, n) => ({ ...i, ok: n !== 0 })) };
  assert.match(leftOf(run(carPrep(), null, { ocr: PHOTOS_READ, supplier: lying }), RELEASE)?.reason ?? "", /다시 시도/);
});

test("H1 미제공 금지 — 공급사 상세를 아직 안 읽었거나 상세 글을 못 받았거나 공급사 원문이 없으면 비운다", () => {
  assert.match(leftOf(run(carPrep(), null, { ocr: PHOTOS_READ, supplier: null }), RELEASE)?.reason ?? "", /공급사 상세 글·사진을 아직 읽지 않았습니다 · 다시 시도/);
  assert.match(leftOf(run(carPrep(), null, { ocr: PHOTOS_READ, supplier: { ...FULL, descOk: false, error: "도매꾹 429" } }), RELEASE)?.reason ?? "", /공급사 상세 글을 받지 못했습니다\(도매꾹 429\)/);
  const noFacts = run(carPrep({ source: { categoryPath: ["생활용품", "주방용품"], supplierFacts: undefined } }), null, { ocr: PHOTOS_READ, supplier: FULL });
  assert.match(leftOf(noFacts, MAKER)?.reason ?? "", /getItemView/);
  assert.equal(leftOf(noFacts, MAKER)?.retry, true);
});

test("H1 미제공 금지 — 초안 사진 검사에 오류가 있거나(사진 판독 실패) 검사가 없으면 비운다", () => {
  const err = carPrep({ imageScan: { scannedAt: NOW, model: "m", urls: ["https://img/h.jpg", "https://img/a.jpg", "https://img/b.jpg"], hero: null, findings: [], error: "사진 판독 실패(b.jpg) — 비전 모델 응답 없음" } });
  const r = run(err, null, { ocr: PHOTOS_READ, supplier: FULL });
  assert.equal(r.registration.notice?.values["출시년월"], undefined);
  assert.match(leftOf(r, RELEASE)?.reason ?? "", /이미지 문구 검사.*일부를 읽지 못했습니다.*· 다시 시도/);
  assert.match(leftOf(run(carPrep({ imageScan: null }), null, { supplier: FULL }), RELEASE)?.reason ?? "", /검사를 아직 하지 않았습니다/);
});

test("H1 해외 초안 — 공급사 상세가 없다(다시 시도가 아니라 사람이)", () => {
  const r = run(carPrep({ source: { categoryPath: ["주방용품"], supplierFacts: undefined } }), null, { mode: "overseas_stock", ocr: PHOTOS_READ });
  const l = leftOf(r, RELEASE)!;
  assert.equal(l.reason, "해외 초안 — 공급사 상세 없음 · 직접 넣으십시오");
  assert.equal(l.retry, undefined);
});

test("H1 다 읽었어도 공급사 자료에 그 항목 말이 있으면 미제공이 아니라 사람이 본다 · 주의 문구는 공급사 상세 사진 글자에서", () => {
  const withRelease = { ...FULL, images: [...FULL.images.slice(0, 2), { ...FULL.images[2]!, section: "item", lines: ["제조년월: 별도 표기"] }] };
  const r = run(carPrep(), null, { ocr: PHOTOS_READ, supplier: withRelease });
  assert.match(leftOf(r, RELEASE)?.reason ?? "", /출시년월 표기가 있습니다/);
  const bag = prep({ groups: [GROUP.bag, GROUP.other], spec: { madeIn: "중국", maker: "디에이치", material: "PU", size: "30cm" }, source: { categoryPath: ["가방"] } });
  const caution = { ...FULL, images: [{ url: "https://cdn/1.jpg", section: "item", ok: true, lines: ["세탁 시 변형될 수 있으니 주의하십시오"] }], total: 1, covered: 1 };
  assert.equal(run(bag, null, { ocr: PHOTOS_READ, supplier: caution }).registration.notice?.values["취급시 주의사항"], "세탁 시 변형될 수 있으니 주의하십시오");
  assert.equal(run(bag, null, { ocr: PHOTOS_READ, supplier: FULL }).registration.notice?.values["취급시 주의사항"], NOT_PROVIDED);
});

test("공급사 상세 읽기 — 상세 사진 전부(item·deli·event · 다른 상품 소개 제외) · N/N 기록 · 이미 읽은 사진은 다시 안 읽음 · 실패·중단은 못 읽음", async () => {
  const content: ContentFetch = async () => ({ ok: true, data: { sections: [
    { key: "item", html: "", text: "가방 설명", images: ["https://cdn/1.jpg", "https://cdn/2.jpg"] },
    { key: "deli", html: "", text: "배송", images: ["https://cdn/notice_cs.jpg"] },
    { key: "otherItem", html: "", text: "다른 상품", images: ["https://cdn/other.jpg"] },
  ] } });
  let asked = 0;
  const ok = { content, tiles: async (u: string) => [u], ask: async () => { asked++; return { ok: true as const, text: '{"lines":["글자"]}', model: "m" }; } };
  const r = await runSupplierRead("1", "supply", ok);
  assert.deepEqual([r.descOk, r.total, r.covered, r.error], [true, 3, 3, null]);
  assert.ok(r.images.some((i) => i.url.includes("notice_cs")), "파일명이 안내·CS 여도 읽는다");
  assert.ok(!r.images.some((i) => i.url.includes("other")), "다른 상품 소개는 이 상품 정보가 아니다");
  assert.equal(asked, 3);
  // 다시 읽기 — 끝까지 읽은 사진은 그대로 쓴다
  asked = 0;
  await runSupplierRead("1", "supply", { ...ok, previous: r });
  assert.equal(asked, 0);
  // 한 장 판독 실패 → 2/3
  let n = 0;
  const flaky = await runSupplierRead("1", "supply", { ...ok, ask: async () => (++n <= 2 ? { ok: false as const, reason: "Ollama 응답 없음" } : { ok: true as const, text: '{"lines":[]}', model: "m" }) });
  assert.equal(flaky.covered, 2);
  assert.equal(flaky.error, "사진 3장 중 2장만 읽었습니다");
  // 요청이 끊기면 남은 사진은 못 읽음
  const ctrl = new AbortController();
  ctrl.abort();
  const stopped = await runSupplierRead("1", "supply", { ...ok, signal: ctrl.signal });
  assert.equal(stopped.covered, 0);
  // 상세 글을 못 받았으면 descOk false
  const down = await runSupplierRead("1", "supply", { ...ok, content: async () => ({ ok: false, status: 429, reason: "한도 초과" }) });
  assert.equal(down.descOk, false);
  assert.match(down.error ?? "", /한도 초과/);
});

// ─────────────────────────────────────────────────────────────────────────
// 서버 규격 · 출처 표시 · 카테고리 · 일괄 요약 · 저장 겹침(M6)
// ─────────────────────────────────────────────────────────────────────────

test("채운 구매옵션 값은 서버 규격(normalizeAttributeValue)도 그대로 받는다", () => {
  const cases = [
    run(prep({ attrs: [ATTR.perPack, ATTR.qty], ...titled("주방 마스크 10개") })),
    run(prep({ attrs: [{ ...ATTR.fashionSize, inputValues: ["FREE"] }] })),
    run(prep({ spec: { madeIn: "중국" }, attrs: [ATTR.color], ...titled("투명 지퍼백") })),
  ];
  let n = 0;
  for (const r of cases) {
    for (const fill of r.filled.filter((x) => x.field.startsWith("attributes."))) {
      const a = [ATTR.perPack, ATTR.qty, ATTR.color, ATTR.fashionSize].find((x) => `attributes.${x.name}` === fill.field)!;
      const server = normalizeAttributeValue(fill.value, { attributeTypeName: a.name, dataType: a.dataType, basicUnit: a.basicUnit ?? undefined, usableUnits: a.usableUnits, inputValues: a.name.includes("사이즈") ? ["FREE"] : [] });
      assert.deepEqual(server, { ok: true, value: fill.value }, fill.field);
      n++;
    }
  }
  assert.equal(n, 3);
});

test("출처 표시 — 사람이 그 칸을 고치면 떨어지고, 저장 본문은 표시·못 채운 칸(다시 시도 표시 포함)을 지킨다", () => {
  const p = prep({ groups: [GROUP.kids, GROUP.other], attrs: [], source: { categoryPath: ["생활용품"] } });
  const r = run(p);
  assert.ok(r.registration.auto?.["spec.modelNo"]);
  const parsed = parseRegistration(JSON.parse(JSON.stringify(r.registration)), NOW);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.ok && parsed.value.auto, r.registration.auto);
  assert.deepEqual(parsed.ok && parsed.value.autoLeft, r.registration.autoLeft);
  assert.ok(parsed.ok && parsed.value.autoLeft?.some((l) => l.retry));
  const f = formFromPrepare(p, r.registration);
  assert.ok(registrationOf(p, f, r.registration.auto).auto?.["spec.modelNo"]);
  const edited = registrationOf(p, { ...f, spec: { ...f.spec, modelNo: "REAL-1" } }, r.registration.auto);
  assert.equal(edited.auto?.["spec.modelNo"], undefined);
  assert.ok(edited.auto?.["notice.group"]);
  assert.deepEqual(liveAutoMarks(r.registration.auto, { ...r.registration, notice: { group: "어린이제품", values: {}, references: {} } })["notice.group"], undefined);
  assert.equal(parseRegistration({ auto: { x: { source: 1 } } }).ok, false);
});

test("카테고리 — 저장값이 없으면 추천 카테고리를 저장해야 구매옵션·고시가 화면에 실린다", () => {
  const r = run(prep({ groups: [GROUP.other], attrs: [] }));
  assert.deepEqual(r.registration.category, { code: "69284", name: "여성토트백", how: "predicted" });
  const noMeta = run(prep({ meta: null } as Over));
  assert.equal(noMeta.registration.notice, null);
  assert.ok(leftOf(noMeta, "category"));
});

test("일괄 요약 — 등록 가능·사람 확인만·다시 시도(자료 못 읽음)·공급사 미제공으로 채움·막힘·못 채운 칸", () => {
  const base = { title: "t", ok: true, reason: null, changed: true, filled: [], warnings: [], scan: null, supplierRead: null, logReason: null };
  const full = run(carPrep(), null, { ocr: PHOTOS_READ, supplier: FULL });
  const noRead = run(carPrep(), null, { ocr: PHOTOS_READ, supplier: null });
  const rows: AutofillDraftResult[] = [
    { ...base, id: "a", left: [{ field: "attributes.사이즈", label: "사이즈", reason: "x" }], gate: { registerable: false, humanOnly: false, blockers: [{ id: "attributes", label: "필수 구매옵션", why: "", human: false }, { id: "imageScan", label: "이미지 문구", why: "", human: true }] } },
    { ...base, id: "b", changed: false, left: [], gate: { registerable: false, humanOnly: true, blockers: [{ id: "imageScan", label: "이미지 문구", why: "", human: true }] } },
    { ...base, id: "c", ok: false, reason: "등록 재료 실패", left: [], gate: null },
    { ...base, id: "d", filled: full.filled, left: full.left, gate: null },
    { ...base, id: "e", filled: noRead.filled, left: noRead.left, gate: null },
  ];
  const s = summarizeAutofill(rows);
  assert.equal(s.total, 5);
  assert.equal(s.humanOnly, 1);
  assert.equal(s.notProvided, 1, "다 읽고 미제공으로 채운 초안");
  assert.equal(s.retry, 2, "등록 재료 실패 + 공급사 상세 안 읽음");
  assert.deepEqual(s.blockers, [{ label: "이미지 문구", human: true, count: 2 }, { label: "필수 구매옵션", human: false, count: 1 }]);
});

test("M6 저장 겹침 — 읽은 updatedAt 이 그대로일 때만 저장, 겹치면 이 화면에서 바꾼 칸만 얹어 합친다", () => {
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  const d = { id: "supply:1@x", keyword: "k", title: "t", supplySource: "도매매", supplyNo: "1", supplyUrl: "u", supplyCost: 1, priceBasis: "band", price: { low: 1, mid: 1, high: 1, floor: 1 }, marginRate: 0.2,
    evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "x" }, sections: [], status: "draft", reviewNotes: null, createdAt: "x", updatedAt: "x", reviewedAt: null } as unknown as ProductDraft;
  saveDraft(db, d);
  const first = { ...emptyRegistration("2026-10-11T01:00:00.000Z"), spec: { modelNo: "A" } };
  assert.equal(saveRegistrationIf(db, d.id, first, null), true, "저장값이 없을 때 base null");
  assert.equal(saveRegistrationIf(db, d.id, { ...first, spec: { modelNo: "B" } }, null), false, "이미 저장값이 있는데 base null → 겹침");
  assert.equal(saveRegistrationIf(db, d.id, { ...first, spec: { modelNo: "B" }, updatedAt: "2026-10-11T02:00:00.000Z" }, "2026-10-11T01:00:00.000Z"), true);
  assert.equal(readDraft(db, d.id)?.registration?.spec.modelNo, "B");
  assert.equal(saveRegistrationIf(db, d.id, { ...first, spec: { modelNo: "C" } }, "2026-10-11T01:00:00.000Z"), false, "옛 base");
  saveRegistration(db, d.id, first);
  // 합치기 — 화면은 판매가만 고쳤고, 그 사이 자동 채우기가 모델명·구매옵션을 채웠다
  const base = { ...emptyRegistration("t0"), sellPrice: 10_000 };
  const mine = { ...base, sellPrice: 12_000, updatedAt: "t-mine" };
  const theirs: DraftRegistration = { ...base, spec: { modelNo: "DG-1" }, attributes: { 색상: "투명" }, auto: { "spec.modelNo": { source: "판매자 품번", at: "t1", value: "DG-1" } }, updatedAt: "t1" };
  const merged = mergeRegistration(base, mine, theirs);
  assert.equal(merged.sellPrice, 12_000, "이 화면에서 고친 칸");
  assert.equal(merged.spec.modelNo, "DG-1", "자동 채우기 값은 지킨다");
  assert.equal(merged.attributes["색상"], "투명");
  assert.ok(merged.auto?.["spec.modelNo"]);
  assert.equal(merged.updatedAt, "t1", "다음 저장의 base");
  // 화면이 모델명을 직접 고쳤으면 화면 값 · 표시는 뗀다
  const mine2 = { ...base, spec: { modelNo: "REAL-1" } };
  const merged2 = mergeRegistration(base, mine2, theirs);
  assert.equal(merged2.spec.modelNo, "REAL-1");
  assert.equal(merged2.auto?.["spec.modelNo"], undefined);
});

test("사진 글자 읽기(readImageText) — 받기 실패는 페이지 없이 사유, 조각 하나라도 못 읽으면 ok 아님(읽은 줄은 지킨다) · scanImages 도 같은 함수", async () => {
  const { readImageText, scanImages } = await import("../lib/imageClaims.ts");
  const ask = async (_p: string, b64: string) => (b64 === "bad" ? { ok: false as const, reason: "시간 초과" } : { ok: true as const, text: '{"lines":["줄"]}', model: "m" });
  const thrown = await readImageText("x", { ask, tiles: async () => { throw new Error("HTTP 404"); } });
  assert.deepEqual([thrown.ok, thrown.fetched, thrown.lines.length], [false, false, 0]);
  assert.match(thrown.problems[0] ?? "", /사진을 받지 못했습니다.*HTTP 404/);
  const partial = await readImageText("x", { ask, tiles: async () => ["a", "bad", "c"] });
  assert.deepEqual([partial.ok, partial.fetched, partial.lines], [false, true, ["줄", "줄"]]);
  const scan = await scanImages(null, ["gone", "ok"], { ask, tiles: async (u) => { if (u === "gone") throw new Error("404"); return ["a"]; } });
  assert.deepEqual(scan.lines.map((p) => p.url), ["ok"], "받지 못한 사진은 페이지가 없다");
  assert.match(scan.error ?? "", /사진을 받지 못했습니다/);
});

// ─────────────────────────────────────────────────────────────────────────
// 2026-10-11 운영 일괄 뒤 — 공급사 상세 글 사실 · 다른 상품 목록·정책 문단 빼기 · 큰 사진 조각내기
// ─────────────────────────────────────────────────────────────────────────

test("공급사 상세 글 '라벨: 값' — 라벨이 정확히 같을 때만(안감 재질 ✕), 출처 '공급사 상세 글'", async () => {
  const { descFacts, productDescLines } = await import("../lib/registrationAutofill.ts");
  // 운영 supply:68173981 desc_json 그대로
  const text = "재질: 캔버스\n유행 요소: 자수, 배색\n안감 재질: 안감 천 없음";
  const f = descFacts(productDescLines(text));
  assert.deepEqual(f.material, { value: "캔버스", line: "재질: 캔버스" });
  assert.equal(Object.keys(f).length, 1, "'유행 요소'·'안감 재질'은 항목이 아니다");
  assert.equal(descFacts(["안감 재질: 폴리"]).material, undefined);
  assert.equal(descFacts(["제조국: 중국  재질: PU | 색상: 블랙"]).madeIn?.value, "중국");
  assert.equal(descFacts(["원산지: 중국산 제품"]).madeIn, undefined, "나라 이름과 정확히 같아야");
  assert.equal(descFacts(["출시: 미정"]).release, undefined, "출시는 날짜여야");
  assert.equal(descFacts(["출시년월: 2024.03"]).release?.value, "2024.03");
  const bag = prep({ groups: [GROUP.bag, GROUP.other], spec: { madeIn: "중국" }, source: { categoryPath: ["가방"] } });
  const supplier: SupplierReadView = { ...FULL, desc: [{ key: "item", text }] };
  const r = run(bag, null, { ocr: PHOTOS_READ, supplier });
  assert.equal(r.registration.notice?.values["소재"], "캔버스");
  assert.equal(r.registration.auto?.["notice.values.소재"]?.source, '공급사 상세 글 "재질: 캔버스"');
  // 제조자·원산지도 공급사 상세 글에서(공급사 원문이 비었을 때)
  const p2 = prep({ spec: {}, source: { supplierFacts: { countryRaw: "수입산__", countryName: "수입산", manufacturer: "", model: "" } } });
  const r2 = run(p2, null, { supplier: { ...FULL, desc: [{ key: "item", text: "제조사: (주)한담컴퍼니\n원산지: 베트남" }] } });
  assert.equal(r2.registration.spec.maker, "(주)한담컴퍼니");
  assert.equal(r2.registration.spec.madeIn, "베트남");
  assert.match(r2.registration.auto?.["spec.madeIn"]?.source ?? "", /^공급사 상세 글/);
});

test("다른 상품 목록·교환·반품·배송 안내는 상품 사실이 아니다(운영 supply:36398481 · 36144599 · 29606839)", async () => {
  const { productDescLines, descFacts } = await import("../lib/registrationAutofill.ts");
  const reco = "상품공급사 추천상품\n01\n51594838\n[시즌오프] 겨울 필수품 방한 니트 바라클라바\n1550 원\n02\n42128717\n[시즌오프] 투톤 여성 니트 장갑 재질: 울\n4500 원\n재질: PU\n색상: 블랙";
  assert.deepEqual(productDescLines(reco), ["재질: PU", "색상: 블랙"]);
  assert.equal(descFacts(productDescLines(reco)).material?.value, "PU", "다른 상품 이름 속 '재질: 울'은 쓰지 않는다");
  const policy = "○ 소비자의 단순변심, 구매착오에 따른 청약철회/교환시 왕복배송비 소비자 부담\n&#160; &#160;- 기본 배송비 외에 추가 배송비를 저희(공급업체)가 지불했을 시에는\n○ 고객님 임의반품 금지";
  assert.deepEqual(productDescLines(policy), []);
  assert.deepEqual(productDescLines("당일 오후 4시 이전 주문건에 한해서 당일 로젠택배를 이용해서 발송 처리가 됩니다.\n교환이나 반품시 운임비는 고객 부담입니다.\n구매일로 부터 6개월 이내인 경우 무상 AS 가능하나"), []);
  assert.deepEqual(productDescLines("크기:&#160;30cm"), ["크기: 30cm"], "숫자 문자 참조는 풀어 둔다");
  // 정책 문단은 '주의사항' 표기로도 보지 않는다 → 다 읽었으면 미제공
  const bag = prep({ groups: [GROUP.bag, GROUP.other], spec: { madeIn: "중국", material: "PU", size: "30cm" }, source: { categoryPath: ["가방"] } });
  const r = run(bag, null, { ocr: PHOTOS_READ, supplier: { ...FULL, desc: [{ key: "item", text: policy }] } });
  assert.equal(r.registration.notice?.values["취급시 주의사항"], NOT_PROVIDED);
});

test("큰·긴 상세 사진 조각내기 — 가로 768~1024px · 세로 1,200px 이하 · 겹침 · 투명 배경은 흰색(로컬 이미지)", async () => {
  const sharp = (await import("sharp")).default;
  const { sliceImage, isBlankTile, TILE_MAX_HEIGHT, TILE_MAX_WIDTH, TILE_MIN_WIDTH } = await import("../lib/imageClaims.ts");
  const dims = async (b64: string) => sharp(Buffer.from(b64, "base64")).metadata();
  // 운영 s11.jpg 와 같은 800×21,615 통짜 상세
  const tall = await sharp({ create: { width: 800, height: 21_615, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const tiles = await sliceImage(tall);
  assert.equal(tiles.length, 19);
  for (const t of tiles) {
    const m = await dims(t);
    assert.ok((m.width ?? 0) >= TILE_MIN_WIDTH && (m.width ?? 0) <= TILE_MAX_WIDTH && (m.height ?? 0) <= TILE_MAX_HEIGHT, `${m.width}×${m.height}`);
  }
  assert.equal(await isBlankTile(tiles[0]!), true, "흰 여백 조각");
  // 넓은 사진은 줄인다 · 작은 PNG(330×330, 투명)는 키우고 흰 바탕
  const wide = await sliceImage(await sharp({ create: { width: 3000, height: 1000, channels: 3, background: "#336699" } }).png().toBuffer());
  assert.deepEqual([wide.length, (await dims(wide[0]!)).width], [1, 1024]);
  const clear = await sliceImage(await sharp({ create: { width: 330, height: 330, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
  const m = await dims(clear[0]!);
  assert.deepEqual([m.width, m.height], [768, 768]);
  const px = await sharp(Buffer.from(clear[0]!, "base64")).raw().toBuffer();
  assert.ok(px[0]! > 240, "투명 배경은 흰색으로(검은 바탕 위 검은 글자가 되지 않게)");
  // 무늬가 있는 조각은 비어 있지 않다
  const noise = Buffer.alloc(200 * 200 * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 37) % 256;
  const busy = await sliceImage(await sharp(noise, { raw: { width: 200, height: 200, channels: 3 } }).png().toBuffer());
  assert.equal(await isBlankTile(busy[0]!), false);
});

test("조각 읽기 — 형식 오류는 엄격한 말로 한 번 더, 시간 초과가 되풀이되면 반으로 나눠 다시, 사진당 30조각 넘으면 일부만 읽음, 여백은 묻지 않는다", async () => {
  const { readImageText, MAX_TILES_PER_IMAGE } = await import("../lib/imageClaims.ts");
  const prompts: string[] = [];
  const base = { blank: async (t: string) => t === "blank", split: async (t: string) => (t === "big" ? ["big-top", "big-bottom"] : []) };
  const ask = async (prompt: string, tile: string) => {
    prompts.push(`${tile}:${prompt.includes("반드시") ? "strict" : "normal"}`);
    if (tile === "dense" && !prompt.includes("반드시")) return { ok: true as const, text: '{"lines":["잘린', model: "m" };
    if (tile === "big") return { ok: false as const, reason: "비전 모델(qwen3.5:9b) 응답 없음 — 시간 초과" };
    if (tile === "big-bottom-bad") return { ok: false as const, reason: "시간 초과" };
    return { ok: true as const, text: `{"lines":["${tile}"]}`, model: "m" };
  };
  const r = await readImageText("u", { ...base, ask, tiles: async () => ["blank", "dense", "big"] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines, ["dense", "big-top", "big-bottom"]);
  assert.ok(!prompts.some((p) => p.startsWith("blank")), "여백 조각은 묻지 않는다");
  assert.ok(prompts.includes("dense:strict"), "형식 오류 → 엄격한 말");
  assert.equal(prompts.filter((p) => p === "big:normal").length, 2, "시간 초과는 한 번 더 묻고 그다음 반으로");
  // 반 중 하나라도 못 읽으면 그 사진은 ok 아님
  const half = await readImageText("u", { ask, blank: async () => false, split: async () => ["big-top", "big-bottom-bad"], tiles: async () => ["big"] });
  assert.equal(half.ok, false);
  assert.match(half.problems[0] ?? "", /반으로 나눠도/);
  // 사진당 조각 상한
  const many = await readImageText("u", { ask, blank: async () => false, tiles: async () => Array.from({ length: MAX_TILES_PER_IMAGE + 5 }, (_, i) => `t${i}`) });
  assert.equal(many.ok, false);
  assert.match(many.problems[0] ?? "", /35개 중 30개만/);
});
