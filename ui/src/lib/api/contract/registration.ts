import type { SpecKey } from "./drafts.ts";

/**
 * 초안에 **저장되는 쿠팡 등록 입력** — 쿠팡 Wing 상품 등록 화면의 칸 순서(기본정보 · 카테고리 · 옵션 · 이미지 · 상세설명 ·
 * 상품정보제공고시 · 검색어 · 배송·반품 · 구비서류)를 따른다. product_draft.registration_json 한 칸(lib/sourcingSchema.ts).
 *
 * 🔴 왜(대표님 2026-10-10 "쿠팡 상세페이지 입력칸이랑 너무 다르고 … 빠진 내용이 너무 많아서 쓸 수가 없다"):
 *    고시·구매옵션·카테고리·인증 유형이 등록 화면의 상태로만 살아 새로고침하면 사라졌고, 카테고리는 불러올 때마다 다시 추천받았다.
 * 🔴 한 번 미리 채우고(카테고리 추천·고시 제안·구매옵션) 그다음은 사람이 고친다 — 등록 준비·미리보기·등록이 이 값을 읽는다.
 * 🔴 상세페이지 본문(요약·셀링포인트·사양·사진·내용 블록)은 여기 두지 않는다 — 그것은 초안 조각(sections)이 진실이다.
 *    여기 있는 사양(spec)은 **등록 화면에서 덮은 값**(DraftOverride)을 저장한 것이고, 렌더가 조각 위에 같은 규칙으로 덮는다.
 * 저장하지 않는 것: 법무 확인 표시·이미지 문구 확인·승인요청 여부 — 등록할 그 순간 사람이 다시 확인해야 하는 것이다.
 */
export interface DraftRegistration {
  /** 쿠팡 카테고리 — how: predicted = 쿠팡 추천을 받아 둔 것(사람 확인 전) · human = 사람이 고르거나 확인함 */
  category: { code: string; name: string | null; how: "predicted" | "human" } | null;
  /** 노출상품명(쿠팡 상품명) — null 이면 도매 원문을 쿠팡 규칙으로 다듬은 제안 */
  title: string | null;
  /** 상품군 이름(쿠팡 generalProductName) — 크기·색상 같은 옵션 말이 없는 이름. null 이면 보내지 않는다 */
  generalProductName: string | null;
  /** 등록 화면에서 덮은 사양(브랜드·모델명·제조사·원산지·KC …) — 빈 칸은 덮지 않는다 */
  spec: Partial<Record<SpecKey, string>>;
  /** 판매가(옵션 없는 상품 · 옵션 상품은 기본 판매가). null = 아직 안 정함 */
  sellPrice: number | null;
  /** 필수 구매옵션(모든 아이템 공통) — 쿠팡 이름 → 입력값(단위 포함, 예: "1개") */
  attributes: Record<string, string>;
  /** 옵션 등록 — 단계별 쿠팡 구매옵션 이름 · 고른 조합 키 · 조합별 판매가. 옵션 없는 상품은 null */
  options: { setAttributes: string[]; picked: string[]; prices: Record<string, number> } | null;
  /** 묶음 판매 개수 — [1] 이면 묶음 없음 */
  bundleUnits: number[];
  /** 상품정보제공고시 — 고른 그룹과 항목 값·근거 사진 */
  notice: { group: string; values: Record<string, string>; references: Record<string, string> } | null;
  /** 인증 유형(쿠팡 certificationType) · 인증 대상인데 번호 없이 올리는 이유 */
  certification: { type: string; exemptReason: string };
  /**
   * 쿠팡 '추가 이미지'(imageType DETAIL, 최대 9장) — 초안 사진 안에서만. null = 아직 안 고름(등록 준비가 쿠팡 규격을 통과한 것으로 제안).
   * 상세페이지 본문 사진(상품 사진 조각)과 별개다 — 쿠팡 상품 사진 넘기기 칸에 보이는 사진이다.
   */
  extraImages: string[] | null;
  /**
   * 자동으로 채운 칸의 출처 표시(빈 칸 자동 채우기 — lib/registrationAutofill.ts). 키 = 칸 자리(autoFieldValue 참고), value = 채운 값.
   * 🔴 사람이 그 칸을 고치면(값이 value 와 달라지면) 표시를 지운다 — liveAutoMarks. 없으면(옛 저장값) 자동으로 채운 칸이 없다.
   */
  auto?: Record<string, AutoMark>;
  /** 마지막 자동 채우기가 근거를 못 찾아 비워 둔 칸과 그 이유 — 사람이 직접 넣을 것. 칸이 채워지면 화면이 뺀다 */
  autoLeft?: AutoLeft[];
  /** 마지막 저장 시각 */
  updatedAt: string;
}

