import type { RegisterPrepare, RegisterReq, SpecKey, SupplyOptionItem } from "../api/contract/drafts";
import { CERT_EXEMPT_MIN, bundlePrice, titleProblems } from "../api/contract/listingRules.ts";
import { certificationProblem, isDetailReference, noticeProblems, noticeSuggestion, type NoticeInput } from "../api/contract/productNotices.ts";
import { MAX_SALE_ITEMS, parseSaleComposition } from "../api/contract/saleComposition.ts";
import { isRealModel, isRealSpecValue } from "../api/contract/specValues.ts";
import { MAX_ATTRIBUTE_VALUE, MAX_EXTRA_IMAGES, liveAutoMarks, sellerModelCode, type AutoMark, type DraftRegistration } from "../api/contract/registration.ts";
import { TRADEMARK_ACK_MIN, hitSummary, trademarkAckMissing, trademarkBlocks, trademarkGates } from "../api/contract/trademark.ts";

/**
 * S8 등록 게이트 — 화면에서 먼저 막는 체크(ui/README.md S8 "등록 게이트 체크"). 순수 함수(시험 대상).
 * 🔴 서버(create 라우트)가 같은 것을 다시 막는다 — 여기 통과가 등록 보장이 아니다. 화면은 이유를 먼저 보여 줄 뿐.
 * 규칙은 app/products/new/ProductRegistrar.tsx canCreate 와 같다.
 */

export const NOT_REQUIRED = "NOT_REQUIRED";
/** "상세페이지 참조"류 — 인증·원산지에 넣으면 고시 위반(create 라우트 PLACEHOLDER 와 같다) */
export const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;

export interface RegisterForm {
  category: string;
  sellPrice: number;
  noticeGroup: string;
  noticeValues: Record<string, string>;
  noticeReferences: Record<string, string>;
  certType: string;
  spec: Partial<Record<SpecKey, string>>;
  attrs: Record<string, string>;
  requestApproval: boolean;
  /** 옵션 등록 상태 — 매입처 옵션이 없거나(options null) 옵션 원본을 못 읽었으면(optionsError) null = 단일 상품 등록 */
  options: OptionForm | null;
  /** 쿠팡 상품명 — 처음 값은 쿠팡 규칙으로 다듬은 제안(prepare.titleCheck.suggested) */
  title: string;
  /** 확인했다고 표시한 법무 항목 id(GATE·CERT·AGE) */
  legalAck: string[];
  /** 인증 대상인데 인증번호 없이 올릴 때 인증대상이 아닌 이유 */
  certExemptReason: string;
  /** 이미지 문구 검사에서 찾은 것을 확인했다 */
  claimAck: boolean;
  /** 상표 확인 — 항목 id(tm-…) → 사람이 적은 이유. 저장하지 않는다(등록할 때마다 다시 적는다 · 자동 채우기는 채우지 않는다) */
  trademarkAck: Record<string, string>;
  /** 해외 초안(CP-28) — 사진 사용권을 사람이 확인했다(직접 촬영 · 판매처 허락). 저장하지 않는다(등록할 때 다시 확인) */
  imageRightsAck?: boolean;
  /** 묶음 판매 개수 — [1] 이면 묶음 없음. [1, 2, 3] 이면 1개·2개 세트·3개 세트를 옵션으로(무료배송 묶음 가격 — listingRules bundlePrice) */
  bundleUnits: number[];
  /** 카테고리를 사람이 확인했나 — predicted = 쿠팡 추천을 받아 둔 것(확인 전) · human = 사람이 고르거나 확인함 */
  categoryHow: "predicted" | "human";
  /** 카테고리 이름 — 쿠팡 추천에서 온 이름, 저장된 이름. 모르면 null(코드만) */
  categoryName: string | null;
  /** 쿠팡 상품군 이름(generalProductName) — 옵션 말이 없는 이름 */
  generalProductName: string;
  /** 쿠팡 추가 이미지(DETAIL) — 쿠팡 규격을 통과한 초안 사진에서 최대 9장 */
  extraImages: string[];
}

/** 쿠팡 한 상품에 올릴 옵션(아이템) — 고른 조합과 조합마다 판매가, 단계마다 쿠팡 구매옵션 이름 */
export interface OptionForm {
  /** 고른 조합 키(도매꾹 key) */
  picked: string[];
  /** 조합 키 → 판매가. 고르지 않은 조합도 값을 지킨다(다시 고르면 그 값 그대로) */
  prices: Record<string, number>;
  /** 옵션 단계(sets) 순서대로 쿠팡 구매옵션 이름 — RegisterReq.options.setAttributes */
  setAttributes: string[];
}

/** 쿠팡 한 상품의 아이템 상한 */
export const COUPANG_MAX_ITEMS = MAX_SALE_ITEMS;

export interface GateItem {
  id: string;
  label: string;
  ok: boolean;
  /** 막힌 이유(ok 면 확인된 사실) */
  why: string;
  /** 막지는 않지만 확인이 필요한 것 */
  warn?: boolean;
}

const filled = (v: string | undefined) => Boolean(v && v.trim());

type MandatoryAttr = NonNullable<RegisterPrepare["meta"]>["mandatoryAttributes"][number];

/**
 * 구매옵션 값 규격 — 서버 lib/coupangAttributes.ts normalizeAttributeValue 와 같은 규칙(최종 판정은 서버 create).
 * 쿠팡 문서: 값은 단위와 함께("200ml", 수량 "1개"). NUMBER 는 숫자만 넣으면 기본 단위를 붙이고, 단위는 usableUnits 중에서.
 * 고르는 칸(inputValues)은 목록 값만, 글자 칸은 값 하나(쉼표로 여러 값 = 옵션 상품이라 단일 상품 등록에 못 싣는다).
 */
export function normalizeAttr(raw: string, a: MandatoryAttr): { ok: true; value: string } | { ok: false; reason: string } {
  const r = normalizeAttrShape(raw, a);
  // 쿠팡 상품 생성 문서 attributeValueName 최대 30자 — 서버(lib/coupangAttributes.ts)와 같은 한도
  if (r.ok && [...r.value].length > MAX_ATTRIBUTE_VALUE) return { ok: false, reason: `${a.name} "${r.value}" — ${[...r.value].length}자입니다. 쿠팡 구매옵션 값은 ${MAX_ATTRIBUTE_VALUE}자까지입니다(줄이십시오)` };
  return r;
}

function normalizeAttrShape(raw: string, a: MandatoryAttr): { ok: true; value: string } | { ok: false; reason: string } {
  const value = raw.trim();
  if (!value) return { ok: false, reason: `${a.name} — 비었습니다` };
  if (a.inputValues.length > 0 && !a.inputValues.includes(value)) return { ok: false, reason: `${a.name} "${value}" — 쿠팡이 정한 값 중에서 고르십시오: ${a.inputValues.join(", ")}` };
  if (a.dataType === "NUMBER") {
    if (/^\d+(?:\.\d+)?$/.test(value)) return { ok: true, value: a.basicUnit ? `${value}${a.basicUnit}` : value };
    const m = /^(\d+(?:\.\d+)?)\s*(\S+)$/.exec(value);
    if (!m) return { ok: false, reason: `${a.name} "${value}" — 숫자와 단위로 넣으십시오(예: 1${a.basicUnit ?? "개"})` };
    const [, amount = "", unit = ""] = m;
    const allowed = a.usableUnits.length > 0 ? a.usableUnits : a.basicUnit ? [a.basicUnit] : [];
    if (allowed.length > 0 && !allowed.includes(unit)) return { ok: false, reason: `${a.name} "${value}" — 단위 '${unit}'는 쓸 수 없습니다. 쓸 수 있는 단위: ${allowed.join(", ")}` };
    return { ok: true, value: `${amount}${unit}` };
  }
  if (/[,，]/.test(value)) {
    return { ok: false, reason: `${a.name} "${value}" — 값이 여러 개입니다. 아이템 하나에는 ${a.name} 하나만(여러 ${a.name}은 매입처 옵션으로 아이템마다 올립니다)` };
  }
  return { ok: true, value };
}

