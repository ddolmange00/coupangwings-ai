import { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { DB_PATH } from "@/lib/db";
import { readDraft } from "@/lib/productDraft";
import { restoreQueueDecision } from "@/lib/shortlistStore";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, funnelBlocked, logWrite, message } from "../../../_lib/http";

export const dynamic = "force-dynamic";

const DROPPABLE = new Set(["draft", "ai_reviewed", "ready", "held"]);

/**
 * POST /api/v2/drafts/{id}/auto-drop
 * { reason } 이면 탈락(상태 dropped, 이전 상태 보존). { restore: true } 이면 그 판정만 되돌린다.
 * 승인·등록·쿠팡 쓰기는 하지 않는다. 행을 지우지 않는다.
 */
export async function POST(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  const parsedId = draftIdFromPath(req.nextUrl.pathname);
  if (!parsedId.ok) return fail(parsedId.reason, 400);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다 — { reason } 또는 { restore: true }", 400);
  }
  if (typeof raw !== "object" || raw == null || Array.isArray(raw)) return fail("JSON 객체 본문이 필요합니다", 400);
  const body = raw as { reason?: unknown; restore?: unknown };
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    ensureSourcingSchema(db);
    if (body.restore === true) {
      const restored = restoreQueueDecision(db, parsedId.id);
      if (!restored.ok) return fail(restored.reason, restored.status);
      const logReason = logWrite("agent", "draft-queue-restore", parsedId.id, restored.status);
      return Response.json({ ok: true, asOf: new Date().toISOString(), id: parsedId.id, status: restored.status, logReason });
    }
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason || [...reason].length > 500) return fail("reason 이 필요하며 500자 이하여야 합니다", 400);
    const draft = readDraft(db, parsedId.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsedId.id}`, 404);
    if (draft.status === "approved" || draft.status === "listed") {
      return fail(`상태가 '${draft.status}' 인 초안은 자동 탈락하지 않습니다. 승인·등록은 사람만 합니다`, 409);
    }
    if (draft.status === "trashed") return fail("휴지통의 초안입니다", 409);
    if (draft.status === "dropped") {
      return Response.json({ ok: true, asOf: new Date().toISOString(), id: draft.id, status: "dropped", already: true, logReason: null });
    }
    if (!DROPPABLE.has(draft.status)) return fail(`상태가 '${draft.status}' 인 초안은 자동 탈락하지 않습니다`, 409);
    const now = new Date().toISOString();
    const notes = `⛔ 자동 탈락 — ${reason}${draft.reviewNotes ? `\n${draft.reviewNotes}` : ""}`;
    db.prepare(
      `INSERT INTO draft_queue (draft_id, disposition, reason, prev_status, rank, profit_won, decided_at)
       VALUES (?, 'auto_drop', ?, ?, NULL, NULL, ?)
       ON CONFLICT(draft_id) DO UPDATE SET disposition='auto_drop', reason=excluded.reason, decided_at=excluded.decided_at`,
    ).run(draft.id, reason, draft.status, now);
    db.prepare("UPDATE product_draft SET status='dropped', review_notes=?, updated_at=? WHERE id=?").run(notes, now, draft.id);
    const logReason = logWrite("agent", "draft-auto-drop", draft.id, reason);
    return Response.json({ ok: true, asOf: now, id: draft.id, status: "dropped", reason, logReason });
  } catch (error) {
    return fail(`탈락을 기록하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
