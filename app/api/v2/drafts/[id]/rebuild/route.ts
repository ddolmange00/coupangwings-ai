import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { DraftStatus, RebuildRes } from "@/ui/src/lib/api/contract/drafts";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { readDraft } from "@/lib/productDraft";
import { realRunDeps } from "@/lib/sourcingDeps";
import { rebuildDraft } from "@/lib/sourcingRun";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, logWrite, message, workerName } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

/**
 * #31 사진·사양 다시 읽기 — app/api/drafts/rebuild/route.ts 와 같은 꼬리(rebuildDraft). 가격·근거는 그대로.
 * 🔴 사람이 손댄 초안(approved·listed·dropped)은 다시 만들지 않는다(409). 수 분 걸린다 — 끝난 뒤 응답.
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const worker = await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const current = readDraft(db, parsed.id);
    if (current?.status === "trashed") return fail("휴지통의 초안입니다 — 먼저 복원하십시오", 409);
    // 해외 초안(CP-28)은 도매꾹 상세로 다시 읽을 수 없다 — SKU 화면에서 입력을 고쳐 초안을 다시 만든다
    if (current && (current.sourcingMode ?? "domestic") !== "domestic") return fail("해외 초안은 다시 읽기가 없습니다 — SKU 상세(해외)에서 입력을 고쳐 [초안 만들기]로 다시 만드십시오", 409);
    const r = await rebuildDraft(db, parsed.id, realRunDeps());
    invalidate("sourcing");
    if (r.ok || r.status === "ai_reviewed") {
      const draft = readDraft(db, parsed.id);
      if (draft) refreshDraftFile(db, draft);
    }
    const logReason = logWrite(worker, "draft-rebuild", parsed.id, r.ok ? r.note : `실패 — ${r.note}`);
    if (!r.ok && r.status === null) return fail(r.note, 404);
    if (!r.ok) return fail(r.note, 409);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: parsed.id,
      // rebuildDraft 는 product_draft.status 문자열을 돌려준다 — 같은 5값(lib/productDraft.ts DraftStatus)
      status: r.status as DraftStatus | null,
      note: r.note,
      missing: r.missing,
      failures: r.failures,
      logReason,
    } satisfies RebuildRes);
  } catch (error) {
    return fail(`다시 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