/** 판매 한 건에 보내는 개수 — 구매옵션 수량 "N개" 면 N, 수량 칸이 없으면 1, 박스·세트처럼 개수로 못 바꾸면 null(서버 lib/coupangAttributes.ts unitsPerSale) */
export function unitsPerSale(p: RegisterPrepare, f: RegisterForm): number | null {
  const a = p.meta?.mandatoryAttributes.find((x) => x.name === "수량");
  if (!a) return 1;
  // 수량은 옵션 이름으로 못 쓴다(optionAttrNames) — 늘 공통 구매옵션 값이다
  const n = normalizeAttr(f.attrs[a.name] ?? "", a);
  if (!n.ok) return null;
  const m = /^(\d+)개$/.exec(n.value);
  return m && Number(m[1]) >= 1 ? Number(m[1]) : null;
}

/**
 * 시장 근거 패널 [이 묶음으로 수량 설정] — 묶음 N개를 구매옵션 수량 값으로. unitsPerSale 이 N 으로 다시 읽는 값("N개")만 낸다.
 * 카테고리에 수량 칸이 없으면 1개만 된다(판매 한 건 = 1개). 규격(단위·고르는 값)에 안 맞으면 사유 — 억지로 넣지 않는다.
 */
export function bundleQtyValue(p: RegisterPrepare, units: number): { ok: true; attr: string | null; value: string } | { ok: false; reason: string } {
  if (!p.meta) return { ok: false, reason: "쿠팡 카테고리 메타가 없어 수량 칸을 모릅니다 — 카테고리를 정해 다시 불러오십시오" };
  const a = p.meta.mandatoryAttributes.find((x) => x.name === "수량");
  if (!a) return units === 1 ? { ok: true, attr: null, value: "" } : { ok: false, reason: "이 카테고리에는 필수 구매옵션 '수량' 칸이 없어 묶음 수량을 넣을 수 없습니다" };
  const n = normalizeAttr(`${units}개`, a);
  if (!n.ok) return { ok: false, reason: n.reason };
  if (n.value !== `${units}개`) return { ok: false, reason: `수량 값이 '${n.value}'로 바뀌어 개수(${units}개)로 셀 수 없습니다` };
  return { ok: true, attr: a.name, value: n.value };
}

/** 등록 재료로 폼 시작값 — 필수옵션은 라벨이 정확히 같은 사양 칸만 미리 채운다(추측하지 않는다) */
export const ATTR_PREFILL: Readonly<Record<string, SpecKey>> = { 모델명: "modelNo", "모델명/품번": "modelNo", 브랜드: "brand", 색상: "color", 재질: "material", 크기: "size", 무게: "weight" };

/** 옵션 단계 이름의 동의어 — 카테고리 필수 구매옵션에 그 이름이 있을 때만 그 이름으로 바꾼다(없으면 단계 이름 그대로 = 자유 옵션) */
const OPTION_SYNONYMS: Readonly<Record<string, readonly string[]>> = { 색상: ["컬러", "칼라", "색깔", "색", "color"], 사이즈: ["크기", "size"] };

/** 옵션 단계가 맡을 수 있는 필수 구매옵션 이름(모델명/품번은 공통 값이라 뺀다) */
/** 옵션 이름으로 못 쓰는 구매옵션 — 모델명은 따로 싣고, 수량을 옵션마다 달리하면 한 건 원가를 못 센다(서버 lib/coupangAttributes.ts buildOptionItems 와 같다) */
const NOT_OPTION_NAMES = new Set(["모델명/품번", "수량"]);

export function optionAttrNames(p: RegisterPrepare): string[] {
  return (p.meta?.mandatoryAttributes ?? []).map((a) => a.name).filter((n) => !NOT_OPTION_NAMES.has(n));
}

/** 옵션 단계 이름 → 쿠팡 구매옵션 이름 기본값: 필수 구매옵션과 같으면 그 이름, 동의어면 메타 이름, 아니면 단계 이름 그대로 */
export function coupangOptionName(step: string, metaNames: readonly string[], values: readonly string[] = []): string {
  const name = step.trim();
  if (metaNames.includes(name)) return name;
  const lower = name.toLowerCase();
  for (const [meta, words] of Object.entries(OPTION_SYNONYMS)) if (metaNames.includes(meta) && words.includes(lower)) return meta;
  /**
   * 🔴 공급사가 단계 이름을 "색상선택"·"백팩 타입색상선택"·"컬러 선택"처럼 짓거나 그냥 "옵션"이라 하면, 쿠팡 '색상'과 이어지지 않아
   *    '색상'이 모든 옵션 공통 칸 하나로 남았다 — 색상을 하나밖에 못 넣는 문제(대표님 2026-10-01 제보).
   *    ① 단계 이름이 메타 이름·동의어를 **품고** 있으면 그 이름 ② 그래도 아니면 값의 절반 이상이 색 이름이면 '색상'.
   */
  for (const [meta, words] of Object.entries(OPTION_SYNONYMS)) {
    if (!metaNames.includes(meta)) continue;
    if (lower.includes(meta) || words.some((w) => w.length >= 2 && lower.includes(w))) return meta;
  }
  if (metaNames.includes("색상") && values.length > 0 && values.filter((v) => COLOR_WORD.test(v)).length * 2 >= values.length) return "색상";
  return name;
}

/** 색 이름 — 옵션 값이 색인지 알아보는 데만 쓴다(값을 바꾸지 않는다) */
const COLOR_WORD =
  /(블랙|화이트|아이보리|베이지|그레이|차콜|네이비|블루|스카이|민트|그린|카키|올리브|옐로우|머스타드|오렌지|레드|와인|버건디|핑크|퍼플|라벤더|브라운|카멜|실버|골드|로즈|투명|검정|검은|흰|하양|빨강|빨간|파랑|파란|노랑|노란|초록|분홍|보라|회색|갈색|남색|하늘|연두|black|white|gray|grey|navy|blue|green|red|pink|purple|brown|beige|ivory|silver|gold)/i;

/** 옵션 단계가 채우는 필수 구매옵션 — 공통 입력 칸에서 빼고 서버가 아이템마다 옵션 값으로 싣는다 */
export function optionCovered(p: RegisterPrepare, f: RegisterForm): Set<string> {
  // 묶음 판매면 구매옵션 수량은 아이템마다(1개·2개·3개) — 공통 칸에서 뺀다
  const qty = isBundle(f) && (p.meta?.mandatoryAttributes ?? []).some((a) => a.name === "수량") ? ["수량"] : [];
  if (!f.options) return new Set(qty);
  const names = optionAttrNames(p);
  return new Set([...f.options.setAttributes.map((s) => s.trim()).filter((n) => names.includes(n)), ...qty]);
}

/** 묶음 판매(2개·3개 세트)를 고른 상태인가 — 1개만이면 예전처럼 한 건 = 공통 수량 */
export const isBundle = (f: RegisterForm) => f.bundleUnits.some((n) => n !== 1);

/** 셀러 부담 배송비(선불이면 한 건에 한 번) — 묶음 가격 식(listingRules bundlePrice)이 한 번만 넣는다 */
const borneOf = (p: RegisterPrepare) => (p.source.shippingBearer === "S" ? 0 : p.source.shippingFee);

/**
 * 묶음 판매 아이템 — (고른 옵션 × 고른 개수) · 가격 = bundlePrice(옵션 1개 판매가, 개수, 배송비). 옵션 없는 상품은 key "" 한 줄.
 * 등록 본문(options.items[].units · bundles)과 화면 가격표가 이 하나를 쓴다.
 */
export function bundleLines(p: RegisterPrepare, f: RegisterForm): { key: string; label: string; units: number; sellPrice: number }[] {
  const units = [...new Set(f.bundleUnits)].sort((a, b) => a - b);
  const base = f.options
    ? f.options.picked.map((key) => ({ key, label: p.options?.items.find((it) => it.key === key)?.label ?? key, price: f.options!.prices[key] ?? 0 }))
    : [{ key: "", label: "", price: f.sellPrice }];
  return base.flatMap((b) => units.map((n) => {
    const shipping = p.source.shippingByUnits?.find((row) => row.units === n);
    // 실제 묶음 배송비가 1개 때와 다를 수 있다(사입 입고비 배분·수량별 배송).
    const price = p.source.shippingByUnits
      ? shipping?.fee == null ? 0 : n === 1 ? b.price : Math.ceil((b.price * n - borneOf(p) * n + shipping.fee) / 100) * 100
      : bundlePrice(b.price, n, borneOf(p));
    return { key: b.key, label: b.label, units: n, sellPrice: price };
  }));
}

