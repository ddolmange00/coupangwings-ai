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
  /** 마지막 저장 시각 */
  updatedAt: string;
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
  return { ok: true, value: out };
}
