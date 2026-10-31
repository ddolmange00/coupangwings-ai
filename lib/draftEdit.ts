import type { ProductSpec } from "./detailPage.ts";
import { renderDraft, SPEC_LABEL, SPEC_MAP, type SpecTextKey } from "./draftRender.ts";
import type { DraftSection, ProductDraft } from "./productDraft.ts";
import { cleanSpecValue } from "../ui/src/lib/api/contract/specValues.ts";
import { searchTagsForCoupang } from "../ui/src/lib/api/contract/registration.ts";
import { DETAIL_BLOCK_LABEL, DETAIL_LINE_LEN, DETAIL_LINES_MAX, isDetailBlock, type DetailBlock } from "../ui/src/lib/api/contract/detailContent.ts";

/**
 * 검수 화면(S8)에서 사람이 고친 것을 **초안 조각에** 되돌려 쓴다(ui/README.md C-5 · A-7 #32).
 *
 * 🔴 고친 것은 조각에 남는다 — 새로고침·다음 날 자동 검수·등록(renderDraft)이 모두 같은 조각을 읽는다.
 *    "검수한 것이 나간다"가 편집 뒤에도 성립하려면 편집본이 곧 초안이어야 한다.
 * 🔴 사진은 초안이 가진 목록 **안에서만** 고른다(사용권이 확인된 공급사 원본만 — draftCopy imageReusable).
 *    처음 고를 때 원래 목록을 "상품 사진 (전체)" 조각에 보관해, 뺀 사진을 다시 넣을 수 있게 한다.
 * 🔴 빈 값은 "지운다"는 뜻이다(요약·강조 문구·사양 칸). 안 보낸 칸은 건드리지 않는다.
 */

export const SUMMARY_MAX = 300;
export const HIGHLIGHT_MAX = 8;
export const HIGHLIGHT_LEN = 80;
export const SPEC_VALUE_MAX = 100;
export const ALL_IMAGES_HEADING = "상품 사진 (전체)";

export interface DraftEdit {
  summary?: string | null;
  highlights?: string[] | null;
  spec?: Partial<Record<SpecTextKey, string>> | null;
  /** 상세 사진 — 순서 그대로. 초안 사진 목록 안에서만 */
  images?: string[] | null;
  /** 대표이미지 — 초안 사진(대표·상세) 안에서만 */
  hero?: string | null;
  /** 쿠팡 검색어(seo 조각) — 쿠팡 규칙(20자 · 20개 · 허용 특수문자)에 안 맞으면 거절. 빈 배열 = 지운다 */
  searchTags?: string[] | null;
  /** 내용 블록(구성품·사이즈·옵션 안내·사용법·관리·주의) — 블록마다 줄 목록. 빈 배열 = 그 블록을 지운다. 보낸 블록만 바꾼다 */
  detail?: Partial<Record<DetailBlock, string[]>> | null;
}

export type EditResult =
  | { ok: true; sections: DraftSection[]; changed: string[] }
  | { ok: false; reason: string };

/**
 * 이 편집을 누가 썼나. 기본은 human(검수 화면).
 * agent 는 외부 에이전트 PATCH — 조각 from 이 agent 로 남아 사람 수정과 구분되고, 다시 만들기가 덮지 않는다.
 */
export interface EditProvenance {
  from: "human" | "agent";
  /** detail 조각 data.source. 비우면 from 에 따라 "사람 수정" · "에이전트 수정" */
  source?: string;
}

export function resolveEditProvenance(provenance?: EditProvenance): { from: "human" | "agent"; source: string } {
  const from = provenance?.from === "agent" ? "agent" : "human";
  const source = provenance?.source?.trim() || (from === "agent" ? "에이전트 수정" : "사람 수정");
  return { from, source };
}

const lines = (body: string) => body.split("\n").map((l) => l.trim()).filter(Boolean);

function imageSection(sections: DraftSection[], heading: string): DraftSection | undefined {
  return sections.find((s) => s.kind === "image" && s.heading === heading);
}

/** 이 초안이 고를 수 있는 사진 전부 — 보관본이 있으면 그것, 없으면 지금 상세 사진 + 대표이미지 */
export function draftImagePool(draft: ProductDraft): { hero: string | null; detail: string[]; all: string[] } {
  const sections = draft.sections ?? [];
  const hero = lines(imageSection(sections, "대표이미지")?.body ?? "")[0] ?? null;
  const detail = lines(imageSection(sections, "상품 사진")?.body ?? "");
  const kept = lines(imageSection(sections, ALL_IMAGES_HEADING)?.body ?? "");
  const all = [...new Set([...(kept.length ? kept : detail), ...(hero ? [hero] : [])])];
  return { hero, detail, all };
}

