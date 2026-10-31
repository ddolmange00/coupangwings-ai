import type { NextRequest } from "next/server";
import { buildAgentQueue } from "@/lib/agentTasks";
import { fail, funnelBlocked, message, openReadOnly, NO_DB_REASON } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/v2/agent/tasks
 * 숏리스트 중 동일상품 실판매가가 필요한 초안과, Ollama 없이 남겨 둔 LLM 작업.
 * 읽기 전용. 승인·등록 필드는 없다. 공개 주소에서는 403.
 */
export async function GET(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const tasks = buildAgentQueue(db);
    return Response.json({ ok: true, asOf: new Date().toISOString(), tasks });
  } catch (error) {
    return fail(`에이전트 작업을 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
