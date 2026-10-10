import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { DraftEditRes, DraftRes } from "@/ui/src/lib/api/contract/drafts";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { draftRegistrationPending, readDraft, recordReview, saveSections } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { buildDraftDetail, draftIdFromPath, parseEdit, withEdit } from "../../_lib/drafts";
import { NO_DB_REASON, fail, logWrite, message, openReadOnly, workerName } from "../../_lib/http";
import { trashResponse } from "../../_lib/draftTrash";

export const dynamic = "force-dynamic";

/** #29 초안 한 건 — 미리보기는 renderDraft(쿠팡 등록과 같은 함수). 읽기 전용 */
export async function GET(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const body = buildDraftDetail(db, parsed.id);
    if (!body) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    return Response.json({ ok: true, asOf: new Date().toISOString(), ...body } satisfies DraftRes);
  } catch (error) {
    return fail(`초안을 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}

/**
 * #32 편집 저장(C-5) — 요약 · 강조 문구 · 사양 · 사진 고르기를 초안 조각에 되돌려 쓴다(lib/draftEdit.ts).
 * 🔴 등록됨·접음은 고치지 않는다. 승인됨을 고치면 승인을 풀고 사람이 볼 차례로 돌린다 — 승인한 것과 나갈 것이 달라지지 않게.
 */
export async function PATCH(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const edit = parseEdit(raw);
  if (!edit.ok) return fail(edit.reason, 400);
  const worker = await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, parsed.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    if (draftRegistrationPending(draft.id)) return fail("쿠팡 등록이 진행 중입니다 — 결과를 기다린 뒤 편집하십시오", 409);
    if (draft.status === "trashed") return fail("휴지통의 초안입니다 — 먼저 복원하십시오", 409);
    if (draft.status === "listed" || draft.status === "dropped") {
      return fail(`${draft.status === "listed" ? "등록된" : "접은"} 초안은 고치지 않습니다${draft.status === "dropped" ? " — 다시 연 뒤 고치십시오" : ""}`, 409);
    }
    const next = withEdit(draft, edit.edit);
    if (!next.ok) return fail(next.reason, 400);
    let reopened = false;
    if (next.changed.length > 0) {
      const now = new Date();
      saveSections(db, draft.id, next.draft.sections ?? [], now);
      if (draft.status === "approved") {
        const stamp = now.toISOString().slice(0, 16).replace("T", " ");
        const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
        recordReview(db, draft.id, "ai_reviewed", `${prior}↩ 승인 뒤 수정 — 다시 승인 필요 (${stamp}${worker ? ` · ${worker}` : ""}) — ${next.changed.join(", ")}`, now);
        reopened = true;
      }
      invalidate("sourcing");
      const saved = readDraft(db, draft.id);
      if (saved) refreshDraftFile(db, saved);
    }
    const logReason = next.changed.length ? logWrite(worker, "draft-edit", draft.id, next.changed.join(", ")) : null;
    const status = readDraft(db, draft.id)?.status ?? draft.status;
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      status,
      changed: next.changed,
      reopened,
      logReason,
    } satisfies DraftEditRes);
  } catch (error) {
    return fail(`편집을 저장하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}

/** 되돌릴 수 있는 삭제 — 본문·근거·처리 기록을 보관한다. */
export async function DELETE(req: NextRequest) {
  return trashResponse(req.nextUrl.pathname, false);
}
