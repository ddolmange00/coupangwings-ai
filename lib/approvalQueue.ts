import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { dataPath } from "./paths.ts";
import { listDrafts, readDraft, recordReview, type DraftStatus, type ProductDraft } from "./productDraft.ts";

/**
 * 승인 대기함 — **폴더는 입출력 표면이고 SSOT 는 DB(product_draft.status)다.**
 *
 * 대표님 승인 설계(2026-09-03, HANDOFF-sourcing-automation §2):
 *   승인대기/YYYY-MM-DD/<draftId>.md
 *     ├ 맨 윗줄: 승인: 대기        ← 대표님이 여기만 고친다 (승인함 / 반려: 사유)
 *     ├ 이 상품을 이 값에 파는 이유 (근거 원문 링크 포함)
 *     └ AI 사전검증이 재계산한 값 vs 초안이 주장한 값
 *
 * 🔴 폴더가 별도 진실을 갖게 두지 않는다. 읽기는 listDrafts(), 쓰기는 recordReview() 만 쓴다 —
 *    화면(/sourcing/drafts)을 나중에 얹어도 같은 status 를 본다. 폴더와 화면이 서로 다른 답을 하면
 *    그게 이원화다.
 *
 * 🔴 사람이 손댄 파일은 덮지 않는다. 같은 초안을 다시 내보낼 때 파일이 이미 있으면 건너뛴다 —
 *    승인: 승인함 이라고 고쳐 둔 줄을 자동화가 "대기"로 되돌리면 승인이 사라진다.
 */

export const APPROVAL_DIR_NAME = "승인대기";

export function approvalDir(): string {
  return dataPath(APPROVAL_DIR_NAME);
}

/** Windows 파일명에 못 쓰는 글자(: @ 등)를 바꾼다. 초안 id 는 파일 안에 따로 적으므로 역변환은 필요 없다. */
export function safeFileName(id: string): string {
  return id.replace(/[^A-Za-z0-9가-힣._-]+/g, "_");
}

export type Decision = "pending" | "approve" | "reject";

export interface ParsedDecision {
  /** 파일 안의 `초안ID:` 줄. 없으면 null — 그 파일은 무시한다(파일명으로 추정하지 않는다). */
  id: string | null;
  decision: Decision;
  /** 반려 사유 또는 승인 옆에 적은 메모 */
  note: string;
}

const APPROVE_WORDS = /^(승인함|승인|approved?|ok|yes|y)$/i;
const REJECT_WORDS = /^(반려|거절|reject(ed)?|no|n)$/i;

/**
 * md 의 판정을 읽는다 — **첫 `승인:` 줄만 본다.** 본문 어디에 "승인"이라는 말이 있어도 판정이 아니다.
 *
 * 허용 표기: `승인: 대기` · `승인: 승인함` · `승인: 반려: 사진이 다름` · `승인: 반려 — 마진 부족`
 */
export function parseDecision(markdown: string): ParsedDecision {
  const lines = markdown.split(/\r?\n/);
  const decisionLine = lines.find((line) => /^\s*승인\s*[:：]/.test(line));
  const idLine = lines.find((line) => /^\s*초안ID\s*[:：]/.test(line));
  const id = idLine ? idLine.replace(/^\s*초안ID\s*[:：]\s*/, "").trim() || null : null;
  if (!decisionLine) return { id, decision: "pending", note: "" };
  const value = decisionLine.replace(/^\s*승인\s*[:：]\s*/, "").trim();
  if (!value || /^(대기|pending|보류)$/i.test(value)) return { id, decision: "pending", note: "" };
  const head = value.split(/[\s:：—-]+/)[0] ?? "";
  const rest = value.slice(head.length).replace(/^[\s:：—-]+/, "").trim();
  if (APPROVE_WORDS.test(head)) return { id, decision: "approve", note: rest };
  if (REJECT_WORDS.test(head)) return { id, decision: "reject", note: rest };
  // 모르는 표기는 판정으로 치지 않는다 — 오타로 승인·반려가 실행되면 안 된다.
  return { id, decision: "pending", note: value };
}

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const pct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);

const BASIS_LABEL: Record<string, string> = {
  confirmed: "같은 상품이 시장에서 확인됨 — 그 가격에 맞춤",
  band: "비슷한 상품들이 팔리는 값(밴드) 중앙값 ±5%",
  pool: "이 상품으로는 못 찾아 키워드 전체 표본에 건 값(약한 근거)",
  floor: "시세를 못 봐 최소 마진 하한만으로 정한 값(가장 약한 근거)",
};

