import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { AgentReviewRes, AgentReviewsRes } from "@/ui/src/lib/api/contract/drafts";
import { agentReviewLogDetail, insertAgentReview, listAgentReviews, parseAgentReview } from "@/lib/agentReview";
import { DB_PATH } from "@/lib/db";
import { readDraft } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { NO_DB_REASON, fail, logWrite, message, openReadOnly } from "../../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * 외부 에이전트 검수.
 *
 * 🔴 조언만 저장한다. 승인·반려·등록·판매가 변경·확인 표시(legalAck·claimAck·trademarkAck·imageRightsAck)를 하지 않는다.
 *    status 를 approved·listed 로 바꾸지 않고, 이미 승인된 초안의 승인을 풀지도 않는다.
 *    suggestedPrice·margin 은 draft_agent_review 에만 남고 product_draft.price_* 에 쓰지 않는다.
 * 처리자 이름은 본문 reviewer 다(쿠키가 아님). access_log action 은 draft-agent-review.
 */

/** 이 초안의 외부 검수. 새것 먼저. 읽기 전용 */
export async function GET(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const rawLimit = req.nextUrl.searchParams.get("limit");
  let limit = 20;
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50) return fail("limit 는 1~50 정수여야 합니다", 400);
    limit = Number(rawLimit);
  }
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const draft = readDraft(db, parsed.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      reviews: listAgentReviews(db, draft.id, limit),
    } satisfies AgentReviewsRes);
  } catch (error) {
    return fail(`외부 검수를 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}

/** 검수 한 건을 추가한다. 초안 행은 그대로 둔다. */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다 — { reviewer, verdict, notes, suggestedPrice?, priceRationale?, evidence?, blockers?, margin? }", 400);
  }
  const review = parseAgentReview(raw);
  if (!review.ok) return fail(review.reason, 400);
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    ensureSourcingSchema(db);
    const draft = readDraft(db, parsed.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    if (draft.status === "trashed") return fail("휴지통의 초안입니다 — 먼저 복원하십시오", 409);
    const saved = insertAgentReview(db, draft.id, review.review);
    const logReason = logWrite(review.review.reviewer, "draft-agent-review", draft.id, agentReviewLogDetail(review.review));
    const status = readDraft(db, draft.id)?.status ?? draft.status;
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      status,
      review: saved,
      logReason,
    } satisfies AgentReviewRes);
  } catch (error) {
    return fail(`외부 검수를 저장하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
