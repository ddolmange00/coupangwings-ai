import { DatabaseSync } from "node:sqlite";
import { approvalDir, exportDrafts, pendingDrafts, syncApprovalFolder } from "@/lib/approvalQueue";
import { localDate } from "@/lib/dailySourcing";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

/** 승인 대기함 폴더 ↔ DB 를 지금 맞춘다: 폴더의 사람 판정을 들여오고, 아직 안 낸 ai_reviewed 초안을 md 로 낸다. */
export async function POST() {
  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const synced = syncApprovalFolder(db);
    const exported = exportDrafts(db, pendingDrafts(db), { date: localDate() });
    invalidate("sourcing");
    return Response.json({
      ok: true,
      dir: approvalDir(),
      synced,
      exported: { written: exported.written.length, skipped: exported.skipped.length, dir: exported.dir },
    });
  } finally {
    db.close();
  }
}