/** 미리보기와 등록이 같은 선택 키·옵션명·묶음 수량을 사용한다. 가격 계산은 bundleLines 한 곳이다. */
export function registrationSelection(p: RegisterPrepare, f: RegisterForm): Pick<RegisterReq, "options" | "bundles"> {
  const o = f.options;
  if (o && o.picked.length > 0) return {
    options: {
      items: isBundle(f)
        ? bundleLines(p, f)
        : o.picked.map((key) => ({ key, label: p.options?.items.find((it) => it.key === key)?.label ?? key, sellPrice: o.prices[key] ?? 0 })),
      setAttributes: o.setAttributes.map((name) => name.trim()),
    },
  };
  return isBundle(f) ? { bundles: bundleLines(p, f).map(({ units, sellPrice }) => ({ units, sellPrice })) } : {};
}

/** 공급처 전체 옵션 수나 원문 설명을 가져오지 않고 선택한 아이템만 구매자용 안내로 만든다. */
export function registrationComposition(p: RegisterPrepare, f: RegisterForm): ReturnType<typeof parseSaleComposition> {
  if (f.options && (!f.options.picked.length || f.options.picked.some((key) => !p.options?.items.some((item) => item.key === key)))) {
    return { ok: false, reason: "판매할 옵션을 선택하십시오 — 현재 불러온 매입처 옵션에서만 구성 안내를 만들 수 있습니다" };
  }
  const selection = registrationSelection(p, f);
  const perSale = unitsPerSale(p, f);
  if (selection.options) return parseSaleComposition(selection.options.items.map((item) => ({ label: item.label, units: item.units ?? perSale })));
  if (selection.bundles) return parseSaleComposition(selection.bundles.map((item) => ({ label: "", units: item.units })));
  // 단일 상품은 create가 itemName으로 쓰는 검증된 공통 색상과 같은 값이다. 없으면 기본 구성으로 표시한다.
  const color = p.meta?.mandatoryAttributes.find((a) => a.name === "색상");
  let label = "";
  if (color) {
    const normalized = normalizeAttr(f.attrs[color.name] ?? "", color);
    if (!normalized.ok) return normalized;
    label = normalized.value;
  }
  return parseSaleComposition([{ label, units: perSale }]);
}

/** 이 조합을 고를 수 없는 이유(판매종료·숨김·이 시장 불가·품절). 고를 수 있으면 null */
/** @param perSale 한 건에 보내는 개수 — 옵션 재고가 이보다 적으면 한 건도 못 보낸다(서버 buildOptionItems 와 같다) */
export function optionBlockReason(p: RegisterPrepare, it: SupplyOptionItem, perSale = 1): string | null {
  const why: string[] = [];
  if (it.hidden) why.push(it.ended ? "공급사 판매종료" : "공급사 숨김");
  if (!it.sellable) why.push(`${p.market === "supply" ? "도매매 위탁" : "도매꾹 사입"}에서 팔지 않음`);
  if (!(it.stock > 0)) why.push("품절(재고 0)");
  else if (it.stock < perSale) why.push(`재고 ${it.stock}개 < 한 건 수량 ${perSale}개`);
  return why.length ? why.join(" · ") : null;
}

/** 조합 이름 목록 — 길면 앞 5개 + "외 N개" */
const labelList = (labels: readonly string[]) => (labels.length > 5 ? `${labels.slice(0, 5).join(", ")} 외 ${labels.length - 5}개` : labels.join(", "));

/**
 * 마진 재계산 줄(POST /api/v2/register/margin lines) — 단가 = 공급가 + 옵션 추가금. keys 는 줄마다 조합 키(단일 상품은 "").
 * 옵션 상품은 고를 수 있거나 고른 조합 전부(200줄 넘으면 고른 것만). 원가 미확인·수량 미상·판매가 없음이면 null.
 */
export function marginLines(p: RegisterPrepare, f: RegisterForm, qty: number | null): { keys: string[]; lines: { unitCost: number; sellPrice: number }[] } | null {
  const cost = p.source.costPrice;
  if (!(cost > 0) || qty === null || p.source.shippingError) return null;
  if (!f.options || !p.options) return f.sellPrice > 0 ? { keys: [""], lines: [{ unitCost: cost, sellPrice: f.sellPrice }] } : null;
  const o = f.options;
  let items = p.options.items.filter((it) => optionBlockReason(p, it) === null || o.picked.includes(it.key));
  if (items.length > COUPANG_MAX_ITEMS) items = items.filter((it) => o.picked.includes(it.key));
  const priced = items.filter((it) => (o.prices[it.key] ?? 0) > 0);
  if (priced.length === 0 || priced.length > COUPANG_MAX_ITEMS) return null;
  return { keys: priced.map((it) => it.key), lines: priced.map((it) => ({ unitCost: cost + it.addPrice, sellPrice: o.prices[it.key]! })) };
}

/**
 * 고시 그룹 제안 — 쿠팡 카테고리 이름·경로·상품명과 글자가 겹치는 그룹이 **하나뿐일 때만** 고른다.
 * 🔴 예전에는 늘 첫 그룹이었다(가방 카테고리인데 "가정용 전기제품" 고시) — 확실하지 않으면 비워 두고 '채울 것'으로 보인다.
 * 그룹이 '기타 재화' 하나뿐이면 그것.
 */
export function suggestNoticeGroup(p: RegisterPrepare, title: string): string {
  const groups = p.meta?.noticeGroups ?? [];
  if (groups.length === 1) return groups[0]!;
  const hits = noticeGroupHits(p, title);
  return hits.length === 1 ? hits[0]! : hits.length > 1 ? (noticeGroupTieBreak(p, hits)?.group ?? "") : "";
}

/** '기타 재화' 그룹 이름 */
export const isOtherGoodsGroup = (g: string) => /^기타\s*재화$/.test(g);

/** 카테고리 이름·경로·상품명과 글자가 겹치는 고시 그룹('기타 재화' 제외) — suggestNoticeGroup 의 재료(둘 이상이면 사람이 고른다) */
export function noticeGroupHits(p: RegisterPrepare, title: string): string[] {
  const groups = p.meta?.noticeGroups ?? [];
  const hay = [p.predictedCategory?.name ?? "", ...p.source.categoryPath, title].join(" ").replace(/\s+/g, "");
  return groups.filter((g) => !isOtherGoodsGroup(g)).filter((g) => noticeGroupWords(g).some((w) => hay.includes(w)));
}

/** 고시 그룹 이름의 낱말 — "패션잡화(모자/벨트/액세서리 등)" → 패션잡화·모자·벨트·액세서리 */
export function noticeGroupWords(g: string): string[] {
  return g
    .split(/[\s/(),·]+/)
    // 꼬리말(용품·제품·기기·류)을 떼되 한 글자만 남으면 떼지 않는다 — "의류"가 "의"가 되어 아무 데나 맞거나 빠지지 않게
    .map((w) => {
      const stem = w.replace(/(용품|제품|기기|류)$/, "");
      return stem.length >= 2 ? stem : w;
    })
    // 🔴 '기타'는 그룹을 가리키는 말이 아니다 — "자동차용품 (자동차부품/기타 자동차용품 등)"이 카테고리 "기타 휴대폰 액세서리"와 겹쳐
    //    카드홀더에 자동차용품 고시가 제안됐다(2026-10-11 승인 초안 실측)
    .filter((w) => w.length >= 2 && w !== "기타");
}

/**
 * 고시 그룹 후보가 둘 이상일 때 — 카테고리 경로에서 **가장 깊은 마디**와 맞는 그룹(대표님 2026-10-11).
 * "패션잡화 > 여성가방 > 토트백"이면 '가방'(둘째 마디)이 '패션잡화'(첫 마디)보다 구체적이다. 가장 깊은 마디에 둘 이상 맞거나 경로에 안 맞으면 null.
 */
