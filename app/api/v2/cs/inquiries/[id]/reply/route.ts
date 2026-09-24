import type { NextRequest } from "next/server";
import { POST as legacy } from "@/app/api/cs/reply/route";
import { fail, message } from "../../../../_lib/http";
import { forwardPost } from "../../../../_lib/legacy";
import { idAfter } from "../../../../_lib/orders";

export const dynamic = "force-dynamic";

/** #47 답변 전송 — 🔴 쿠팡 쓰기(한 문의 1회, 되돌릴 수 없음). 옛 cs/reply 그대로(사람이 쓴 문장 그대로) */
export async function POST(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "inquiries");
  if (id === null) return fail("inquiryId(숫자)가 필요합니다", 400);
  let body: { content?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    return await forwardPost(legacy, req, "/api/cs/reply", { inquiryId: id, content: body.content });
  } catch (error) {
    return fail(`답변을 보내지 못했습니다 — ${message(error)}`, 500);
  }
}
