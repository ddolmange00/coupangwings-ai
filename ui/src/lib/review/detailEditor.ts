import type { DraftEditState, DraftPreview } from "../api/contract/drafts.ts";
import { DETAIL_BLOCKS, POINTS_MIN, type DetailBlock } from "../api/contract/detailContent.ts";
import { searchTagsForCoupang } from "../api/contract/registration.ts";

/**
 * 검수 화면 '상세설명'·'검색어' 칸의 편집 상태 — 순수 함수(시험 대상).
 * 내용 블록은 줄마다 한 항목(textarea 한 줄 = 상세페이지 한 줄). 사이즈는 "항목 · 값" 으로 적으면 표가 된다.
 */

export type ContentForm = Record<DetailBlock, string>;

const lines = (text: string) => text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

export function contentFormFrom(content: DraftEditState["content"]): ContentForm {
  const out = Object.fromEntries(DETAIL_BLOCKS.map((b) => [b.block, ""])) as ContentForm;
  for (const c of content) if (c.block !== "points") out[c.block] = c.lines.join("\n");
  return out;
}

/** 바뀐 블록만 — 안 바뀌면 null */
export function contentDiff(base: ContentForm, form: ContentForm): Partial<Record<DetailBlock, string[]>> | null {
  const out: Partial<Record<DetailBlock, string[]>> = {};
  for (const { block } of DETAIL_BLOCKS) {
    const a = lines(base[block]);
    const b = lines(form[block]);
    if (a.join("\n") !== b.join("\n")) out[block] = b;
  }
  return Object.keys(out).length ? out : null;
}

/** 검색어 입력(쉼표·줄바꿈으로 나눔) → 목록 */
export const tagList = (text: string) => text.split(/[,\n]/).map((t) => t.trim()).filter(Boolean);

/** 바뀌었으면 새 목록, 아니면 null */
export function tagsDiff(base: readonly string[], text: string): string[] | null {
  const next = tagList(text);
  return next.join("\u0000") === base.join("\u0000") ? null : next;
}

/** 쿠팡 검색어 규칙에 안 맞는 것 — 저장 전에 보인다(서버도 같은 규칙으로 거절한다) */
export const tagProblems = (text: string): string[] => searchTagsForCoupang(tagList(text)).dropped;

export interface MissingLine {
  label: string;
  why: string;
  anchor: string;
}

/**
 * 상세페이지에 빠진 것 — 화면 맨 위 목록. 등록을 막지는 않는다(사양표·대표이미지처럼 막는 것은 preview.missing 이 따로 말한다).
 * 셀링포인트는 3줄 이상을 권한다.
 */
export function contentMissing(content: DraftEditState["content"]): MissingLine[] {
  const out: MissingLine[] = [];
  for (const c of content) {
    if (c.block === "points") {
      if (c.lines.length < POINTS_MIN) out.push({ label: c.label, why: c.lines.length ? `${c.lines.length}줄 — ${POINTS_MIN}줄 이상 권장` : "비었음", anchor: "w-detail" });
    } else if (!c.lines.length) out.push({ label: c.label, why: "비었음 — 원문에 근거가 있으면 채우고, 없으면 비워 둡니다", anchor: "w-detail" });
  }
  return out;
}

/** 등록을 막는 상세페이지 부족(대표이미지·상품 사진·사양표 — 등록이 409 로 거절한다) — 맨 위 '채울 것'(빨강)에 함께 */
export function previewBlocking(preview: DraftPreview | null): MissingLine[] {
  return (preview?.missing ?? []).map((m) => ({ label: "상세페이지", why: m, anchor: m.startsWith("대표이미지") || m.startsWith("상품 사진") ? "w-photos" : "w-basic" }));
}

/** 출처 말 — 생성 · 사람 · 외부 에이전트 · 원문 */
export const FROM_WORD: Record<string, string> = {
  generated: "AI가 원문 근거로 옮김",
  human: "사람이 고침",
  agent: "외부 에이전트가 고침",
  supply: "공급사 원문",
  market: "시장 원문",
};