/** 자동으로 채운 칸 하나 — 출처(사람이 읽는 말) · 채운 시각 · 채운 값 */
export interface AutoMark {
  source: string;
  at: string;
  value: string;
}

/** 자동으로 못 채운 칸 하나 */
export interface AutoLeft {
  field: string;
  label: string;
  reason: string;
  /** 자료를 못 읽어서(공급사 상세 실패 · 이미지 문구 검사 없음·일부 실패) 비운 칸 — 다시 시도하면 채워질 수 있다. '공급사 미제공'과 다르다 */
  retry?: boolean;
}

/**
 * 판매자 품번 — 쿠팡 모델명/품번 칸에 실제 모델명이 없을 때 쓰는 공급사 상품번호(대표님 2026-10-11 승인).
 * 🔴 고시 '품명 및 모델명' 은 이 값이면 "(모델명 …)" 이 아니라 "(판매자 품번 …)" 으로 적는다(noticeSuggestion modelLabel).
 */
export const sellerModelCode = (supplyNo: string): string => `DG-${supplyNo.trim()}`;

/**
 * 출처 표시 키가 가리키는 칸의 지금 값 — "category" · "spec.<키>" · "attributes.<이름>" · "notice.group" ·
 * "notice.values.<항목>" · "notice.references.<항목>". 모르는 키는 null.
 */
export function autoFieldValue(reg: Pick<DraftRegistration, "category" | "spec" | "attributes" | "notice">, key: string): string | null {
  if (key === "category") return reg.category?.code ?? null;
  if (key === "notice.group") return reg.notice?.group ?? null;
  const at = (prefix: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : null);
  const spec = at("spec.");
  if (spec !== null) return (reg.spec as Record<string, string | undefined>)[spec] ?? null;
  const attr = at("attributes.");
  if (attr !== null) return reg.attributes[attr] ?? null;
  const value = at("notice.values.");
  if (value !== null) return reg.notice?.values[value] ?? null;
  const ref = at("notice.references.");
  if (ref !== null) return reg.notice?.references[ref] ?? null;
  return null;
}

/**
 * 저장이 겹쳤을 때(409) 합치기 — base = 이 화면이 마지막으로 읽은·저장한 값 · mine = 지금 화면 값 · theirs = 지금 저장값(자동 채우기 등).
 * 이 화면에서 **바꾼 칸만** mine, 나머지는 theirs. 칸 단위: 사양·구매옵션·고시 값·근거 사진은 키마다, 그 밖은 칸 통째로.
 * 출처 표시·못 채운 칸 목록은 theirs 것을 쓰고, 합친 값과 달라진 칸의 표시는 뗀다.
 */