/** 사양 조각의 값(쿠팡 사양 칸 이름으로) — 편집 칸의 시작값 */
export function draftSpecValues(draft: ProductDraft): Partial<Record<SpecTextKey, string>> {
  const data = (draft.sections ?? []).find((s) => s.kind === "spec")?.data ?? {};
  const out: Partial<Record<SpecTextKey, string>> = {};
  for (const [label, value] of Object.entries(data)) {
    const key = SPEC_MAP[label];
    // 자리표시자(",")는 편집 칸에 값으로 보이지 않게 — 빈 칸이어야 사람이 채울 곳을 안다(렌더도 같은 규칙으로 뺀다)
    const v = key ? cleanSpecValue(key, value) : null;
    if (key && v !== null) out[key] = v;
  }
  return out;
}

export function applyDraftEdit(draft: ProductDraft, edit: DraftEdit, provenance?: EditProvenance): EditResult {
  const who = resolveEditProvenance(provenance);
  let sections: DraftSection[] = (draft.sections ?? []).map((s) => ({ ...s, data: s.data ? { ...s.data } : undefined }));
  const changed: string[] = [];

  // ── 요약(hero 조각) ──
  if (edit.summary !== undefined && edit.summary !== null) {
    const text = edit.summary.replace(/\s+/g, " ").trim();
    if ([...text].length > SUMMARY_MAX) return { ok: false, reason: `요약은 ${SUMMARY_MAX}자 이하여야 합니다 — 지금 ${[...text].length}자` };
    const at = sections.findIndex((s) => s.kind === "hero");
    const before = at >= 0 ? sections[at]!.body : "";
    if (text !== before) {
      if (!text) sections = sections.filter((s) => s.kind !== "hero");
      else if (at >= 0) sections[at] = { ...sections[at]!, body: text, from: who.from };
      else sections.push({ kind: "hero", heading: draft.title, body: text, from: who.from });
      changed.push("요약");
    }
  }

  // ── 강조 문구(highlight 조각) ──
  if (edit.highlights !== undefined && edit.highlights !== null) {
    const list = edit.highlights.map((h) => String(h).replace(/\s+/g, " ").trim()).filter(Boolean);
    if (list.length > HIGHLIGHT_MAX) return { ok: false, reason: `강조 문구는 ${HIGHLIGHT_MAX}줄까지입니다 — 지금 ${list.length}줄` };
    const long = list.find((h) => [...h].length > HIGHLIGHT_LEN);
    if (long) return { ok: false, reason: `강조 문구 한 줄은 ${HIGHLIGHT_LEN}자 이하여야 합니다 — "${long.slice(0, 20)}…"` };
    const before = sections.find((s) => s.kind === "highlight")?.body ?? renderDraft(draft).highlights.join("\n");
    const body = list.join("\n");
    if (body !== before) {
      sections = sections.filter((s) => s.kind !== "highlight");
      // 빈 조각은 명시적으로 지운 상태다. 조각을 없애면 옵션·주의 문구가 되살아난다.
      sections.push({ kind: "highlight", heading: "강조 문구", body, from: who.from });
      changed.push("강조 문구");
    }
  }

  // ── 사양(spec 조각 data + body) ──
  if (edit.spec) {
    const at = sections.findIndex((s) => s.kind === "spec");
    const data: Record<string, string> = at >= 0 ? { ...(sections[at]!.data ?? {}) } : {};
    const touched: string[] = [];
    for (const [key, raw] of Object.entries(edit.spec) as [SpecTextKey, string | undefined][]) {
      const label = SPEC_LABEL[key];
      if (!label || raw === undefined) continue;
      const value = String(raw).replace(/\s+/g, " ").trim();
      if ([...value].length > SPEC_VALUE_MAX) return { ok: false, reason: `사양 ${label} 은(는) ${SPEC_VALUE_MAX}자 이하여야 합니다` };
      if ((data[label] ?? "") === value) continue;
      if (value) data[label] = value;
      else delete data[label];
      touched.push(label);
    }
    if (touched.length) {
      const body = Object.entries(data).map(([k, v]) => `${k} · ${v}`).join("\n");
      if (at >= 0) sections[at] = { ...sections[at]!, body, data, from: who.from };
      else sections.push({ kind: "spec", heading: "상품 정보", body, from: who.from, data });
      if (!body) sections = sections.filter((s) => s.kind !== "spec");
      changed.push(`사양(${touched.join("·")})`);
    }
  }

  // ── 검색어(seo 조각) — 쿠팡 items[].searchTags 로 나간다(본문에는 싣지 않는다) ──
  if (edit.searchTags !== undefined && edit.searchTags !== null) {
    const { tags, dropped } = searchTagsForCoupang(edit.searchTags);
    if (dropped.length) return { ok: false, reason: `쿠팡 검색어 규칙에 안 맞습니다 — ${dropped.join(", ")}` };
    const before = sections.find((s) => s.kind === "seo")?.body ?? "";
    const body = tags.join(", ");
    if (body !== before) {
      sections = sections.filter((s) => s.kind !== "seo");
      if (body) sections.push({ kind: "seo", heading: "검색어", body, from: who.from });
      changed.push(`검색어 ${tags.length}개`);
    }
  }

  // ── 내용 블록(detail 조각) — 사람(from human)·외부 에이전트(from agent)가 고친 블록은 다시 만들기가 덮지 않는다 ──
  if (edit.detail) {
    for (const [block, rawLines] of Object.entries(edit.detail)) {
      if (!isDetailBlock(block) || !Array.isArray(rawLines)) continue;
      const list = rawLines.map((l) => String(l).replace(/\s+/g, " ").trim()).filter(Boolean);
      const label = DETAIL_BLOCK_LABEL[block];
      if (list.length > DETAIL_LINES_MAX) return { ok: false, reason: `${label}은(는) ${DETAIL_LINES_MAX}줄까지입니다 — 지금 ${list.length}줄` };
      const long = list.find((l) => [...l].length > DETAIL_LINE_LEN);
      if (long) return { ok: false, reason: `${label} 한 줄은 ${DETAIL_LINE_LEN}자 이하여야 합니다 — "${long.slice(0, 20)}…"` };
      const at = sections.findIndex((s) => s.kind === "detail" && s.data?.block === block);
      const before = at >= 0 ? sections[at]!.body : "";
      const body = list.join("\n");
      if (body === before) continue;
      if (!body) sections = sections.filter((s) => !(s.kind === "detail" && s.data?.block === block));
      else if (at >= 0) sections[at] = { ...sections[at]!, body, from: who.from, data: { ...(sections[at]!.data ?? {}), block, source: who.source } };
      else sections.push({ kind: "detail", heading: label, body, from: who.from, data: { block, source: who.source } });
      changed.push(label);
    }
  }

  // ── 사진 고르기 ──
  const pool = draftImagePool(draft);
  if (edit.images !== undefined && edit.images !== null) {
    const chosen = [...new Set(edit.images.map((u) => String(u).trim()).filter(Boolean))];
    if (chosen.length === 0) return { ok: false, reason: "상세 사진을 한 장 이상 고르십시오 — 글만 있는 상세페이지는 팔리지 않습니다" };
    const outside = chosen.filter((u) => !pool.all.includes(u));
    if (outside.length) return { ok: false, reason: `초안에 없는 사진은 넣을 수 없습니다(사용권 미확인) — ${outside.length}장` };
    if (chosen.join("\n") !== pool.detail.join("\n")) {
      if (!imageSection(sections, ALL_IMAGES_HEADING)) {
        sections.push({ kind: "image", heading: ALL_IMAGES_HEADING, body: pool.all.join("\n"), from: "supply" });
      }
      const at = sections.findIndex((s) => s.kind === "image" && s.heading === "상품 사진");
      if (at >= 0) sections[at] = { ...sections[at]!, body: chosen.join("\n") };
      else sections.push({ kind: "image", heading: "상품 사진", body: chosen.join("\n"), from: "supply" });
      changed.push(`상세 사진 ${chosen.length}장`);
    }
  }
  if (edit.hero !== undefined && edit.hero !== null) {
    const hero = edit.hero.trim();
    if (!pool.all.includes(hero)) return { ok: false, reason: "대표이미지는 초안 사진 안에서만 고릅니다" };
    if (hero !== pool.hero) {
      // 대표만 바꿔도 원래 대표사진을 보관한다. 상세 사진에 없던 원본도 다시 고를 수 있어야 한다.
      const kept = imageSection(sections, ALL_IMAGES_HEADING);
      if (kept) kept.body = [...new Set([...lines(kept.body), ...pool.all])].join("\n");
      else sections.push({ kind: "image", heading: ALL_IMAGES_HEADING, body: pool.all.join("\n"), from: "supply" });
      const at = sections.findIndex((s) => s.kind === "image" && s.heading === "대표이미지");
      if (at >= 0) sections[at] = { ...sections[at]!, body: hero };
      else sections.push({ kind: "image", heading: "대표이미지", body: hero, from: "supply" });
      changed.push("대표이미지");
    }
  }

  return { ok: true, sections, changed };
}

/** 편집 칸의 뜻 — 쿠팡 사양 칸 → 화면 말(SPEC_LABEL 그대로) */
export const SPEC_FIELDS: readonly { key: SpecTextKey; label: string }[] = (Object.entries(SPEC_LABEL) as [SpecTextKey, string][]).map(
  ([key, label]) => ({ key, label }),
);

export type { ProductSpec };
