/**
 * 쿠팡 구매옵션(attributes) 값 규격 — 등록(app/api/products/create)이 보내기 전에 맞추고, 못 맞추면 정확한 사유로 거절한다.
 * 화면 게이트(ui/src/lib/review/register.ts attributeProblem)가 같은 규칙으로 먼저 보여 준다 — 최종 판정은 여기다.
 *
 * 근거(쿠팡 상품 생성 API 문서 items[].attributes[].attributeValueName): "옵션타입명에 해당하는 Value를 단위와 함께 입력 (예시 : "200ml")",
 *    예시 `{ "attributeTypeName": "수량", "attributeValueName": "1개" }`.
 * 실측(2026-09-25, 카테고리 79995 메타): 수량 = NUMBER · basicUnit 개 · usableUnits [개, 박스, 세트] / 색상 = STRING · basicUnit "없음".
 *    수량 "5"(단위 없음)로 보낸 등록이 "유효하지 않은 구매 옵션 값 혹은 단위가 존재합니다." 로 거절됐다.
 * 2026-10-10 보강(쿠팡 상품 생성 문서 · 실패 카테고리 62681·80644·79995 메타 재조회):
 *    · attributeValueName 최대 30자 · attributeTypeName 최대 25자 — 넘으면 보내기 전에 거절한다.
 *    · 메타 attributes[].exposed: EXPOSED = 구매옵션 · NONE = 검색필터. 문서: 검색필터로 등록하려면 exposed "NONE" 을 실어야 하고
 *      빼면 구매옵션으로 등록된다 — 검색필터 칸을 구매옵션으로 보내면 "유효하지 않은 구매 옵션"이 된다(실패 원인 후보, 미검증).
 *    · 거절 5건(09-23~25)은 모두 단위 맞추기(6f6b36d, 09-25 23:34) 전이었고 그 뒤 1건은 등록됐다.
 */

import type { SupplyOptions } from "./domeggook.ts";
import { MAX_ATTRIBUTE_NAME, MAX_ATTRIBUTE_VALUE } from "../ui/src/lib/api/contract/registration.ts";
import { MAX_SALE_ITEMS, MAX_SALE_LABEL } from "../ui/src/lib/api/contract/saleComposition.ts";

export interface AttributeMeta {
  attributeTypeName: string;
  /** EXPOSED = 구매옵션 · NONE = 검색필터(쿠팡 메타) — NONE 이면 등록 본문에 exposed "NONE" 을 싣는다 */
  exposed?: string;
  dataType?: string;
  basicUnit?: string;
  usableUnits?: string[];
  inputType?: string;
  inputValues?: string[];
}

/** 쿠팡이 "단위 없음"을 이 글자로 준다 */
const NO_UNIT = "없음";

/**
 * 값 하나를 쿠팡 규격으로 맞춘다.
 * - NUMBER: 숫자만 넣었으면 기본 단위를 붙인다("5" → "5개"). 단위를 붙였으면 쓸 수 있는 단위인지 본다.
 * - STRING: 쉼표로 여러 값을 넣었으면 거절 — 한 아이템에는 값 하나다(여러 색상은 옵션 상품 = 아이템 여러 개로 올려야 한다).
 * - 고르는 칸(inputValues 가 있음): 목록에 있는 값만.
 */
export function normalizeAttributeValue(raw: string, meta: AttributeMeta): { ok: true; value: string } | { ok: false; reason: string } {
  const name = meta.attributeTypeName;
  const value = raw.trim();
  if (!value) return { ok: false, reason: `${name} — 비었습니다` };
  const r = normalizeShape(value, meta);
  if (r.ok && [...r.value].length > MAX_ATTRIBUTE_VALUE) {
    return { ok: false, reason: `${name} "${r.value}" — ${[...r.value].length}자입니다. 쿠팡 구매옵션 값은 ${MAX_ATTRIBUTE_VALUE}자까지입니다(줄이십시오)` };
  }
  return r;
}