export function mergeRegistration(base: DraftRegistration | null, mine: DraftRegistration, theirs: DraftRegistration | null): DraftRegistration {
  if (!theirs) return mine;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const pick = <K extends keyof DraftRegistration>(k: K): DraftRegistration[K] => (same(mine[k], base?.[k]) ? theirs[k] : mine[k]);
  const mergeMap = (b: Record<string, string> | undefined, m: Record<string, string>, t: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = { ...t };
    for (const k of new Set([...Object.keys(m), ...Object.keys(b ?? {})])) {
      if (same(m[k], b?.[k])) continue;
      if (m[k] === undefined) delete out[k];
      else out[k] = m[k]!;
    }
    return out;
  };
  let notice: DraftRegistration["notice"];
  if (!same(mine.notice?.group, base?.notice?.group)) notice = mine.notice;
  else if (!theirs.notice) notice = mine.notice;
  else
    notice = {
      group: theirs.notice.group,
      values: mergeMap(base?.notice?.values, mine.notice?.values ?? {}, theirs.notice.values),
      references: mergeMap(base?.notice?.references, mine.notice?.references ?? {}, theirs.notice.references),
    };
  const merged: DraftRegistration = {
    category: pick("category"),
    title: pick("title"),
    generalProductName: pick("generalProductName"),
    spec: mergeMap(base?.spec as Record<string, string> | undefined, mine.spec as Record<string, string>, theirs.spec as Record<string, string>) as DraftRegistration["spec"],
    sellPrice: pick("sellPrice"),
    attributes: mergeMap(base?.attributes, mine.attributes, theirs.attributes),
    options: pick("options"),
    bundleUnits: pick("bundleUnits"),
    notice,
    certification: pick("certification"),
    extraImages: pick("extraImages"),
    updatedAt: theirs.updatedAt,
  };
  const auto = liveAutoMarks(theirs.auto, merged);
  return { ...merged, ...(Object.keys(auto).length ? { auto } : {}), ...(theirs.autoLeft?.length ? { autoLeft: theirs.autoLeft } : {}) };
}

/** 아직 살아 있는 출처 표시 — 칸 값이 채운 값 그대로인 것만(사람이 고친 칸은 표시를 뗀다) */
export function liveAutoMarks(auto: Record<string, AutoMark> | undefined, reg: Pick<DraftRegistration, "category" | "spec" | "attributes" | "notice">): Record<string, AutoMark> {
  const out: Record<string, AutoMark> = {};
  for (const [key, mark] of Object.entries(auto ?? {})) if (autoFieldValue(reg, key) === mark.value) out[key] = mark;
  return out;
}

/** 쿠팡 추가 이미지 상한(상품 생성 API 문서 images DETAIL "최대 9개") */
export const MAX_EXTRA_IMAGES = 9;
/** 쿠팡 검색어 — 상품 생성 API 문서 items[].searchTags: "1개의 검색어 당 20자 이내로, 최대 20개" · 특수문자는 !@#$%^&*-+;:'. 만 */
export const MAX_SEARCH_TAGS = 20;
export const MAX_SEARCH_TAG_LEN = 20;
/** 쿠팡 구매옵션 값 한도(attributeValueName 최대 30자) · 이름 한도(attributeTypeName 최대 25자) */
export const MAX_ATTRIBUTE_VALUE = 30;
export const MAX_ATTRIBUTE_NAME = 25;
/** 쿠팡 상품군 이름 — 문서에 길이 한도가 적혀 있지 않아 상품명 한도(100자)를 쓴다 */
export const MAX_GENERAL_NAME = 100;

const TAG_ALLOWED = /^[\p{L}\p{N}\s!@#$%^&*\-+;:'.]+$/u;

/**
 * 검색어를 쿠팡 규칙에 맞춘다 — 허용 안 되는 특수문자는 빼고(값이 남으면), 20자 넘는 것·겹치는 것은 뺀다. 최대 20개.
 * 무엇을 뺐는지 돌려준다(조용히 버리지 않는다).
 */
export function searchTagsForCoupang(raw: readonly string[]): { tags: string[]; dropped: string[] } {
  const tags: string[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const t = String(r).replace(/[^\p{L}\p{N}\s!@#$%^&*\-+;:'.]/gu, " ").replace(/\s+/g, " ").trim();
    if (!t || !TAG_ALLOWED.test(t)) {
      if (String(r).trim()) dropped.push(`${r}(쓸 수 없는 문자)`);
      continue;
    }
    if ([...t].length > MAX_SEARCH_TAG_LEN) {
      dropped.push(`${t}(${MAX_SEARCH_TAG_LEN}자 초과)`);
      continue;
    }
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (tags.length >= MAX_SEARCH_TAGS) {
      dropped.push(`${t}(${MAX_SEARCH_TAGS}개 초과)`);
      continue;
    }
    tags.push(t);
  }
  return { tags, dropped };
}

/** 빈 등록 입력 — 아직 아무것도 안 정한 초안 */
export function emptyRegistration(now = new Date().toISOString()): DraftRegistration {
  return {
    category: null,
    title: null,
    generalProductName: null,
    spec: {},
    sellPrice: null,
    attributes: {},
    options: null,
    bundleUnits: [1],
    notice: null,
    certification: { type: "NOT_REQUIRED", exemptReason: "" },
    extraImages: null,
    updatedAt: now,
  };
}

const SPEC_KEYS: readonly SpecKey[] = ["brand", "modelNo", "kcCert", "material", "color", "power", "size", "weight", "madeIn", "maker"];
const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);
const strMap = (v: unknown, maxKeys: number, maxLen: number): Record<string, string> | null => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, maxKeys)) {
    if (typeof x !== "string") return null;
    out[k.slice(0, 100)] = x.slice(0, maxLen);
  }
  return out;
};

