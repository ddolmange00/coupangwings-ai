import type { NextRequest } from "next/server";
import type { DraftStatus, DraftsRes } from "@/ui/src/lib/api/contract/drafts";
import { DRAFT_STATUSES, buildDraftList } from "../_lib/drafts";
import { NO_DB_REASON, fail, message, openReadOnly } from "../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #28 검수 큐 — 상태 하나의 초안 목록 + 상태별 건수 + 마지막 자동 실행. 읽기 전용(부작용 0).
 * 기존 GET /api/drafts 는 orca/control 이 읽는 표면이라 그대로 둔다.
 */
export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("status")?.trim() ?? "";
  if (raw && !DRAFT_STATUSES.includes(raw as DraftStatus)) return fail(`모르는 상태입니다 — ${raw}`, 400);
  const status = (raw || "ai_reviewed") as DraftStatus;
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 100) || null;
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const body = buildDraftList(db, status, q);
    return Response.json({ ok: true, asOf: new Date().toISOString(), status, q, ...body } satisfies DraftsRes);
  } catch (error) {
    return fail(`초안 목록을 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