function normalizeShape(value: string, meta: AttributeMeta): { ok: true; value: string } | { ok: false; reason: string } {
  const name = meta.attributeTypeName;
  const choices = (meta.inputValues ?? []).filter((v) => v.trim());
  if (choices.length > 0 && !choices.includes(value)) {
    return { ok: false, reason: `${name} "${value}" — 쿠팡이 정한 값 중에서 골라야 합니다: ${choices.join(", ")}` };
  }
  if (meta.dataType === "NUMBER") {
    const basic = meta.basicUnit && meta.basicUnit !== NO_UNIT ? meta.basicUnit : null;
    const units = (meta.usableUnits ?? []).filter((u) => u.trim());
    const bare = /^\d+(?:\.\d+)?$/.exec(value);
    if (bare) return { ok: true, value: basic ? `${value}${basic}` : value };
    const withUnit = /^(\d+(?:\.\d+)?)\s*(\S+)$/.exec(value);
    if (!withUnit) return { ok: false, reason: `${name} "${value}" — 숫자와 단위로 넣으십시오(예: 1${basic ?? "개"})` };
    const unit = withUnit[2];
    const allowed = units.length > 0 ? units : basic ? [basic] : [];
    if (allowed.length > 0 && !allowed.includes(unit)) {
      return { ok: false, reason: `${name} "${value}" — 단위 '${unit}'는 쓸 수 없습니다. 쓸 수 있는 단위: ${allowed.join(", ")}` };
    }
    return { ok: true, value: `${withUnit[1]}${unit}` };
  }
  if (/[,，]/.test(value)) {
    return {
      ok: false,
      reason: `${name} "${value}" — 값이 여러 개입니다. 한 아이템에는 ${name} 하나만 넣습니다(여러 ${name}은 옵션 등록 — 옵션마다 아이템 하나로 올립니다)`,
    };
  }
  return { ok: true, value };
}

/**
 * 판매 한 건에 들어가는 개수 — 구매옵션 "수량"이 "N개"면 N. 없으면 1(쿠팡 기본 1개 구성).
 * 🔴 박스·세트처럼 개수로 바꿀 수 없는 단위면 null — 원가(단가 × 개수)를 셀 수 없어 호출자가 사유로 알린다.
 */
