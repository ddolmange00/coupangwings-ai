import type { DatabaseSync } from "node:sqlite";
import type { DraftSection, ProductDraft } from "./productDraft.ts";
import { FORBIDDEN } from "./draftReview.ts";
import { judgeClaims } from "./imageClaims.ts";
import {
  DETAIL_BLOCKS,
  DETAIL_LINE_LEN,
  DETAIL_LINES_MAX,
  POINTS_MAX,
  POINTS_MIN,
  isDetailBlock,
  type DetailBlock,
} from "../ui/src/lib/api/contract/detailContent.ts";

/**
 * 상세페이지 **내용 블록** 만들기 — 핵심 셀링포인트 · 구성품 · 사이즈·규격 · 옵션 안내 · 사용 방법 · 관리·보관 · 주의사항.
 *
 * 🔴 사실은 원문에서, 문장만 LLM 이 다듬는다(lib/draftCopy.ts 와 같은 원칙). 원문 = 공급사 상세 사진의 글자(이미지 문구 검사가
 *    비전 모델로 줄 단위로 옮겨 적은 것 — draft_image_scan.lines_json) + 초안 사양 조각 + 도매 원문 상품명.
 * 🔴 **지어낸 줄은 버린다** — LLM 은 줄마다 근거(quote)를 원문에서 그대로 베껴 와야 하고, 여기서 그 근거가 원문에 실제로 있는지
 *    (띄어쓰기·문장부호를 뺀 글자 비교) · 줄에 쓴 숫자가 원문에 있는지 본다. 하나라도 어긋나면 그 줄을 뺀다(rejected 에 사유).
 * 🔴 표시광고 규칙(카피 금지어 FORBIDDEN · 사진 문구 규칙 judgeClaims)에 걸리는 줄도 뺀다 — 원문에 있어도 우리 광고다.
 * 🔴 근거가 없는 블록은 비워 두고 missing("채울 것")으로 사람에게 넘긴다 — 빈칸을 채우려고 일반론을 쓰지 않는다.
 * 사람이 고친 블록(from "human")과 외부 에이전트가 고친 블록(from "agent")은 다시 만들 때 덮지 않는다.
 * 비용: LLM 1회(로컬 Ollama 우선 — lib/llm.ts llmChat). 사진 글자 읽기(비전, 사진 조각마다 1회)는 이미지 문구 검사가 이미 한 것을 다시 쓴다.
 */

export interface ContentSource {
  /** 사진 글자(줄 단위) — 사진마다 */
  ocr: { url: string; lines: string[] }[];
  /** 초안 사양 조각의 줄("재질 · PP") */
  specLines: string[];
  /** 도매 원문 상품명 */
  sourceTitle: string;
}

export type ContentAsk = (system: string, user: string, schema: Record<string, unknown>) => Promise<string>;

interface RawItem {
  text?: unknown;
  quote?: unknown;
  label?: unknown;
  value?: unknown;
}

const BLOCK_KEYS = ["points", ...DETAIL_BLOCKS.map((b) => b.block)] as const;
type BlockKey = (typeof BLOCK_KEYS)[number];

const ITEM = {
  type: "object",
  properties: { text: { type: "string" }, quote: { type: "string" } },
  required: ["text", "quote"],
} as const;
const SIZE_ITEM = {
  type: "object",
  properties: { label: { type: "string" }, value: { type: "string" }, quote: { type: "string" } },
  required: ["label", "value", "quote"],
} as const;

export const CONTENT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: Object.fromEntries(BLOCK_KEYS.map((k) => [k, { type: "array", items: k === "size" ? SIZE_ITEM : ITEM }])),
  required: [...BLOCK_KEYS],
};

const SYSTEM =
  "쿠팡 상품 상세페이지 편집자입니다. 주어진 원문(공급사 상세 사진의 글자·사양)에 **적힌 사실만** 구매자가 읽기 쉬운 한국어 문장으로 옮깁니다. " +
  "원문에 없는 기능·효능·인증·수치·순위·배송 약속은 절대 쓰지 않습니다. 각 줄에는 그 근거가 된 원문 구절을 quote 에 **글자 그대로** 베껴 넣습니다. " +
  "근거가 없는 항목은 빈 배열로 둡니다. JSON 만 출력합니다.";

