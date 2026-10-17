import type { NextRequest } from "next/server";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { fail, message, workerName } from "../../../../_lib/http";
import { idAfter } from "../../../../_lib/orders";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { callCenterParent, confirmCallCenter, fetchCallCenterInquiry, replyCallCenter } from "@/lib/coupangOps";

export const dynamic = "force-dynamic";

/**
 * 쿠팡 고객센터 문의 처리 — 🔴 쿠팡 쓰기(답변은 고객에게 간다 · 되돌릴 수 없다). approvals.log callcenter-reply · callcenter-confirm
 *   reply   답변(2~1,000자) — 보내기 직전에 문의를 다시 읽어 답할 줄(parentAnswerId)과 진행 상태를 확인한다
 *   confirm 미확인(TRANSFER) 문의 확인
 */
export async function POST(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "callcenter");
  if (id === null) return fail("inquiryId(숫자)가 필요합니다", 400);
  let body: { action?: unknown; content?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    const worker = await workerName();
    if (body.action === "reply") {
      const content = typeof body.content === "string" ? body.content.trim() : "";
      if (content.length < 2 || content.length > 1000) return fail(`답변은 2~1,000자여야 합니다 — 지금 ${content.length}자`, 400);
      const q = await fetchCallCenterInquiry(id);
      if (!q.ok) return fail(`문의를 다시 읽지 못했습니다 — ${q.reason}`);
      if (q.data.inquiryStatus && q.data.inquiryStatus !== "progress") return fail(`이미 끝난 문의입니다(상태 ${q.data.inquiryStatus}) — 쿠팡 Wing 에서 확인하십시오`);
      const parent = callCenterParent(q.data);
      if (parent === null) return fail("답할 상담원 요청 줄이 없습니다 — 24시간이 지나 쿠팡이 자동 답변했을 수 있습니다");
      const r = await withApprovalLog({ action: "callcenter-reply", worker, target: id, before: { parentAnswerId: parent, length: content.length } }, () => replyCallCenter(id, parent, content));
      if (!r.ok) return fail(`답변 전송 실패 — ${r.reason}`);
      invalidate("cs");
      return Response.json({ ok: true, asOf: new Date().toISOString(), done: "쿠팡 고객센터 문의에 답변했습니다" } satisfies ActRes);
    }
    if (body.action === "confirm") {
      const r = await withApprovalLog({ action: "callcenter-confirm", worker, target: id }, () => confirmCallCenter(id));
      if (!r.ok) return fail(`문의 확인 실패 — ${r.reason}`);
      invalidate("cs");
      return Response.json({ ok: true, asOf: new Date().toISOString(), done: "쿠팡 고객센터 문의를 확인했습니다" } satisfies ActRes);
    }
    return fail("action 은 reply | confirm 여야 합니다", 400);
  } catch (error) {
    return fail(`고객센터 문의를 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