export function noticeGroupTieBreak(p: RegisterPrepare, hits: readonly string[]): { group: string; segment: string } | null {
  const path = p.source.categoryPath.map((seg) => seg.replace(/\s+/g, ""));
  const depth = hits.map((g) => {
    const words = noticeGroupWords(g);
    let deepest = -1;
    path.forEach((seg, i) => {
      if (words.some((w) => seg.includes(w))) deepest = i;
    });
    return { g, deepest };
  });
  const max = Math.max(-1, ...depth.map((d) => d.deepest));
  const top = depth.filter((d) => d.deepest === max);
  return max >= 0 && top.length === 1 ? { group: top[0]!.g, segment: p.source.categoryPath[max]! } : null;
}

/**
 * 등록 화면 시작값 — 등록 재료(prepare)로 미리 채우고, **저장된 등록 입력(saved)이 있으면 그것이 이긴다**.
 * 🔴 사람이 정한 것은 새로고침·다시 불러오기로 사라지지 않는다(2026-10-10 대표님 "쓸 수가 없다"의 한 원인).
 *    저장값이 지금 재료와 안 맞으면(그 고시 그룹이 없다 · 그 옵션 키가 없다) 그 칸만 버리고 제안값을 쓴다.
 */
export function formFromPrepare(p: RegisterPrepare, saved: DraftRegistration | null = null): RegisterForm {
  const base = formFromPrepareOnly(p);
  if (!saved) return base;
  const sameCategory = saved.category?.code === base.category;
  const groupOk = saved.notice && (p.meta?.noticeGroups ?? []).includes(saved.notice.group);
  const keys = new Set(p.options?.items.map((it) => it.key) ?? []);
  const options =
    base.options && saved.options && saved.options.setAttributes.length === base.options.setAttributes.length
      ? {
          setAttributes: saved.options.setAttributes,
          picked: saved.options.picked.filter((k) => keys.has(k)),
          prices: { ...base.options.prices, ...Object.fromEntries(Object.entries(saved.options.prices).filter(([k]) => keys.has(k))) },
        }
      : base.options;
  const attrs = sameCategory ? { ...base.attrs, ...saved.attributes } : base.attrs;
  const pool = new Set((p.extraImageCheck ?? []).filter((c) => c.ok).map((c) => c.url));
  return {
    ...base,
    categoryHow: sameCategory ? (saved.category?.how ?? base.categoryHow) : base.categoryHow,
    categoryName: base.categoryName ?? (sameCategory ? (saved.category?.name ?? null) : null),
    title: saved.title ?? base.title,
    generalProductName: saved.generalProductName ?? base.generalProductName,
    spec: { ...base.spec, ...saved.spec },
    sellPrice: saved.sellPrice ?? base.sellPrice,
    attrs,
    options,
    bundleUnits: saved.bundleUnits.length ? saved.bundleUnits : base.bundleUnits,
    noticeGroup: sameCategory && groupOk ? saved.notice!.group : base.noticeGroup,
    noticeValues: sameCategory && groupOk ? saved.notice!.values : {},
    noticeReferences: sameCategory && groupOk ? saved.notice!.references : {},
    certType: saved.certification.type && (saved.certification.type === NOT_REQUIRED || p.meta?.certifications.some((c) => c.value === saved.certification.type)) ? saved.certification.type : base.certType,
    certExemptReason: saved.certification.exemptReason,
    extraImages: saved.extraImages ? saved.extraImages.filter((u) => pool.size === 0 || pool.has(u)).slice(0, MAX_EXTRA_IMAGES) : base.extraImages,
  };
}

/**
 * 저장할 등록 입력 — 화면 상태에서 사람이 정하는 것만(법무 확인·문구 확인·승인요청 여부는 저장하지 않는다).
 * @param auto 저장돼 있던 자동 채우기 출처 표시 — 칸 값이 채운 값 그대로인 것만 남긴다(사람이 고친 칸은 표시를 뗀다)
 * @param autoLeft 자동 채우기가 못 채운 칸 목록 — 그대로 싣는다(화면이 채워진 칸을 빼고 보인다)
 */
export function registrationOf(p: RegisterPrepare, f: RegisterForm, auto?: Record<string, AutoMark>, autoLeft?: DraftRegistration["autoLeft"]): DraftRegistration {
  const spec: DraftRegistration["spec"] = {};
  // 초안 사양과 다른 칸만 — 저장값이 초안 사양을 통째로 덮어 두면 초안을 다시 읽어도(재생성) 옛 값이 남는다
  for (const [k, v] of Object.entries(f.spec) as [SpecKey, string | undefined][]) {
    const t = (v ?? "").trim();
    if (t && t !== (p.spec[k] ?? "").trim()) spec[k] = t;
  }
  const reg: DraftRegistration = {
    category: /^\d+$/.test(f.category.trim()) ? { code: f.category.trim(), name: f.category.trim() === p.categoryCode ? f.categoryName : null, how: f.categoryHow } : null,
    title: f.title.trim() && f.title.trim() !== p.titleCheck.suggested ? f.title.trim() : null,
    generalProductName: f.generalProductName.trim() || null,
    spec,
    sellPrice: Number.isInteger(f.sellPrice) && f.sellPrice > 0 ? f.sellPrice : null,
    attributes: Object.fromEntries(Object.entries(f.attrs).filter(([, v]) => v.trim())),
    options: f.options ? { setAttributes: f.options.setAttributes, picked: f.options.picked, prices: f.options.prices } : null,
    bundleUnits: f.bundleUnits,
    notice: f.noticeGroup ? { group: f.noticeGroup, values: f.noticeValues, references: f.noticeReferences } : null,
    certification: { type: f.certType, exemptReason: f.certExemptReason },
    extraImages: f.extraImages,
    updatedAt: new Date().toISOString(),
  };
  const marks = liveAutoMarks(auto, reg);
  return { ...reg, ...(Object.keys(marks).length ? { auto: marks } : {}), ...(autoLeft?.length ? { autoLeft } : {}) };
}

/**
 * 동일상품 최저 합계(판매가 상한) — 동일상품 기준 판정일 때만(같은 종류 시세 평균은 상한이 아니다). 등록(create)이 같은 값으로 그보다 비싼 판매가를 거절한다.
 * 🔴 옵션 기본가 = 추천가 + 추가금이라 추가금 붙은 옵션이 상한을 넘어 등록이 거절됐다(실측 2026-10-20 서랍 칸막이 대형 9,900 > 8,960).
 */
export const sameProductCap = (p: Pick<RegisterPrepare, "sale" | "pricing">): number | null =>
  p.sale.basis === "same" ? (p.pricing?.position.anchor ?? null) : null;

