import { DatabaseSync } from "node:sqlite";
import type { DraftTrashRes } from "@/ui/src/lib/api/contract/drafts";
import { DB_PATH } from "@/lib/db";
import { changeDraftTrash, readDraft } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { planDraftApprovalReset, refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { draftIdFromPath } from "./drafts";
import { fail, logWrite, message, workerName } from "./http";

export async function trashResponse(pathname: string, restore: boolean): Promise<Response> {
  const parsed = draftIdFromPath(pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const worker = await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    // 승인 파일은 먼저 전부 검사만 하고, DB 상태가 실제로 바뀐 뒤에 대기로 돌린다.
    const resetFiles = restore && readDraft(db, parsed.id)?.status === "trashed" ? planDraftApprovalReset(parsed.id) : null;
    const result = changeDraftTrash(db, parsed.id, restore, worker);
    if (!result.ok) return fail(result.reason, result.code);
    resetFiles?.();
    const saved = readDraft(db, parsed.id);
    if (saved) refreshDraftFile(db, saved);
    invalidate("sourcing");
    const logReason = logWrite(worker, restore ? "draft-restore" : "draft-trash", parsed.id, restore ? "복원 후 재승인 필요" : "자료 보관 · 영구 삭제 없음");
    return Response.json({ ok: true, asOf: new Date().toISOString(), id: parsed.id, status: result.status, logReason } satisfies DraftTrashRes);
  } catch (error) {
    return fail(`${restore ? "복원" : "휴지통 이동"}하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
