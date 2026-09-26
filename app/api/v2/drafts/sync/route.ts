import { DatabaseSync } from "node:sqlite";
import type { SyncRes } from "@/ui/src/lib/api/contract/setup";
import { exportDrafts, pendingDrafts, syncApprovalFolder } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { localDate } from "@/lib/dailySourcing";
import { DB_PATH } from "@/lib/db";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #26 승인대기 폴더와 맞추기 — 폴더의 사람 판정을 들여오고, 아직 안 낸 ai_reviewed 초안을 md 로 낸다(drafts/sync/route.ts 와 같은 일).
 * 폴더 경로는 싣지 않는다(S14 주인 전용 C-9).
 */
export async function POST() {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(DB_PATH);
    ensureSourcingSchema(db);
    const synced = syncApprovalFolder(db);
    const exported = exportDrafts(db, pendingDrafts(db), { date: localDate() });
    invalidate("sourcing");
    const res: SyncRes = {
      ok: true,
      asOf: new Date().toISOString(),
      approved: synced.approved.length,
      rejected: synced.rejected.length,
      written: exported.written.length,
      skipped: exported.skipped.length,
      errors: synced.errors,
    };
    logWrite(await workerName(), "drafts-sync", null, `승인 ${res.approved} · 반려 ${res.rejected} · 새로 냄 ${res.written}`);
    return Response.json(res);
  } catch (error) {
    return fail(`폴더와 맞추지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db?.close();
  }
}