function formFromPrepareOnly(p: RegisterPrepare): RegisterForm {
  const opts = p.options && p.optionsError === null ? p.options : null;
  const metaNames = optionAttrNames(p);
  const setAttributes = opts ? opts.sets.map((s) => coupangOptionName(s.name, metaNames, s.values)) : [];
  const attrs: Record<string, string> = {};
  for (const a of p.meta?.mandatoryAttributes ?? []) {
    // 옵션 단계가 채우는 구매옵션(예: 색상)은 공통 값을 미리 채우지 않는다 — 아이템마다 옵션 값이 들어간다
    if (a.name !== "모델명/품번" && setAttributes.includes(a.name)) continue;
    const key = ATTR_PREFILL[a.name];
    const v = key ? p.spec[key] : undefined;
    if (v && v.trim()) attrs[a.name] = v.trim();
    // 수량은 1개 구성이 기본 — 비워 두면 사람이 최소 주문 수량 같은 다른 숫자를 넣기 쉽다(수량 = 한 건에 보내는 개수 · 원가 = 단가 × 수량)
    else if (a.name === "수량" && a.dataType === "NUMBER") attrs[a.name] = `1${a.basicUnit ?? "개"}`;
  }
  return {
    category: p.categoryCode ?? "",
    sellPrice: p.sellPrice,
    noticeGroup: suggestNoticeGroup(p, p.titleCheck.suggested),
    noticeValues: {},
    noticeReferences: {},
    certType: NOT_REQUIRED,
    spec: { ...p.spec },
    attrs,
    requestApproval: false,
    // 기본 선택 = 팔 수 있는 조합 전부(이 시장 판매 · 숨김 아님 · 재고 있음) · 판매가 = 초안 권장가 + 옵션 추가금
    //    (시작 수량은 늘 1개라 추가금 그대로 — 수량을 바꾼 뒤 [판매가 일괄 적용]은 추가금 × 수량을 더한다)
    options: opts
      ? {
          picked: opts.items.filter((it) => optionBlockReason(p, it) === null).map((it) => it.key),
          // 판매가 근거가 없는 초안(priceRequired)은 시작값이 0 — 옵션 판매가도 추가금만으로 채우지 않는다(사람이 정한다)
          // 동일상품 상한이 있으면 추가금 붙은 옵션도 상한을 넘기지 않는다 — 넘으면 추천가(상한 바로 아래)로 시작(옵션별 최소마진은 마진 줄이 다시 본다)
          prices: Object.fromEntries(opts.items.map((it) => {
            if (!(p.sellPrice > 0)) return [it.key, 0];
            const cap = sameProductCap(p);
            const v = p.sellPrice + it.addPrice;
            return [it.key, cap !== null && v > cap ? p.sellPrice : v];
          })),
          setAttributes,
        }
      : null,
    title: p.titleCheck.suggested,
    legalAck: [],
    certExemptReason: "",
    claimAck: false,
    trademarkAck: {},
    imageRightsAck: false,
    // 🔴 단일 상품 불허 카테고리(isAllowSingleItem false)는 아이템 1개짜리 등록을 쿠팡이 거절한다 — 1개·2개 묶음이면 통과했다(실측 2026-10-14).
    //    옵션이 없고 구매옵션 '수량'이 있는 카테고리만(묶음은 수량 칸으로 나간다 — 묶음 게이트와 같은 조건)
    bundleUnits: p.meta?.allowSingleItem === false && !opts && (p.meta?.mandatoryAttributes ?? []).some((a) => a.name === "수량") ? [1, 2] : [1],
    // 카테고리를 화면이 골라 다시 불러왔으면 사람이 정한 것 · 저장값에서 왔으면 저장된 how 를 formFromPrepare 가 덮는다
    categoryHow: p.categorySource === "param" ? "human" : "predicted",
    categoryName: p.predictedCategory?.id === p.categoryCode ? p.predictedCategory.name : null,
    generalProductName: "",
    // 추가 이미지 제안 — 쿠팡 규격을 통과한 초안 사진(최대 9장). 공급사 상세 사진은 대개 세로로 길어 통과하는 것이 적다
    extraImages: (p.extraImageCheck ?? []).filter((c) => c.ok).map((c) => c.url).slice(0, MAX_EXTRA_IMAGES),
  };
}

/** 사람이 확인해야 등록되는 법무 항목 — create 와 같은 규칙(GATE·CERT·AGE) */
export const ackableHits = (p: RegisterPrepare) => p.legal.hits.filter((h) => h.level === "GATE" || h.level === "CERT" || h.level === "AGE");

export const selectedNoticeCategory = (p: RegisterPrepare, f: RegisterForm) => p.meta?.noticeCategories?.find((category) => category.name === f.noticeGroup);
export const noticeImages = (p: RegisterPrepare): string[] => [...new Set([p.hero.url, ...(p.registrationImages ?? [])].filter(Boolean))];
/** 모델명 칸이 판매자 품번(공급사 상품번호 — sellerModelCode)인가 — 고시 '품명 및 모델명' 의 말이 달라진다 */
export const modelLabelOf = (p: Pick<RegisterPrepare, "no">, modelNo: string | undefined): "모델명" | "판매자 품번" =>
  (modelNo ?? "").trim() === sellerModelCode(p.no) ? "판매자 품번" : "모델명";

export function noticeInputs(p: RegisterPrepare, f: RegisterForm): NoticeInput[] {
  const cert = p.meta?.certifications.find((option) => option.value === f.certType);
  const certification = f.certType === NOT_REQUIRED ? "인증대상 아님" : (f.spec.kcCert?.trim() || cert?.label || "");
  return (selectedNoticeCategory(p, f)?.fields ?? []).map((field) => ({
    name: field.name,
    // 연락처 제안 = 쿠팡 반품지 전화(등록 준비가 읽은 것 — 상세페이지 A/S 안내와 같은 번호)
    content: f.noticeValues[field.name] ?? noticeSuggestion(field.name, { title: f.title.trim(), spec: f.spec, certification, contact: p.policy?.phone ?? undefined, modelLabel: modelLabelOf(p, f.spec.modelNo) }),
    ...(f.noticeReferences[field.name] ? { referenceImage: f.noticeReferences[field.name] } : {}),
  }));
}

/**
 * 상표 게이트 — 등록 준비의 상표 판독(prepare.trademark)을 그대로 옮긴다. create 가 같은 판정·같은 확인 규칙(trademarkAckMissing)으로 다시 막는다.
 * 차단(브랜드 + 모조품 표기)·판정 불가는 id "trademarkBlock" — 사람 확인으로 못 푸는 막힘(자동 채우기 요약의 '사람 확인만 남음'에 들지 않는다) · 확인 대상은 항목마다 이유(TRADEMARK_ACK_MIN 자 이상) · 호환 표기·로고 판독 못 함은 경고.
 */
export function trademarkGate(p: RegisterPrepare, f: RegisterForm): GateItem {
  const v = p.trademark;
  if (v === undefined) return { id: "trademark", label: "상표", ok: true, warn: true, why: "상표 판독 결과가 없습니다(옛 서버) — 등록할 때 서버가 다시 판정합니다" };
  if (v === null || v.reason) return { id: "trademarkBlock", label: "상표", ok: false, why: `상표 판정 불가 — ${v?.reason ?? "판정 결과 없음"} · 판정 전에는 등록하지 않습니다` };
  const blocked = trademarkBlocks(v);
  if (blocked.length) return { id: "trademarkBlock", label: "상표", ok: false, why: `상표 차단 — ${blocked.map((h) => hitSummary(h)).join(", ")} · ${blocked[0]!.why}` };
  const gates = trademarkGates(v);
  const missing = trademarkAckMissing(v, f.trademarkAck);
  const compat = v.hits.filter((h) => h.level === "IP");
  // 판독 못 함 · 이미지 문구 검사는 했는데 로고는 안 물은 옛 검사 — 둘 다 '로고 없음'이 아니다(경고로 보인다)
  const unread = v.logo.status === "failed" || v.logo.status === "partial" || (v.logo.status === "not-run" && p.imageScan != null);
  const tail = [compat.length ? `호환 표기 ${compat.map((h) => h.brand).join(", ")}(경고)` : "", unread ? v.logo.note : "", v.kipris.status === "no-key" ? "" : v.kipris.note].filter(Boolean).join(" · ");
  if (missing.length) {
    return { id: "trademark", label: "상표", ok: false, why: `상표 확인 필요 ${missing.length}건 — ${missing.map((h) => hitSummary(h)).join(", ")} · 항목마다 이유를 ${TRADEMARK_ACK_MIN}자 이상 적으십시오${tail ? ` · ${tail}` : ""}` };
  }
  if (gates.length) return { id: "trademark", label: "상표", ok: true, warn: true, why: `${gates.length}건 이유를 적고 확인함${tail ? ` · ${tail}` : ""}` };
  if (compat.length || unread) return { id: "trademark", label: "상표", ok: true, warn: true, why: tail };
  return {
    id: "trademark",
    label: "상표",
    ok: true,
    why: `사전 ${v.checked.photoImages ? `· 사진 글자 ${v.checked.photoImages}장` : "· 상품명만(사진 글자 미검사)"}${v.logo.status === "read" ? ` · 로고 ${v.logo.asked}장` : " · 로고 판독 전"}에서 브랜드를 못 찾음(사전에 없다고 안전하다는 뜻은 아닙니다)`,
  };
}

