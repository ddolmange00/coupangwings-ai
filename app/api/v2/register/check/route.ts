import { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { DB_PATH } from "@/lib/db";
import { readDraft } from "@/lib/productDraft";
import { checkStoredDraft } from "@/lib/registerCheck";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { trademarkBadges, trademarkTitles } from "@/lib/trademarkStore";
import { fail, funnelBlocked, logWrite, message } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/v2/register/check
 * 쿠팡 상품 생성 규칙 중 저장분으로 볼 수 있는 것만 검사한다. 쿠팡을 부르지 않는다.
 * { draftId, markReady?: true } — markReady 는 로컬 검사가 모두 통과하고 상태가 draft·ai_reviewed·held 일 때만 ready 로 바꾼다.
 * 승인(approved)으로 바꾸지 않는다.
 */
export async function POST(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다 — { draftId, markReady? }", 400);
  }
  if (typeof raw !== "object" || raw == null || Array.isArray(raw)) return fail("JSON 객체 본문이 필요합니다", 400);
  const draftId = (raw as { draftId?: unknown }).draftId;
  const markReady = (raw as { markReady?: unknown }).markReady === true;
  if (typeof draftId !== "string" || !draftId.trim()) return fail("draftId 가 필요합니다", 400);
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    ensureSourcingSchema(db);
    const draft = readDraft(db, draftId.trim());
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${draftId}`, 404);
    const badge = trademarkBadges(db, [{ id: draft.id, titles: trademarkTitles(draft.title, draft.registration?.title) }]).get(draft.id);
    const block = badge?.level === "BLOCK" ? badge.brands.join(", ") || "BLOCK" : null;
    const result = checkStoredDraft(db, draft, block);
    let status = draft.status;
    let marked = false;
    if (markReady && result.ready && (status === "draft" || status === "ai_reviewed" || status === "held")) {
      const now = new Date().toISOString();
      db.prepare("UPDATE product_draft SET status='ready', updated_at=? WHERE id=?").run(now, draft.id);
      status = "ready";
      marked = true;
    }
    const logReason = logWrite("agent", "register-check", draft.id, result.ready ? "통과" : "미통과");
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      status,
      ready: result.ready,
      markedReady: marked,
      checks: result.checks,
      unverified: result.unverified,
      logReason,
    });
  } catch (error) {
    return fail(`등록 검사를 하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