export function unitsPerSale(attributes: readonly { attributeTypeName: string; attributeValueName: string }[]): number | null {
  const qty = attributes.find((a) => a.attributeTypeName === "수량");
  if (!qty) return 1;
  const m = /^(\d+)\s*개$/.exec(qty.attributeValueName.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}

type AttributeValue = { attributeTypeName: string; attributeValueName: string; exposed?: "NONE" };

/** 등록 본문 한 칸 — 메타가 검색필터(exposed NONE)라고 하면 그 표시를 싣는다(빼면 쿠팡은 구매옵션으로 받는다) */
export function attributeEntry(name: string, value: string, meta: Partial<AttributeMeta> | undefined): AttributeValue {
  return meta?.exposed === "NONE" ? { attributeTypeName: name, attributeValueName: value, exposed: "NONE" } : { attributeTypeName: name, attributeValueName: value };
}

/** 모델명은 attributes 입력이 아니라 사양(specIn.modelNo)으로 따로 싣는다 — create 가 맨 앞에 붙인다 */
const MODEL_ATTRIBUTE = "모델명/품번";

/**
 * 공통 구매옵션(모든 아이템에 같은 값) — 화면이 보낸 값을 규격대로 맞춘다(create 가 쓰던 반복문을 뺀 것).
 * 🔴 옵션 등록이면 setAttributes 가 가리키는 이름은 뺀다(아이템마다 옵션 값으로 싣는다). 모델명/품번·빈 값도 뺀다.
 */
export function commonAttributeValues(
  given: ReadonlyMap<string, string>,
  metaByName: ReadonlyMap<string, Partial<AttributeMeta>>,
  optionSetNames: ReadonlySet<string>,
): { values: AttributeValue[]; problems: string[] } {
  const values: AttributeValue[] = [];
  const problems: string[] = [];
  for (const [name, raw] of given) {
    if (name === MODEL_ATTRIBUTE || !raw || optionSetNames.has(name)) continue;
    const m = metaByName.get(name);
    if ([...name].length > MAX_ATTRIBUTE_NAME) {
      problems.push(`구매옵션 이름 "${name}" — 쿠팡은 ${MAX_ATTRIBUTE_NAME}자까지 받습니다`);
      continue;
    }
    // 메타에 없는 이름도 값 규격(쉼표·30자)은 본다
    const norm = normalizeAttributeValue(raw, { ...(m ?? {}), attributeTypeName: name });
    if (norm.ok) values.push(attributeEntry(name, norm.value, m));
    else problems.push(norm.reason);
  }
  return { values, problems };
}

/** 쿠팡 상품 생성 API 문서 — items 최대 200개 · itemName 최대 150자(아이템마다 중복 불가) */
export const MAX_OPTION_ITEMS = MAX_SALE_ITEMS;
export const MAX_ITEM_NAME = MAX_SALE_LABEL;
const MAX_BUY_COUNT = 999;

/** 옵션 한 개 = 쿠팡 아이템 한 개. 공통 필드(이미지·상세·고시·인증 …)는 create 가 붙인다 */
export interface OptionItemPlan {
  key: string;
  label: string;
  /** 쿠팡 itemName = 도매꾹 조합 이름(자르지 않는다 — 150자를 넘으면 거절) */
  itemName: string;
  salePrice: number;
  /** min(⌊옵션 재고 ÷ 한 건 개수⌋, 999) */
  maximumBuyCount: number;
  /** 이 아이템에만 붙는 구매옵션 — 옵션 단계 순서대로 { setAttributes[i]: values[i] }(규격 맞춘 값) */
  attributes: AttributeValue[];
  /** 등록 시점 옵션 추가금 — 감시(lib/watch.ts)가 옵션 추가금 인상을 잰다 */
  addPrice: number;
  /** 이 아이템 한 건에 보내는 개수 — 묶음 판매(2개·3개 세트)면 그 수, 아니면 공통 한 건 개수(perSale) */
  units: number;
}

/**
 * 🔴 옵션 등록(쿠팡 한 상품 = 아이템 여러 개)의 조립·검증 — create 가 쿠팡에 보내기 전에 부른다(순수 함수 · 시험 대상).
 * 화면이 보낸 것은 "고른 키와 그 판매가"뿐이다 — 키·재고·판매 가능·숨김은 create 가 지금 읽은 도매꾹 상세(options)로 본다.
 * 거절 사유는 모두 모아 한 번에 돌려준다(옵션 이름·키와 함께).
 *
 * 원가 장부(ledgerCost)는 상품 단위 한 값이다: 고른 옵션 원가(기본 공급가 + 추가금)가 모두 같으면 그 값 × 한 건 개수,
 * 다르면 **가장 비싼 옵션 원가** × 한 건 개수(costVaries = true — 가격 하한 경보가 싼 옵션 기준으로 느슨해지지 않게). 기본 원가 미확인이면 null.
 */
export function buildOptionItems(input: {
  options: SupplyOptions | null;
  optionsError: string | null;
  /**
   * label = 화면이 고를 때 본 조합 이름 — 그 사이 공급사가 옵션을 바꿔 키 번호가 다른 옵션을 가리키면 거절한다.
   * units = 묶음 개수(2개·3개 세트). 하나라도 있으면 **묶음 모드** — 같은 조합을 개수별로 여러 아이템으로 올리고 아이템마다 구매옵션 수량을 단다.
   * 묶음 모드에서 매입처 옵션이 없는 상품은 key "" · label "" 한 조합으로 본다(아래 options 가 null 이어도 된다).
   */
  picks: readonly { key: string; label: string; sellPrice: number; units?: number }[];
  setAttributes: readonly string[];
  metaByName: ReadonlyMap<string, Partial<AttributeMeta>>;
  /** 판매 한 건 개수(공통 구매옵션 수량 — unitsPerSale) */
  perSale: number;
  /** 공급사 최소 재판매가(미설정 null) */
  resaleMinimum: number | null;
  /** 기본 공급가(lib/margin.ts purchaseCost). 원가 미확인이면 null */
  baseCost: number | null;
  /** 매입처 재고 — 옵션 없는 상품의 묶음 모드에서 한 조합의 재고로 쓴다 */
  inventory?: number;
}):
  | { ok: true; items: OptionItemPlan[]; ledgerCost: number | null; costVaries: boolean; bundle: boolean }
  | { ok: false; reason: string } {
  const { picks, setAttributes, perSale } = input;
  const bundle = picks.some((p) => p.units !== undefined);
  if (input.optionsError && !(bundle && picks.every((p) => p.key === ""))) return { ok: false, reason: `옵션 등록 불가 — ${input.optionsError}` };
  // 옵션 없는 상품의 묶음 — 한 조합(key "")으로 본다
  const options: SupplyOptions | null =
    input.options ?? (bundle && picks.every((p) => p.key === "")
      ? { sets: [], items: [{ key: "", values: [], label: "", addPrice: 0, stock: input.inventory ?? 0, sellable: true, hidden: false }] }
      : null);
  if (!options) return { ok: false, reason: "매입처 상품에 옵션(조합 2개 이상)이 없습니다 — 옵션 없이 한 아이템으로 등록하십시오" };
  if (bundle) {
    const bad = picks.filter((p) => !Number.isInteger(p.units) || (p.units ?? 0) < 1 || (p.units ?? 0) > 100);
    if (bad.length) return { ok: false, reason: `묶음 개수는 1~100 정수여야 합니다 — ${bad.map((p) => `${p.label || "단일"} ${p.units}`).join(", ")}` };
    if (!input.metaByName.has("수량")) return { ok: false, reason: "이 카테고리에는 구매옵션 '수량'이 없어 묶음(2개·3개 세트)을 옵션으로 올릴 수 없습니다" };
  }
  if (picks.length === 0) return { ok: false, reason: "올릴 옵션을 하나 이상 고르십시오" };
  if (picks.length > MAX_OPTION_ITEMS) {
    return { ok: false, reason: `옵션 ${picks.length}개 — 쿠팡은 한 상품에 아이템 ${MAX_OPTION_ITEMS}개까지 받습니다` };
  }
  const setNames = options.sets.map((s) => s.name);
  if (setAttributes.length !== options.sets.length) {
    return {
      ok: false,
      reason: `옵션 단계 ${options.sets.length}개(${setNames.join(" · ")})마다 쿠팡 구매옵션 이름이 하나씩 필요합니다 — 받은 것 ${setAttributes.length}개(${setAttributes.join(" · ")})`,
    };
  }
  const attrNames = setAttributes.map((n) => n.trim());
  const nameProblems: string[] = [];
  for (const [i, n] of attrNames.entries()) {
    if (!n) nameProblems.push(`${setNames[i]} 단계의 쿠팡 구매옵션 이름이 비었습니다`);
    else if (n === MODEL_ATTRIBUTE) nameProblems.push(`${MODEL_ATTRIBUTE}은 옵션 이름으로 쓸 수 없습니다(모델명은 따로 싣습니다)`);
    // 수량을 옵션마다 달리하면 한 건 개수(원가 = 단가 × 개수 · unitCount)가 옵션마다 달라진다 — 그 원가는 아직 셀 수 없다
    else if (n === "수량") nameProblems.push("수량은 옵션 이름으로 쓸 수 없습니다 — 옵션마다 한 건 개수가 달라지면 원가를 셀 수 없습니다(수량은 공통 구매옵션으로 넣으십시오)");
    else if (attrNames.indexOf(n) !== i) nameProblems.push(`쿠팡 구매옵션 이름 '${n}'이 두 단계에 겹칩니다`);
  }
  if (nameProblems.length > 0) return { ok: false, reason: `옵션 이름 오류 — ${nameProblems.join(" / ")}` };

  const byKey = new Map(options.items.map((it) => [it.key, it]));
  const problems: string[] = [];
  const items: OptionItemPlan[] = [];
  const costs: number[] = [];
  const seenKeys = new Set<string>();
  const seenNames = new Set<string>();
  const seenValues = new Set<string>();
  for (const pick of picks) {
    const units = pick.units ?? perSale;
    const pickId = bundle ? `${pick.key}@${units}` : pick.key;
    if (seenKeys.has(pickId)) {
      problems.push(bundle ? `옵션 ${pick.label || "단일"} ${units}개 묶음을 두 번 골랐습니다` : `옵션 키 ${pick.key} 를 두 번 골랐습니다`);
      continue;
    }
    seenKeys.add(pickId);
    const opt = byKey.get(pick.key);
    if (!opt) {
      problems.push(`옵션 키 ${pick.key} — 지금 도매꾹 상세에 없는 옵션입니다`);
      continue;
    }
    // 묶음 모드의 아이템 이름 — "블랙 3개" · 옵션 없는 상품은 "3개"(쿠팡 아이템 이름은 겹칠 수 없다)
    const itemName = bundle ? [opt.label, `${units}개`].filter(Boolean).join(" ") : opt.label;
    const who = bundle ? `'${itemName}'` : `옵션 '${opt.label}'(${opt.key})`;
    if (pick.label !== opt.label) {
      problems.push(`옵션 키 ${pick.key} — 고를 때는 '${pick.label}' 이었는데 지금 도매꾹에서는 '${opt.label}' 입니다(공급사가 옵션을 바꿨습니다 — 등록 정보를 다시 불러오십시오)`);
      continue;
    }
    if (!opt.sellable) problems.push(`${who} — 이 시장에서 팔지 않는 옵션입니다`);
    if (opt.hidden) problems.push(`${who} — ${opt.ended ? "공급사가 판매종료한 옵션입니다" : "공급사가 숨긴 옵션입니다"}`);
    if (opt.stock < units) problems.push(`${who} — 재고 ${opt.stock}개 < 한 건에 보내는 수량 ${units}개`);
    if (!Number.isInteger(pick.sellPrice) || pick.sellPrice < 1 || pick.sellPrice > 100_000_000) {
      problems.push(`${who} — 판매가 ${pick.sellPrice} 는 1~100,000,000 원 정수여야 합니다`);
    } else if (input.resaleMinimum != null && pick.sellPrice / units < input.resaleMinimum) {
      // 공급사 최소 재판매가는 개당 값이다 — 묶음은 개당 가격으로 본다
      problems.push(
        `${who} — ${units === 1 ? `판매가 ${pick.sellPrice.toLocaleString("ko-KR")}원` : `개당 ${Math.floor(pick.sellPrice / units).toLocaleString("ko-KR")}원(${units}개 ${pick.sellPrice.toLocaleString("ko-KR")}원)`} < 공급사 최소 재판매가 ${input.resaleMinimum.toLocaleString("ko-KR")}원(공급사 규정 위반)`,
      );
    }
    if (itemName.length > MAX_ITEM_NAME) problems.push(`${who} — 이름이 ${itemName.length}자로 쿠팡 아이템 이름 한도 ${MAX_ITEM_NAME}자를 넘습니다`);
    if (seenNames.has(itemName)) problems.push(`${who} — 같은 이름의 옵션이 이미 있습니다(쿠팡 아이템 이름은 겹칠 수 없습니다)`);
    seenNames.add(itemName);
    if (input.baseCost != null) {
      const cost = input.baseCost + opt.addPrice;
      if (cost <= 0) problems.push(`${who} — 원가(기본 ${input.baseCost.toLocaleString("ko-KR")}원 + 추가금 ${opt.addPrice.toLocaleString("ko-KR")}원)가 0원 이하입니다`);
      costs.push(cost);
    }
    const attributes: AttributeValue[] = [];
    for (const [i, name] of attrNames.entries()) {
      const m = input.metaByName.get(name);
      // 메타에 있는 이름이면 그 규격(단위·고르는 값), 없으면 자유 옵션 이름이라 값 그대로 — 쉼표(값 여러 개) 규칙만 적용된다
      const norm = normalizeAttributeValue(opt.values[i], { ...(m ?? {}), attributeTypeName: name });
      if (norm.ok) attributes.push({ attributeTypeName: name, attributeValueName: norm.value });
      else problems.push(`${who} — ${norm.reason}`);
    }
    // 묶음 모드 — 구매옵션 수량이 아이템마다 다르다("3개")
    if (bundle) {
      const m = input.metaByName.get("수량");
      const norm = normalizeAttributeValue(`${units}개`, { ...(m ?? {}), attributeTypeName: "수량" });
      if (norm.ok) attributes.push({ attributeTypeName: "수량", attributeValueName: norm.value });
      else problems.push(`${who} — ${norm.reason}`);
    }
    // 쿠팡: 노출 구매옵션 값이 모두 겹치는 아이템은 등록 불가 — 규격 맞추기로 두 값이 같아질 수 있다("5" · "5개")
    if (attributes.length === attrNames.length + (bundle ? 1 : 0)) {
      const tuple = JSON.stringify(attributes.map((a) => a.attributeValueName));
      if (seenValues.has(tuple)) problems.push(`${who} — 옵션 값(${attributes.map((a) => a.attributeValueName).join(" / ")})이 다른 옵션과 모두 같습니다`);
      seenValues.add(tuple);
    }
    items.push({
      key: opt.key,
      label: opt.label,
      itemName,
      salePrice: pick.sellPrice,
      maximumBuyCount: Math.min(Math.floor(opt.stock / units), MAX_BUY_COUNT),
      attributes,
      addPrice: opt.addPrice,
      units,
    });
  }
  if (problems.length > 0) return { ok: false, reason: `옵션 등록 불가 — ${problems.join(" / ")}` };
  const unitCost = costs.length > 0 ? Math.max(...costs) : null;
  return {
    ok: true,
    items,
    // 묶음 모드는 개수가 아이템마다 달라 장부에는 **1개 원가**를 쓴다(주문 쪽이 판매자 상품코드의 @개수로 곱한다 — app/api/v2/_lib/orders.ts)
    ledgerCost: unitCost == null ? null : unitCost * (bundle ? 1 : perSale),
    costVaries: costs.some((c) => c !== costs[0]),
    bundle,
  };
}