/** 상품명·법무·인증 사유·대표이미지·이미지 문구 게이트 — create 라우트가 같은 것을 다시 막는다 */
function listingGate(p: RegisterPrepare, f: RegisterForm): GateItem[] {
  const titleIssues = titleProblems(f.title);
  const blocked = p.legal.hits.filter((h) => h.level === "BLOCK");
  const need = ackableHits(p);
  const missingAck = need.filter((h) => !f.legalAck.includes(h.id));
  const ip = p.legal.hits.filter((h) => h.level === "IP");
  const noCertNumber = f.certType === NOT_REQUIRED && !filled(f.spec.kcCert);
  const exemptShort = p.legal.certNeeded && noCertNumber && f.certExemptReason.trim().length < CERT_EXEMPT_MIN;
  const scan = p.imageScan;
  const scanCount = scan ? scan.findings.length : 0;
  const items: GateItem[] = [
    {
      id: "title",
      label: "상품명",
      ok: titleIssues.length === 0,
      why: titleIssues.length ? titleIssues.join(" / ") : `${f.title.trim().length}자 · 쿠팡 상품명 규칙 통과`,
    },
    {
      id: "legalAck",
      label: "법무 확인",
      ok: blocked.length === 0 && missingAck.length === 0,
      why: blocked.length
        ? `법무 차단 — ${blocked.map((h) => `${h.label}(${h.matchedOn})`).join(", ")}`
        : missingAck.length
          ? `확인 필요 ${missingAck.length}건 — ${missingAck.map((h) => h.label).join(", ")}`
          : need.length
            ? `${need.length}건 확인함`
            : "확인 대상 없음(규칙표에 안 걸렸다고 안전하다는 뜻은 아닙니다)",
      warn: blocked.length === 0 && missingAck.length === 0 && ip.length > 0,
    },
  ];
  if (ip.length) {
    items.push({ id: "ip", label: "상표", ok: true, warn: true, why: `상표 확인 권고 — ${ip.map((h) => h.matchedOn).join(", ")} · 정품·호환 표기인지 확인하십시오` });
  }
  items.push(trademarkGate(p, f));
  if (p.legal.certNeeded) {
    items.push({
      id: "certExempt",
      label: "인증 대상",
      ok: !exemptShort,
      why: !noCertNumber
        ? `인증번호 ${f.spec.kcCert?.trim()} 로 등록`
        : exemptShort
          ? `인증 확인 대상인데 인증번호가 없습니다 — 인증번호를 넣거나 인증대상이 아닌 이유를 ${CERT_EXEMPT_MIN}자 이상 적으십시오`
          : `인증대상 아님 — 사유: ${f.certExemptReason.trim()}`,
    });
  }
  if (isBundle(f)) {
    const lines = bundleLines(p, f);
    const hasQty = (p.meta?.mandatoryAttributes ?? []).some((a) => a.name === "수량");
    const resale = p.sale.resaleMinimum;
    const under = resale === null ? [] : lines.filter((l) => l.sellPrice / l.units < resale);
    const sample = lines.filter((l) => l.key === lines[0]?.key).map((l) => `${l.units}개 ${l.sellPrice.toLocaleString("ko-KR")}원`).join(" · ");
    items.push({
      id: "bundle",
      label: "묶음 판매",
      ok: hasQty && lines.length > 0 && lines.length <= COUPANG_MAX_ITEMS && under.length === 0,
      why: !hasQty
        ? "이 카테고리에는 구매옵션 '수량'이 없어 묶음을 옵션으로 올릴 수 없습니다 — 1개만 고르십시오"
        : lines.length > COUPANG_MAX_ITEMS
          ? `옵션 × 묶음 = ${lines.length}개 — 쿠팡은 한 상품에 아이템 ${COUPANG_MAX_ITEMS}개까지입니다`
          : under.length && resale !== null
            ? `개당 가격이 공급사 최소 재판매가 ${resale.toLocaleString("ko-KR")}원 아래 — ${under.map((l) => `${l.label || ""} ${l.units}개`.trim()).join(", ")}`
            : `무료배송 · 배송비는 묶음당 한 번 — ${sample}${f.options ? ` (옵션마다 같은 식, 아이템 ${lines.length}개)` : ""}`,
    });
  }
  const sh = p.shipping;
  const shipNotes = [sh.warning, sh.vacation?.reason, sh.supplier ? null : "공급사 사업자명을 받지 못해 위탁 고지에 '공급사'로만 적힙니다"].filter(Boolean);
  items.push({
    id: "shipping",
    label: "출고·공급사",
    ok: !sh.vacation?.block,
    why: sh.vacation?.block
      ? sh.vacation.reason
      : `출고 소요일 ${sh.outboundDays}일(${sh.basis})${sh.supplier ? ` · 수탁자 ${sh.supplier}` : ""}${shipNotes.length ? ` · ${shipNotes.join(" · ")}` : ""}`,
    warn: !sh.vacation?.block && shipNotes.length > 0,
  });
  items.push({
    id: "hero",
    label: "대표이미지",
    ok: p.hero.problems.length === 0,
    why: p.hero.problems.length ? p.hero.problems.join(" / ") : p.hero.warnings.length ? p.hero.warnings.join(" / ") : `${p.hero.width ?? "?"}×${p.hero.height ?? "?"}px · 쿠팡 규격 통과`,
    warn: p.hero.problems.length === 0 && p.hero.warnings.length > 0,
  });
  items.push({
    id: "imageScan",
    label: "이미지 문구",
    ok: scan !== null && ((scanCount === 0 && !scan.error) || f.claimAck),
    why: !scan
      ? "이미지 문구 검사를 하지 않았습니다 — [이미지 문구 검사]를 먼저 돌리십시오"
      : scanCount === 0 && !scan.error
        ? "사진 속 문구에서 확인할 것 없음"
        : f.claimAck
          ? `확인할 것 ${scanCount}건${scan.error ? " · 검사 못 한 부분" : ""} — 확인했다고 표시함`
          : `확인할 것 ${scanCount}건${scan.error ? ` · 검사 못 한 부분: ${scan.error}` : ""} — 증빙 확인 또는 사진을 뺀 뒤 "확인했습니다"를 표시하십시오`,
  });
  return items;
}

