import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { replyInquiry } from "@/lib/coupangOps";
import { env } from "@/lib/env";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";

export const dynamic = "force-dynamic";

/**
 * 고객문의 답변 전송 — **사람이 [전송]을 누른 그 문장**을 그대로 보낸다(AI 초안은 제안일 뿐이다).
 * 🔴 되돌릴 수 없다(한 문의에 답변 1회). 자동 전송 경로는 없다 — 이 라우트를 부르는 것은 화면 버튼뿐이다.
 */
export async function POST(req: NextRequest) {
  let body: { inquiryId?: number | string; content?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const inquiryId = body.inquiryId;
  const content = String(body.content ?? "").trim();
  if (!inquiryId) return Response.json({ ok: false, reason: "inquiryId 가 필요합니다" }, { status: 400 });
  if (!content) return Response.json({ ok: false, reason: "답변 내용이 비어 있습니다" }, { status: 400 });
  if (content.length > 2_000) return Response.json({ ok: false, reason: "답변은 2,000자 이하여야 합니다" }, { status: 400 });

  const replyBy = env().COUPANG_VENDOR_USER_ID ?? "";
  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);
  const r = await withApprovalLog({ action: "inquiry-reply", worker, target: inquiryId, before: { content } }, () =>
    replyInquiry(inquiryId, content, replyBy),
  );
  if (!r.ok) return Response.json({ ok: false, reason: `전송 실패 — ${r.reason}` });
  invalidate("cs");
  invalidate("home");
  return Response.json({ ok: true, reason: "쿠팡에 답변을 전송했습니다" });
}