/** 원문 덩어리 — 중복 줄을 빼고 길이를 자른다(로컬 모델 문맥 · 비용) */
export function contentCorpus(src: ContentSource, maxChars = 6_000): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let used = 0;
  const push = (line: string) => {
    const t = line.replace(/\s+/g, " ").trim();
    const key = normalize(t);
    if (key.length < 2 || seen.has(key)) return;
    if (used + t.length > maxChars) return;
    seen.add(key);
    out.push(t);
    used += t.length + 1;
  };
  push(src.sourceTitle);
  for (const l of src.specLines) push(l);
  for (const page of src.ocr) for (const l of page.lines) push(l);
  return out;
}

/** 비교용 — 띄어쓰기·문장부호를 빼고 소문자로 */
export function normalize(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** 줄에 쓴 숫자(정수·소수) — 원문에 없는 숫자를 쓰면 지어낸 것이다 */
const numbersOf = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", "."));

export interface ContentCheck {
  ok: boolean;
  why?: string;
}

/**
 * 한 줄 검사 — 근거가 원문에 있나 · 숫자가 원문에 있나 · 광고 규칙에 걸리나 · 길이.
 * @param corpusNorm normalize(원문 전체)
 * @param corpusNumbers 원문의 숫자 집합
 */
export function checkLine(text: string, quote: string, corpusNorm: string, corpusNumbers: ReadonlySet<string>, maxLen = DETAIL_LINE_LEN): ContentCheck {
  const t = text.replace(/\s+/g, " ").trim();
  const q = normalize(quote);
  if (!t) return { ok: false, why: "빈 줄" };
  if ([...t].length > maxLen) return { ok: false, why: `${maxLen}자 초과` };
  if (q.length < 4) return { ok: false, why: "근거 구절이 없거나 너무 짧음" };
  // 근거가 원문 여러 줄을 " / " 로 이은 것이면(실측 gemma4: "튼튼하고 견고한 손잡이 / 내구성이 강한 지퍼") 조각마다 원문에 있어야 한다
  const parts = quote.split(/\s*(?:\/|\||…|\.{3})\s*/).map(normalize).filter(Boolean);
  const found = parts.length > 1 ? parts.every((p) => p.length >= 2 && corpusNorm.includes(p)) : corpusNorm.includes(q);
  if (!found) return { ok: false, why: `근거 "${quote.slice(0, 30)}"가 원문에 없음` };
  const invented = numbersOf(t).filter((n) => !corpusNumbers.has(n));
  if (invented.length) return { ok: false, why: `원문에 없는 숫자 ${invented.join(", ")}` };
  for (const rule of FORBIDDEN) if (rule.pattern.test(t)) return { ok: false, why: `광고 규칙 — ${rule.why}` };
  const claim = judgeClaims([{ url: "", lines: [t] }])[0];
  if (claim) return { ok: false, why: `광고 규칙 — ${claim.label}` };
  return { ok: true };
}

export interface ContentResult {
  sections: DraftSection[];
  /** 근거가 없어 비운 블록 — 사람이 채울 것 */
  missing: string[];
  /** 버린 줄과 이유 — 조용히 버리지 않는다 */
  rejected: string[];
  /** 이번에 새로 채운 블록 이름(화면 말) */
  filled: string[];
}

const LABEL: Record<BlockKey, string> = {
  points: "핵심 셀링포인트",
  ...(Object.fromEntries(DETAIL_BLOCKS.map((b) => [b.block, b.label])) as Record<DetailBlock, string>),
};

const SOURCE_TAG = "사진 글자·공급사 원문";

/** 사람·외부 에이전트가 확정한 조각 — 다시 만들기가 덮지 않는다 */
const authored = (from: DraftSection["from"] | undefined) => from === "human" || from === "agent";

/**
 * 원문 → 내용 조각. 사람이 고친 조각(from human)·에이전트가 고친 조각(from agent)이 있는 블록은 건드리지 않는다.
 * LLM 이 실패하면 던지지 않고 missing 에 사유를 남긴다(초안은 그대로).
 */
export async function buildDetailContent(draft: Pick<ProductDraft, "title" | "sections">, src: ContentSource, ask: ContentAsk): Promise<ContentResult> {
  const sections = draft.sections ?? [];
  const humanBlocks = new Set<BlockKey>();
  if (sections.some((s) => s.kind === "highlight" && authored(s.from))) humanBlocks.add("points");
  for (const s of sections) if (s.kind === "detail" && authored(s.from) && isDetailBlock(s.data?.block)) humanBlocks.add(s.data!.block as DetailBlock);

  const corpus = contentCorpus(src);
  const ocrLines = src.ocr.reduce((n, p) => n + p.lines.length, 0);
  if (ocrLines === 0) {
    return {
      sections: [],
      missing: ["사진 글자를 아직 읽지 않았습니다 — [사진 글자 읽기]로 상세 사진의 글자를 먼저 옮겨 적으십시오"],
      rejected: [],
      filled: [],
    };
  }
  const wanted = BLOCK_KEYS.filter((k) => !humanBlocks.has(k));
  if (wanted.length === 0) return { sections: [], missing: [], rejected: [], filled: [] };

  const user = [
    `상품명: ${draft.title}`,
    "원문(공급사 상세 사진의 글자 · 사양, 한 줄씩):",
    ...corpus.map((l) => `- ${l}`),
    "",
    "아래 항목을 원문에서만 채우십시오. 각 줄의 quote 는 원문 구절을 글자 그대로 베낍니다.",
    `points: 구매자에게 중요한 장점 ${POINTS_MIN}~${POINTS_MAX}줄(한 줄 40자 안팎, 과장·최상급 금지)`,
    "composition: 구성품(무엇이 몇 개)",
    "size: 사이즈·규격 — label(가로·세로·높이·용량 등)과 value(단위 포함)",
    "options: 색상·사이즈 옵션 안내",
    "usage: 사용·조립·설치 방법",
    "care: 세탁·세척·보관 방법",
    "caution: 사용상 주의사항",
    "원문에 근거가 없으면 그 항목은 빈 배열입니다.",
  ].join("\n");

  let raw: string;
  try {
    raw = await ask(SYSTEM, user, CONTENT_SCHEMA);
  } catch (error) {
    return { sections: [], missing: [`내용 생성 실패 — ${error instanceof Error ? error.message : String(error)} (초안은 그대로입니다)`], rejected: [], filled: [] };
  }
  let parsed: Record<string, unknown>;
  try {
    const m = raw.match(/\{[\s\S]*\}/);
    parsed = m ? (JSON.parse(m[0]) as Record<string, unknown>) : {};
  } catch {
    return { sections: [], missing: [`내용 생성 응답을 읽지 못했습니다 — ${raw.slice(0, 80)}`], rejected: [], filled: [] };
  }

  const corpusText = corpus.join("\n");
  const corpusNorm = normalize(corpusText);
  const corpusNumbers = new Set(numbersOf(corpusText));
  const out: DraftSection[] = [];
  const missing: string[] = [];
  const rejected: string[] = [];
  const filled: string[] = [];

  for (const key of wanted) {
    const items = Array.isArray(parsed[key]) ? (parsed[key] as RawItem[]) : [];
    const kept: { line: string; quote: string }[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      const quote = typeof it.quote === "string" ? it.quote : "";
      const line =
        key === "size"
          ? typeof it.label === "string" && typeof it.value === "string" && it.label.trim() && it.value.trim()
            ? `${it.label.trim()} · ${it.value.trim()}`
            : ""
          : typeof it.text === "string"
            ? it.text
            : "";
      const check = checkLine(line, quote, corpusNorm, corpusNumbers, key === "points" ? 80 : DETAIL_LINE_LEN);
      if (!check.ok) {
        if (line.trim()) rejected.push(`${LABEL[key]} "${line.trim().slice(0, 40)}" — ${check.why}`);
        continue;
      }
      const k = normalize(line);
      if (seen.has(k)) continue;
      seen.add(k);
      kept.push({ line: line.replace(/\s+/g, " ").trim(), quote: quote.trim() });
    }
    const limit = key === "points" ? POINTS_MAX : DETAIL_LINES_MAX;
    const lines = kept.slice(0, limit);
    if (lines.length === 0) {
      missing.push(`${LABEL[key]} — 원문에서 근거를 찾지 못했습니다(직접 채우거나 비워 두십시오)`);
      continue;
    }
    if (key === "points" && lines.length < POINTS_MIN) missing.push(`핵심 셀링포인트 — 근거 있는 것이 ${lines.length}줄뿐입니다(${POINTS_MIN}줄 이상 권장)`);
    const data: Record<string, string> = { source: SOURCE_TAG, quotes: lines.map((l) => l.quote).join("\n") };
    if (key === "points") {
      out.push({ kind: "highlight", heading: "핵심 셀링포인트", body: lines.map((l) => l.line).join("\n"), from: "generated", data });
    } else {
      out.push({ kind: "detail", heading: LABEL[key], body: lines.map((l) => l.line).join("\n"), from: "generated", data: { ...data, block: key } });
    }
    filled.push(LABEL[key]);
  }
  return { sections: out, missing, rejected, filled };
}

/**
 * 만든 내용 조각을 초안 조각에 끼운다 — 같은 블록의 생성 조각은 바꾸고, 사람·에이전트가 고친 블록은 그대로 둔다.
 * 셀링포인트(highlight)는 사람·에이전트가 쓴 것이 있으면 그대로.
 */
export function mergeContentSections(current: DraftSection[], fresh: DraftSection[]): DraftSection[] {
  const freshHighlight = fresh.find((s) => s.kind === "highlight");
  const freshBlocks = new Set(fresh.filter((s) => s.kind === "detail").map((s) => s.data?.block));
  const kept = current.filter((s) => {
    if (s.kind === "highlight") return !freshHighlight || authored(s.from);
    if (s.kind === "detail") return !freshBlocks.has(s.data?.block) || authored(s.from);
    return true;
  });
  const humanHighlight = kept.some((s) => s.kind === "highlight" && authored(s.from));
  const humanBlocks = new Set(kept.filter((s) => s.kind === "detail" && authored(s.from)).map((s) => s.data?.block));
  return [...kept, ...fresh.filter((s) => !(s.kind === "highlight" && humanHighlight) && !(s.kind === "detail" && humanBlocks.has(s.data?.block)))];
}

/** 이미지 문구 검사가 옮겨 적은 사진 글자(draft_image_scan.lines_json) — 표·행이 없으면 빈 배열 */
export function readScanLines(db: DatabaseSync, draftId: string): { url: string; lines: string[] }[] {
  try {
    const row = db.prepare("SELECT lines_json FROM draft_image_scan WHERE draft_id = ?").get(draftId) as { lines_json?: string } | undefined;
    const parsed = row?.lines_json ? (JSON.parse(row.lines_json) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p): p is { url: string; lines: unknown[] } => Boolean(p) && typeof (p as { url?: unknown }).url === "string" && Array.isArray((p as { lines?: unknown }).lines))
      .map((p) => ({ url: p.url, lines: p.lines.filter((l): l is string => typeof l === "string") }));
  } catch {
    return [];
  }
}

/** 초안의 내용 블록 상태 — 화면의 "채울 것" 목록. 근거 태그(source)가 남아 있으면 함께 */
export function contentStatus(draft: Pick<ProductDraft, "sections">): { block: BlockKey; label: string; filled: boolean; from: DraftSection["from"] | null }[] {
  const sections = draft.sections ?? [];
  return BLOCK_KEYS.map((key) => {
    const s = key === "points" ? sections.find((x) => x.kind === "highlight") : sections.find((x) => x.kind === "detail" && x.data?.block === key);
    const filled = Boolean(s && s.body.trim());
    return { block: key, label: LABEL[key], filled, from: s ? s.from : null };
  });
}