/** 옵션 게이트 — 옵션 원본 실패(경고) · 고른 조합 · 쿠팡 이름·값 규격 · 옵션 판매가. 옵션 없는 상품은 빈 목록 */
function optionGate(p: RegisterPrepare, f: RegisterForm): GateItem[] {
  if (p.optionsError !== null) {
    return [
      {
        id: "options",
        label: "옵션",
        ok: true,
        warn: true,
        why: `매입처 옵션을 읽지 못했습니다(${p.optionsError}) — 옵션 등록은 못 하고 단일 상품으로만 올라갑니다. 매입처에 색·사이즈 옵션이 여러 개면 그중 하나만 오르니 도매꾹에서 옵션을 확인하십시오`,
      },
    ];
  }
  const o = p.options;
  const of = f.options;
  if (!o || !of) return [];
  const mandatory = p.meta?.mandatoryAttributes ?? [];
  const picked = o.items.filter((it) => of.picked.includes(it.key));
  const unknown = of.picked.filter((k) => !o.items.some((it) => it.key === k));
  const perSale = unitsPerSale(p, f) ?? 1;
  const blocked = picked.flatMap((it) => {
    const r = optionBlockReason(p, it, perSale);
    return r ? [`${it.label}(${r})`] : [];
  });
  const excluded = o.items.filter((it) => optionBlockReason(p, it) !== null).length;
  const selection: GateItem = {
    id: "options",
    label: "옵션 선택",
    ok: picked.length > 0 && picked.length <= COUPANG_MAX_ITEMS && unknown.length === 0 && blocked.length === 0,
    why:
      picked.length === 0
        ? "고른 옵션이 없습니다 — 쿠팡에 올릴 옵션을 하나 이상 고르십시오"
        : picked.length > COUPANG_MAX_ITEMS
          ? `옵션 ${picked.length}개 — 쿠팡은 한 상품에 아이템 ${COUPANG_MAX_ITEMS}개까지입니다`
          : unknown.length
            ? `매입처에 없는 옵션 키(${unknown.join(", ")}) — 등록 정보를 다시 불러오십시오`
            : blocked.length
              ? `팔 수 없는 옵션을 골랐습니다 — ${labelList(blocked)}`
              : `옵션 ${picked.length}개를 ${isBundle(f) ? `묶음 ${f.bundleUnits.length}가지와 곱해 쿠팡 아이템 ${picked.length * f.bundleUnits.length}개로` : `쿠팡 아이템 ${picked.length}개로`} 올립니다(매입처 ${o.items.length}개${excluded ? ` · 품절·숨김·이 시장 불가 ${excluded}개 제외` : ""})`,
  };

  const names = of.setAttributes.map((s) => s.trim());
  const empty = o.sets.filter((_, i) => !names[i]).map((s) => s.name);
  const dup = names.find((n, i) => n && names.indexOf(n) !== i) ?? null;
  const reserved = names.filter((n) => n && NOT_OPTION_NAMES.has(n));
  const badValues = [
    ...new Set(
      names.flatMap((n, i) => {
        const a = mandatory.find((x) => x.name === n && x.name !== "모델명/품번");
        if (!a) return [];
        return picked.flatMap((it) => {
          const r = normalizeAttr(it.values[i] ?? "", a);
          return r.ok ? [] : [`${it.label}: ${r.reason}`];
        });
      }),
    ),
  ];
  const metaNames = optionAttrNames(p);
  const naming: GateItem = {
    id: "optionAttrs",
    label: "옵션 이름·값",
    ok: empty.length === 0 && dup === null && reserved.length === 0 && badValues.length === 0,
    why: empty.length
      ? `쿠팡 구매옵션 이름이 비었습니다 — 단계 ${empty.join(", ")}`
      : reserved.length
        ? `'${reserved.join("', '")}'은 옵션 이름으로 쓸 수 없습니다 — 모델명은 따로 싣고, 수량은 공통 구매옵션으로 넣으십시오(옵션마다 개수가 다르면 원가를 셀 수 없습니다)`
      : dup !== null
        ? `같은 쿠팡 이름 '${dup}'을 두 단계에 썼습니다 — 단계마다 다른 이름을 고르십시오`
        : badValues.length
          ? `쿠팡 규격에 안 맞는 옵션 값 — ${badValues.slice(0, 3).join(" / ")}${badValues.length > 3 ? ` 외 ${badValues.length - 3}건` : ""}`
          : o.sets.map((s, i) => `${s.name} → ${names[i]}${metaNames.includes(names[i] ?? "") ? "" : "(자유 옵션)"}`).join(" · "),
  };

  const resale = p.sale.resaleMinimum;
  const noPrice = picked.filter((it) => {
    const v = of.prices[it.key];
    return !(v !== undefined && Number.isInteger(v) && v > 0);
  });
  const underResale = resale === null ? [] : picked.filter((it) => (of.prices[it.key] ?? 0) > 0 && of.prices[it.key]! < resale);
  const prices = picked.map((it) => of.prices[it.key] ?? 0).filter((v) => v > 0);
  const cap = sameProductCap(p);
  // 등록(create)과 같은 검사 — 한 건 개수가 기본(묶음 아님)인 옵션만 상한과 비교한다
  const overCap = cap === null || isBundle(f) ? [] : picked.filter((it) => (of.prices[it.key] ?? 0) > cap);
  const pricing: GateItem = {
    id: "optionPrices",
    label: "옵션 판매가",
    ok: picked.length > 0 && noPrice.length === 0 && underResale.length === 0 && overCap.length === 0,
    why: noPrice.length
      ? `판매가를 정하십시오 — ${labelList(noPrice.map((it) => it.label))}`
      : overCap.length && cap !== null
        ? `동일상품 최저가 ${cap.toLocaleString("ko-KR")}원보다 비싼 옵션 — 등록이 거절됩니다: ${labelList(overCap.map((it) => it.label))}`
      : underResale.length && resale !== null
        ? `공급사 최소 재판매가 ${resale.toLocaleString("ko-KR")}원 미만 — 등록이 거절됩니다: ${labelList(underResale.map((it) => it.label))}`
        : prices.length
          ? `${Math.min(...prices).toLocaleString("ko-KR")}원 ~ ${Math.max(...prices).toLocaleString("ko-KR")}원`
          : "고른 옵션이 없습니다",
  };
  return [selection, naming, pricing];
}