/**
 * 저장 본문 → 등록 입력. 모양만 본다(값의 옳고 그름 — 쿠팡 규격·고시 필수값 — 은 등록 게이트가 본다).
 * 🔴 사진은 여기서 초안 사진 안인지 모른다 — 저장하는 쪽(lib/draftEdit.ts)이 초안 사진 목록과 대조한다.
 */
export function parseRegistration(raw: unknown, now = new Date().toISOString()): { ok: true; value: DraftRegistration } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "registration 은 객체여야 합니다" };
  const b = raw as Record<string, unknown>;
  const out = emptyRegistration(now);
  if (b.category !== undefined && b.category !== null) {
    const c = b.category as Record<string, unknown>;
    const code = typeof c?.code === "string" ? c.code.trim() : "";
    if (!/^\d{1,12}$/.test(code)) return { ok: false, reason: "registration.category.code 는 숫자 글자여야 합니다" };
    if (c.how !== "predicted" && c.how !== "human") return { ok: false, reason: "registration.category.how 는 predicted·human 중 하나여야 합니다" };
    out.category = { code, name: str(c.name, 200) || null, how: c.how };
  }
  if (b.title !== undefined && b.title !== null) {
    const t = str(b.title, 100);
    if (t === null) return { ok: false, reason: "registration.title 은 글자여야 합니다" };
    out.title = t || null;
  }
  if (b.generalProductName !== undefined && b.generalProductName !== null) {
    const t = str(b.generalProductName, MAX_GENERAL_NAME);
    if (t === null) return { ok: false, reason: "registration.generalProductName 은 글자여야 합니다" };
    out.generalProductName = t || null;
  }
  if (b.spec !== undefined) {
    const m = strMap(b.spec, 20, 100);
    if (!m) return { ok: false, reason: "registration.spec 은 글자 값 객체여야 합니다" };
    for (const k of SPEC_KEYS) if (m[k]?.trim()) out.spec[k] = m[k]!.trim();
  }
  if (b.sellPrice !== undefined && b.sellPrice !== null) {
    const n = b.sellPrice;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 100_000_000) return { ok: false, reason: "registration.sellPrice 는 0~100,000,000 정수여야 합니다" };
    out.sellPrice = n > 0 ? n : null;
  }
  if (b.attributes !== undefined) {
    const m = strMap(b.attributes, 50, MAX_ATTRIBUTE_VALUE * 4);
    if (!m) return { ok: false, reason: "registration.attributes 는 글자 값 객체여야 합니다" };
    out.attributes = m;
  }
  if (b.options !== undefined && b.options !== null) {
    const o = b.options as Record<string, unknown>;
    if (!Array.isArray(o?.setAttributes) || !Array.isArray(o.picked) || o.setAttributes.some((x) => typeof x !== "string") || o.picked.some((x) => typeof x !== "string") || o.picked.length > 500) {
      return { ok: false, reason: "registration.options 는 { setAttributes 글자[], picked 글자[], prices } 여야 합니다" };
    }
    const prices: Record<string, number> = {};
    if (o.prices && typeof o.prices === "object" && !Array.isArray(o.prices)) {
      for (const [k, v] of Object.entries(o.prices as Record<string, unknown>).slice(0, 500)) {
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100_000_000) return { ok: false, reason: `registration.options.prices.${k} 는 0 이상 정수여야 합니다` };
        prices[k] = v;
      }
    }
    out.options = { setAttributes: (o.setAttributes as string[]).map((s) => s.trim().slice(0, MAX_ATTRIBUTE_NAME * 2)), picked: o.picked as string[], prices };
  }
  if (b.bundleUnits !== undefined) {
    if (!Array.isArray(b.bundleUnits) || b.bundleUnits.length === 0 || b.bundleUnits.length > 10 || b.bundleUnits.some((u) => typeof u !== "number" || !Number.isInteger(u) || u < 1 || u > 100)) {
      return { ok: false, reason: "registration.bundleUnits 는 1~100 정수 1~10개여야 합니다" };
    }
    out.bundleUnits = [...new Set(b.bundleUnits as number[])].sort((x, y) => x - y);
  }
  if (b.notice !== undefined && b.notice !== null) {
    const n = b.notice as Record<string, unknown>;
    const group = str(n?.group, 200);
    const values = strMap(n?.values ?? {}, 60, 1000);
    const references = strMap(n?.references ?? {}, 60, 500);
    if (group === null || !values || !references) return { ok: false, reason: "registration.notice 는 { group, values, references } 여야 합니다" };
    out.notice = { group, values, references };
  }
  if (b.certification !== undefined) {
    const c = b.certification as Record<string, unknown>;
    const type = str(c?.type, 100);
    const exemptReason = str(c?.exemptReason ?? "", 500);
    if (type === null || exemptReason === null) return { ok: false, reason: "registration.certification 은 { type, exemptReason } 글자여야 합니다" };
    out.certification = { type: type || "NOT_REQUIRED", exemptReason };
  }
  if (b.extraImages !== undefined && b.extraImages !== null) {
    if (!Array.isArray(b.extraImages) || b.extraImages.some((u) => typeof u !== "string" || !/^https?:\/\//i.test(u))) {
      return { ok: false, reason: "registration.extraImages 는 http(s) 주소 배열이어야 합니다" };
    }
    const urls = [...new Set(b.extraImages as string[])];
    if (urls.length > MAX_EXTRA_IMAGES) return { ok: false, reason: `쿠팡 추가 이미지는 ${MAX_EXTRA_IMAGES}장까지입니다 — 지금 ${urls.length}장` };
    out.extraImages = urls;
  }
  if (b.auto !== undefined && b.auto !== null) {
    if (typeof b.auto !== "object" || Array.isArray(b.auto)) return { ok: false, reason: "registration.auto 는 { 칸: { source, at, value } } 객체여야 합니다" };
    const auto: Record<string, AutoMark> = {};
    for (const [k, v] of Object.entries(b.auto as Record<string, unknown>).slice(0, 80)) {
      const m = v as Record<string, unknown> | null;
      if (!m || typeof m !== "object" || typeof m.source !== "string" || typeof m.at !== "string" || typeof m.value !== "string") {
        return { ok: false, reason: `registration.auto.${k} 는 { source, at, value } 글자여야 합니다` };
      }
      auto[k.slice(0, 200)] = { source: m.source.slice(0, 200), at: m.at.slice(0, 40), value: m.value.slice(0, 1000) };
    }
    if (Object.keys(auto).length) out.auto = auto;
  }
  if (b.autoLeft !== undefined && b.autoLeft !== null) {
    if (!Array.isArray(b.autoLeft)) return { ok: false, reason: "registration.autoLeft 는 배열이어야 합니다" };
    const left: AutoLeft[] = [];
    for (const raw of b.autoLeft.slice(0, 80)) {
      const l = raw as Record<string, unknown> | null;
      if (!l || typeof l.field !== "string" || typeof l.label !== "string" || typeof l.reason !== "string") return { ok: false, reason: "registration.autoLeft 는 { field, label, reason } 글자 배열이어야 합니다" };
      left.push({ field: l.field.slice(0, 200), label: l.label.slice(0, 200), reason: l.reason.slice(0, 500), ...(l.retry === true ? { retry: true } : {}) });
    }
    if (left.length) out.autoLeft = left;
  }
  return { ok: true, value: out };
}