/** 초안 하나를 사람이 읽고 첫 줄만 고치면 되는 md 로 만든다. 순수 함수 — 파일은 exportDrafts 가 쓴다. */
export function draftMarkdown(draft: ProductDraft): string {
  const e = draft.evidence;
  const sections = draft.sections ?? [];
  const lines: string[] = [];
  lines.push("승인: 대기");
  lines.push(`초안ID: ${draft.id}`);
  lines.push("<!-- 첫 줄만 고치십시오 — 승인: 승인함  /  승인: 반려: 사유 -->");
  lines.push("");
  lines.push(`# ${draft.title}`);
  lines.push("");
  lines.push(`- 키워드: ${draft.keyword} · 상태: ${draft.status} · 만든 때: ${draft.createdAt.slice(0, 16).replace("T", " ")}`);
  lines.push(`- 매입처: ${draft.supplySource} ${draft.supplyUrl} · 매입 ${won(draft.supplyCost)}(배송비 포함)`);
  lines.push(
    `- 판매가: **${won(draft.price.mid)}** (폭 ${won(draft.price.low)}~${won(draft.price.high)} · 손익 하한 ${won(draft.price.floor)}) · 마진율 ${pct(draft.marginRate)}`,
  );
  lines.push(`- 가격 근거: ${draft.priceBasis} — ${BASIS_LABEL[draft.priceBasis] ?? draft.priceBasis}`);
  lines.push("");
  lines.push("## 이 상품을 이 값에 파는 이유");
  if (e.matched) {
    lines.push(
      `- 같은 상품: "${e.matched.title}" ${won(e.matched.price)} (${e.matched.basis === "image" ? "사진까지 일치" : "제목·브랜드 일치"} · ` +
        `${e.matched.priceEvidence === "sold" ? `실제로 팔린 값 — 리뷰 ${e.matched.reviewCount ?? 0}건` : e.matched.priceEvidence === "listed" ? "리뷰 0건 — 올라와 있을 뿐 팔린 흔적 없음" : "판매 흔적 미확인"})` +
        (e.matched.url ? ` ${e.matched.url}` : ""),
    );
  }
  if (e.band) {
    lines.push(
      `- 시세 밴드: ${e.band.sampleN}건 · ${won(e.band.low)}~${won(e.band.high)} (중앙 ${won(e.band.median)}) · 팔린 흔적 ${e.band.soldSamples}건`,
    );
    for (const s of e.band.samples.slice(0, 5)) lines.push(`  - ${won(s.price)} · ${s.title}`);
  }
  if (!e.matched && !e.band) lines.push("- 시장에서 같은 상품도 비슷한 상품도 못 찾았습니다 — 근거가 약합니다");
  if (e.competition) {
    lines.push(
      `- 경쟁: 판매처 ${e.competition.sellerCount}곳${e.competition.coupangLowest != null ? ` · 쿠팡 최저 ${won(e.competition.coupangLowest)}` : " · 쿠팡 판매처 없음"}`,
    );
  }
  if (e.marketQuality?.rating != null || e.marketQuality?.reviewCount != null) {
    lines.push(`- 시장 품질: 별점 ${e.marketQuality.rating ?? "—"} · 리뷰 ${e.marketQuality.reviewCount ?? "—"}건`);
  }
  if (e.quality?.rating != null || e.quality?.reviewCount != null) {
    lines.push(`- 매입처 품질: 별점 ${e.quality.rating ?? "—"} · 리뷰 ${e.quality.reviewCount ?? "—"}건`);
  }
  if (e.alternatives.length) {
    lines.push("- 더 싼 매입 후보(같은 물건인지 미확인 — 원문 확인 필요):");
    for (const a of e.alternatives) lines.push(`  - ${a.source} 실질 ${won(a.landedCost)} ${a.url}`);
  }
  lines.push(`- 근거 수집 시각: ${e.collectedAt.slice(0, 16).replace("T", " ")}`);
  lines.push("");
  lines.push("## AI 재검증 (다시 조회해 대조한 것)");
  lines.push(draft.reviewNotes?.trim() ? draft.reviewNotes.trim() : "아직 재검증 전입니다.");
  lines.push("");
  lines.push("## 상세페이지 조각");
  const text = sections.filter((s) => s.kind !== "image");
  if (text.length === 0) lines.push("(조각 없음)");
  for (const s of text) {
    lines.push(`### ${s.kind} · ${s.heading} (${s.from === "generated" ? "AI 문장" : s.from === "human" ? "사람 수정" : "원문 사실"})`);
    lines.push(s.body);
  }
  const images = sections.filter((s) => s.kind === "image");
  if (images.length) {
    lines.push("");
    lines.push("## 사진");
    for (const s of images) {
      lines.push(`- ${s.heading}:`);
      for (const url of s.body.split("\n").map((u) => u.trim()).filter(Boolean)) lines.push(`  - ${url}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * 화면(/api/drafts/review)에서 내린 판정을 **폴더의 md 첫 줄에도** 적는다.
 * 🔴 SSOT 는 DB 지만, DB 만 바뀌고 md 가 "승인: 대기" 로 남으면 폴더를 보는 사람은 아직 판정 전이라고 읽는다
 *    (실측 2026-09-05: 화면에서 반려한 초안의 md 가 대기로 남았다). 파일이 없으면 아무것도 하지 않는다(만들지 않는다).
 * 쓰는 표기는 parseDecision 이 읽는 그 표기다 — 다음 동기화에서 같은 판정으로 읽혀 멱등이다.
 */
export function reflectDecisionInFile(
  draftId: string,
  decision: "approve" | "reject" | "reopen",
  note = "",
  dir: string = approvalDir(),
): { file: string | null; written: boolean } {
  const name = `${safeFileName(draftId)}.md`;
  let file: string | null = null;
  try {
    for (const day of fs.readdirSync(dir)) {
      const candidate = path.join(dir, day, name);
      if (fs.existsSync(candidate)) {
        file = candidate;
        break;
      }
    }
  } catch {
    return { file: null, written: false };
  }
  if (!file) return { file: null, written: false };
  const clean = note.replace(/[\r\n]+/g, " ").trim();
  const first =
    decision === "approve" ? `승인: 승인함${clean ? ` — ${clean}` : ""}` : decision === "reject" ? `승인: 반려: ${clean || "화면에서 반려"}` : "승인: 대기";
  const lines = fs.readFileSync(file, "utf-8").split(/\r?\n/);
  const at = lines.findIndex((line) => /^\s*승인\s*[:：]/.test(line));
  if (at < 0) return { file, written: false };
  lines[at] = first;
  fs.writeFileSync(file, lines.join("\n"), "utf-8");
  return { file, written: true };
}

/**
 * 초안이 다시 만들어졌을 때 md 를 **같은 자리에** 새로 쓴다 — 첫 줄이 아직 "승인: 대기"일 때만.
 * 🔴 사람이 판정을 적은 파일은 덮지 않는다(그 줄이 곧 사람의 결정이다). 파일이 없으면 만들지 않는다 — 내는 것은 exportDrafts 의 일이다.
 */
export function refreshDraftFile(draft: ProductDraft, dir: string = approvalDir()): { file: string | null; written: boolean; reason: string | null } {
  const name = `${safeFileName(draft.id)}.md`;
  let file: string | null = null;
  try {
    for (const day of fs.readdirSync(dir)) {
      const candidate = path.join(dir, day, name);
      if (fs.existsSync(candidate)) {
        file = candidate;
        break;
      }
    }
  } catch {
    return { file: null, written: false, reason: "승인 대기함 폴더를 읽을 수 없습니다" };
  }
  if (!file) return { file: null, written: false, reason: "파일 없음" };
  const current = parseDecision(fs.readFileSync(file, "utf-8"));
  if (current.decision !== "pending") return { file, written: false, reason: "사람 판정이 적힌 파일은 덮지 않습니다" };
  fs.writeFileSync(file, draftMarkdown(draft), "utf-8");
  return { file, written: true, reason: null };
}

export interface ExportResult {
  dir: string;
  written: string[];
  /** 이미 있어서(사람이 손댔을 수 있어서) 건너뛴 파일 */
  skipped: string[];
}

/** 초안들을 `승인대기/<date>/` 에 md 로 낸다. 있으면 건너뛴다. */
export function exportDrafts(
  drafts: ProductDraft[],
  options: { dir?: string; date: string },
): ExportResult {
  const dayDir = path.join(options.dir ?? approvalDir(), options.date);
  const written: string[] = [];
  const skipped: string[] = [];
  if (drafts.length === 0) return { dir: dayDir, written, skipped };
  fs.mkdirSync(dayDir, { recursive: true });
  /**
   * 🔴 **어느 날짜 폴더에든** 이미 있으면 다시 내지 않는다. 오늘 폴더만 보면 어제 낸 초안이 오늘 또 나와 같은 초안의 파일이
   *    둘이 되고, 사람이 한쪽에만 판정을 적으면 다른 쪽이 "대기"로 남아 동기화가 어긋난다(§3-J 잠재 결합).
   */
  const root = options.dir ?? approvalDir();
  const existing = new Map<string, string>();
  try {
    for (const day of fs.readdirSync(root)) {
      const sub = path.join(root, day);
      if (!fs.statSync(sub).isDirectory()) continue;
      for (const name of fs.readdirSync(sub)) if (name.endsWith(".md")) existing.set(name, path.join(sub, name));
    }
  } catch {
    /* 폴더가 비었거나 없으면 아무것도 없는 것이다 */
  }
  for (const draft of drafts) {
    const name = `${safeFileName(draft.id)}.md`;
    const already = existing.get(name);
    if (already) {
      skipped.push(already);
      continue;
    }
    const file = path.join(dayDir, name);
    fs.writeFileSync(file, draftMarkdown(draft), "utf-8");
    written.push(file);
    existing.set(name, file);
  }
  return { dir: dayDir, written, skipped };
}

export interface SyncResult {
  scanned: number;
  approved: string[];
  rejected: string[];
  /** 판정 줄이 대기거나, 이미 같은 상태라 아무것도 안 한 파일 수 */
  unchanged: number;
  errors: string[];
}

/** 어떤 상태에서 사람 판정을 받을 수 있나 — listed 는 이미 나갔고 dropped 는 접힌 것이다. */
const DECIDABLE: DraftStatus[] = ["draft", "ai_reviewed", "approved"];

/**
 * 폴더의 사람 판정을 DB 로 옮긴다. 승인·반려 둘 다 **사유를 남긴다**(어느 파일이 언제).
 * 여러 번 돌려도 같다 — 이미 approved/dropped 면 건드리지 않는다.
 */
export function syncApprovalFolder(
  db: DatabaseSync,
  dir: string = approvalDir(),
  now: () => Date = () => new Date(),
): SyncResult {
  const result: SyncResult = { scanned: 0, approved: [], rejected: [], unchanged: 0, errors: [] };
  if (!fs.existsSync(dir)) return result;
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const inner of fs.readdirSync(full)) if (inner.endsWith(".md")) files.push(path.join(full, inner));
    } else if (entry.name.endsWith(".md")) {
      files.push(full);
    }
  }
  for (const file of files) {
    result.scanned += 1;
    let parsed: ParsedDecision;
    try {
      parsed = parseDecision(fs.readFileSync(file, "utf-8"));
    } catch (error) {
      result.errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!parsed.id || parsed.decision === "pending") {
      result.unchanged += 1;
      continue;
    }
    const draft = readDraft(db, parsed.id);
    if (!draft) {
      result.errors.push(`${file}: 초안 ${parsed.id} 가 DB 에 없습니다`);
      continue;
    }
    const stamp = `${now().toISOString().slice(0, 16).replace("T", " ")} · ${path.basename(file)}`;
    if (parsed.decision === "approve") {
      if (draft.status === "approved" || draft.status === "listed" || !DECIDABLE.includes(draft.status)) {
        result.unchanged += 1;
        continue;
      }
      recordReview(db, draft.id, "approved", `${draft.reviewNotes ? `${draft.reviewNotes}\n` : ""}✅ 폴더 승인 (${stamp})${parsed.note ? ` — ${parsed.note}` : ""}`, now());
      result.approved.push(draft.id);
      continue;
    }
    if (draft.status === "dropped" || draft.status === "listed") {
      result.unchanged += 1;
      continue;
    }
    recordReview(db, draft.id, "dropped", `${draft.reviewNotes ? `${draft.reviewNotes}\n` : ""}⛔ 폴더 반려 (${stamp})${parsed.note ? ` — ${parsed.note}` : " — 사유 없음"}`, now());
    result.rejected.push(draft.id);
  }
  return result;
}

/** 오늘 내보낼 초안 — AI 재검증을 거친 것(ai_reviewed)만. 접힌 것은 사람이 볼 필요가 없다. */
export function pendingDrafts(db: DatabaseSync, limit = 200): ProductDraft[] {
  return listDrafts(db, "ai_reviewed", limit);
}