export function registerGate(p: RegisterPrepare, f: RegisterForm): GateItem[] {
  const mandatory = p.meta?.mandatoryAttributes ?? [];
  // 옵션 단계가 채우는 구매옵션은 공통 값이 없어도 된다(아이템마다 옵션 값 — 값 규격은 옵션 게이트가 본다)
  const covered = optionCovered(p, f);
  const missingAttrs = mandatory
    .filter((a) => !covered.has(a.name) && (a.name === "모델명/품번" ? !filled(f.spec.modelNo) : !filled(f.attrs[a.name])))
    .map((a) => a.name);
  const badAttrs = mandatory
    .filter((a) => a.name !== "모델명/품번" && !covered.has(a.name) && filled(f.attrs[a.name]))
    .map((a) => normalizeAttr(f.attrs[a.name]!, a))
    .flatMap((n) => (n.ok ? [] : [n.reason]));
  const sentAttrs = mandatory
    .filter((a) => a.name !== "모델명/품번")
    .map((a) => {
      if (covered.has(a.name)) return `${a.name} = 옵션마다`;
      const n = normalizeAttr(f.attrs[a.name] ?? "", a);
      return n.ok ? `${a.name} ${n.value}` : null;
    })
    .filter(Boolean);
  const kc = f.spec.kcCert?.trim() ?? "";
  const madeIn = f.spec.madeIn?.trim() ?? "";
  const categoryChanged = Boolean(p.categoryCode && f.category.trim() && f.category.trim() !== p.categoryCode);
  const certCount = p.meta?.certifications.length ?? 0;
  const certProblem = certificationProblem(f.certType, kc, p.meta?.certifications ?? []);
  const noticeIssues = noticeProblems(selectedNoticeCategory(p, f), noticeInputs(p, f), noticeImages(p));
  // 공급사 최소 재판매가보다 낮으면 create 라우트가 400 으로 거절한다 — 누르기 전에 막는다
  const resale = p.sale.resaleMinimum;
  const underResale = resale !== null && f.sellPrice > 0 && f.sellPrice < resale;
  // 근거 없는 초안의 임시값 그대로 — 등록(create untypedPlaceholderPrice)이 거절한다(옵션 상품은 기본 판매가를 옵션마다 + 추가금으로 쓰므로 같이 본다)
  const placeholderPrice = Boolean(p.priceRequired) && f.sellPrice === p.priceRequired?.placeholder;
  // 단일 상품(옵션·묶음 아님)의 판매가 — 등록(create)이 동일상품 상한으로 다시 본다
  const overSameCap = !f.options && !isBundle(f) && sameProductCap(p) !== null && f.sellPrice > sameProductCap(p)!;
  const bundleShippingErrors = isBundle(f) && p.source.shippingByUnits ? f.bundleUnits.flatMap((units) => {
    const row = p.source.shippingByUnits!.find((value) => value.units === units);
    return row?.fee != null ? [] : [`${units}개: ${row?.reason ?? "배송비 계산 없음"}`];
  }) : [];
  const items: GateItem[] = [
    ...(p.source.shippingBasis || p.source.shippingError ? [{ id: "shippingCost", label: "무료배송 원가", ok: !p.source.shippingError && bundleShippingErrors.length === 0, why: p.source.shippingError || bundleShippingErrors.join(" / ") || p.source.shippingNote || "배송비 확인" }] : []),
    {
      id: "modelNo",
      label: "모델명",
      ok: isRealModel(f.spec.modelNo),
      why: !filled(f.spec.modelNo)
        ? "모델명 확보 실패 — 초안·이미지·도매꾹에서 못 찾았습니다. 쿠팡 필수 항목이라 직접 넣으십시오"
        : !isRealModel(f.spec.modelNo)
          ? `"${f.spec.modelNo!.trim()}" 은(는) 모델명이 아니라 공급사 안내 문구입니다 — 실제 모델명(품번)을 넣으십시오`
          : f.spec.modelNo!.trim(),
    },
    {
      id: "sellPrice",
      label: f.options ? "기본 판매가" : "판매가",
      ok: Number.isInteger(f.sellPrice) && f.sellPrice > 0 && !underResale && !placeholderPrice && !overSameCap,
      why: !(f.sellPrice > 0)
        ? p.priceRequired ? `판매가를 직접 정하십시오 — ${p.priceRequired.why}` : "판매가를 정하십시오"
        : overSameCap
          ? `동일상품 최저가 ${sameProductCap(p)!.toLocaleString("ko-KR")}원보다 비쌉니다 — 등록이 거절됩니다`
        : placeholderPrice
          ? `${f.sellPrice.toLocaleString("ko-KR")}원은 초안의 임시값 그대로입니다 — 판매가 근거가 없는 초안이라 직접 정한 값으로만 등록됩니다`
        : underResale
          ? `공급사 최소 재판매가 ${resale.toLocaleString("ko-KR")}원 미만 — 등록이 거절됩니다`
          : `${f.sellPrice.toLocaleString("ko-KR")}원`,
    },
    {
      id: "category",
      label: "카테고리",
      ok: /^\d+$/.test(f.category.trim()) && !categoryChanged && p.meta !== null,
      why: !/^\d+$/.test(f.category.trim())
        ? (p.categoryPredictionError ?? "카테고리 코드를 넣으십시오")
        : categoryChanged
          ? "카테고리를 바꿨습니다 — 고시·필수옵션·인증을 새 카테고리로 다시 불러오십시오"
          : p.meta === null
            ? "카테고리 메타를 받지 못했습니다"
            : `${f.category}${p.predictedCategory?.id === f.category ? ` · ${p.predictedCategory.name}` : ""}`,
    },
    {
      id: "notice",
      label: "상품정보고시",
      ok: Boolean(f.noticeGroup) && noticeIssues.length === 0,
      why: !f.noticeGroup ? "고시 그룹을 고르십시오 — 카테고리만으로 하나로 정해지지 않았습니다" : noticeIssues.length ? noticeIssues.join(" / ") : `${f.noticeGroup} · 필수 항목 확인`,
    },
    {
      id: "categoryHow",
      label: "카테고리 확인",
      ok: true,
      warn: f.categoryHow !== "human",
      why: f.categoryHow === "human" ? "사람이 확인한 카테고리" : "쿠팡 추천 카테고리 그대로 — 맞는지 확인하십시오(고시·구매옵션이 카테고리를 따라갑니다)",
    },
    ...(p.meta?.allowSingleItem === false && !f.options && !isBundle(f)
      ? [{ id: "singleItem", label: "단일 상품", ok: true, warn: true, why: "이 카테고리는 쿠팡 메타상 단일 상품 등록을 허용하지 않습니다(isAllowSingleItem false) — 예전 거절 3곳이 모두 이 경우였습니다. 묶음(2개·3개) 또는 옵션으로 올리는 것을 검토하십시오" }]
      : []),
    {
      id: "attributes",
      label: "필수 구매옵션",
      ok: missingAttrs.length === 0 && badAttrs.length === 0,
      why: missingAttrs.length
        ? `비었음: ${missingAttrs.join(", ")} — 비운 채 등록하면 노출제한(MOTA_V2)`
        : badAttrs.length
          ? badAttrs.join(" / ")
          : mandatory.length
            ? `보내는 값: ${sentAttrs.join(" · ") || `${mandatory.length}개 채움`}`
            : "필수 옵션 없음",
    },
    {
      id: "cert",
      label: "인증 표기",
      ok: !PLACEHOLDER.test(kc) && certProblem === null,
      why: PLACEHOLDER.test(kc)
        ? "'상세페이지 참조'류는 넣을 수 없습니다 — 실제 인증번호"
        : certProblem
          ? certProblem
          : f.certType !== NOT_REQUIRED && !kc
            ? `${f.certType} · 번호가 없는 인증 유형(NONE)`
            : kc
              ? `${f.certType} · ${kc}`
              : certCount > 0
                ? "이 카테고리는 인증 항목이 있습니다 — 인증대상이 아닌지 확인하십시오"
                : "인증대상 아님",
      warn: !kc && certCount > 0,
    },
    { id: "madeIn", label: "원산지", ok: filled(madeIn) && !PLACEHOLDER.test(madeIn) && isRealSpecValue(madeIn), why: !filled(madeIn) ? "원산지 표기 책임은 판매자에게 있습니다 — 반드시 입력" : PLACEHOLDER.test(madeIn) || !isRealSpecValue(madeIn) ? "'상세페이지 참조'류는 안 됩니다" : madeIn },
    p.overseas
      ? {
          id: "inventory",
          label: p.overseas.mode === "overseas_stock" ? "사입 입고 수량" : "판매 가능 수량",
          ok: p.source.inventory > 0,
          why: p.overseas.mode === "overseas_stock"
            ? `국내 창고 ${p.source.inventory.toLocaleString("ko-KR")}개${p.source.inventory > 0 ? "" : " — 입고 전에는 등록하지 않습니다(SKU 화면에서 입고 수량을 넣고 초안을 다시 만드십시오)"}`
            : `${p.source.inventory.toLocaleString("ko-KR")}개 상한(해외 판매처 실재고 보증 아님 — 발주 때 확인)`,
        }
      : { id: "inventory", label: "재고", ok: p.source.inventory > 0, why: `도매 재고 ${p.source.inventory.toLocaleString("ko-KR")}개${p.source.inventory > 0 ? "" : " — 품절 상품은 등록하지 않습니다"}` },
    p.overseas
      ? { id: "imageRights", label: "사진 사용권(해외)", ok: f.imageRightsAck === true, why: f.imageRightsAck ? "사람이 확인함 — 직접 촬영 또는 판매처 허락" : "해외 판매처 사진은 사용 허가 근거가 없습니다 — 직접 촬영했거나 판매처 허락을 받았다고 확인하십시오" }
      : { id: "images", label: "이미지 사용권", ok: p.source.imageReusable, why: p.source.imageReusable ? "공급사가 외부 마켓 사용 허용" : "공급사가 상세이미지 외부 사용을 허용하지 않았습니다 — 자체 이미지 필요" },
    ...(p.overseas?.mode === "overseas_proxy" && isBundle(f)
      ? [{ id: "bundle", label: "구매대행 묶음", ok: false, why: "구매대행 초안은 주문 1건 개수로 원가·소액면세를 계산했습니다 — 묶음(2개·3개)은 초안을 그 개수로 다시 만드십시오" }]
      : []),
    ...optionGate(p, f),
    ...listingGate(p, f),
  ];
  return items;
}

export const canRegister = (items: readonly GateItem[]) => items.every((i) => i.ok);

/**
 * 자동 채우기가 못 채운 칸 중 **아직 빈 것** — 등록 화면 "직접 넣을 것" 목록(사람이 채우면 빠진다).
 * 칸 자리 키는 registration.ts autoFieldValue 와 같다.
 */
export function openAutoLeft(p: RegisterPrepare, f: RegisterForm, left: readonly NonNullable<DraftRegistration["autoLeft"]>[number][]): NonNullable<DraftRegistration["autoLeft"]> {
  const notices = noticeInputs(p, f);
  const images = noticeImages(p);
  return left.filter((l) => {
    if (l.field === "category") return !/^\d+$/.test(f.category.trim()) || !p.meta;
    if (l.field === "notice.group") return !f.noticeGroup;
    if (l.field.startsWith("spec.")) return !filled(f.spec[l.field.slice(5) as SpecKey]);
    if (l.field.startsWith("attributes.")) {
      const name = l.field.slice("attributes.".length);
      const a = p.meta?.mandatoryAttributes.find((x) => x.name === name);
      const v = f.attrs[name] ?? "";
      return !filled(v) || (a ? !normalizeAttr(v, a).ok : false);
    }
    if (l.field.startsWith("notice.values.")) {
      const n = notices.find((x) => x.name === l.field.slice("notice.values.".length));
      if (!n) return false; // 그 항목이 없는 그룹으로 바꿨다
      const c = n.content.trim();
      return !c || (isDetailReference(c) && !(n.referenceImage && images.includes(n.referenceImage)));
    }
    return true;
  });
}
