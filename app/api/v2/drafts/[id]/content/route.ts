import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { DraftContentRes } from "@/ui/src/lib/api/contract/drafts";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { buildDetailContent, mergeContentSections, readScanLines } from "@/lib/draftDetailContent";
import { llmChat } from "@/lib/llm";
import { draftRegistrationPending, readDraft, recordReview, saveSections } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, logWrite, message, workerName } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** 같은 초안을 두 번 동시에 만들지 않는다(이 프로세스 안) */
const KEY = Symbol.for("kaibra.draftContentInFlight");
const bag = globalThis as unknown as Record<symbol, Set<string> | undefined>;
const inFlight = (): Set<string> => (bag[KEY] ??= new Set());

/**
 * 상세페이지 내용 블록 채우기(lib/draftDetailContent.ts) — 이미지 문구 검사가 옮겨 적은 사진 글자 + 사양 조각 → LLM 1회 →
 * 원문 근거가 확인된 줄만 조각(highlight · detail)으로 저장한다. 쓰기는 이 초안의 조각뿐(쿠팡 쓰기 없음).
 * 🔴 버튼으로만 돈다(로컬 Ollama 모델 교대 비용 — lib/vision.ts 머리말). 사진 글자가 없으면 409(먼저 [사진 글자 읽기]).
 * 🔴 사람이 고친 블록은 덮지 않는다. 승인됨이면 상세페이지가 바뀌므로 승인을 푼다(편집 저장과 같은 규칙).
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const id = parsed.id;
  if (inFlight().has(id)) return fail("이 초안의 상세 내용을 이미 만드는 중입니다 — 끝날 때까지 기다리십시오", 409);
  inFlight().add(id);
  const worker = await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${id}`, 404);
    if (draftRegistrationPending(id)) return fail("쿠팡 등록이 진행 중입니다 — 결과를 기다리십시오", 409);
    if (draft.status === "trashed" || draft.status === "listed" || draft.status === "dropped") {
      return fail(`${draft.status === "listed" ? "등록된" : draft.status === "dropped" ? "접은" : "휴지통의"} 초안은 고치지 않습니다`, 409);
    }
    const ocr = readScanLines(db, id);
    if (ocr.reduce((n, p) => n + p.lines.length, 0) === 0) {
      return fail("사진 글자를 아직 읽지 않았습니다 — [사진 글자 읽기](이미지 문구 검사)를 먼저 돌리십시오", 409);
    }
    const specLines = (draft.sections ?? []).find((s) => s.kind === "spec")?.body.split("\n").filter(Boolean) ?? [];
    const result = await buildDetailContent(draft, { ocr, specLines, sourceTitle: draft.evidence.sourceTitle ?? draft.title }, async (system, user, schema) => {
      // 출력이 블록 7개라 카피(300토큰)보다 길다. 판정류처럼 온도 0 — 같은 원문에서 실행마다 다른 문장이 나오지 않게
      const ask = () => llmChat(system, [{ role: "user", content: user }], { schema, numPredict: 1_600, maxTokens: 2_000, temperature: 0, timeoutMs: 120_000 });
      // 한 번 실패하면 한 번 더 — 코인 봇과 모델을 교대하는 순간 Ollama 상태 조회(2초)가 끊기는 일시 실패가 있다(실측 2026-10-10 첫 호출)
      try {
        return (await ask()).text;
      } catch {
        return (await ask()).text;
      }
    });
    let reopened = false;
    if (result.sections.length) {
      const merged = mergeContentSections(draft.sections ?? [], result.sections);
      const now = new Date();
      saveSections(db, id, merged, now);
      if (draft.status === "approved") {
        const stamp = now.toISOString().slice(0, 16).replace("T", " ");
        const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
        recordReview(db, id, "ai_reviewed", `${prior}↩ 승인 뒤 상세 내용 채움 — 다시 승인 필요 (${stamp}${worker ? ` · ${worker}` : ""}) — ${result.filled.join(", ")}`, now);
        reopened = true;
      }
      invalidate("sourcing");
      const saved = readDraft(db, id);
      if (saved) refreshDraftFile(db, saved);
    }
    const logReason = logWrite(worker, "draft-content", id, `채움 ${result.filled.join("·") || "없음"} · 비움 ${result.missing.length} · 버림 ${result.rejected.length}`);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id,
      status: readDraft(db, id)?.status ?? draft.status,
      filled: result.filled,
      missing: result.missing,
      rejected: result.rejected,
      reopened,
      logReason,
    } satisfies DraftContentRes);
  } catch (error) {
    return fail(`상세 내용을 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    inFlight().delete(id);
    db.close();
  }
}
