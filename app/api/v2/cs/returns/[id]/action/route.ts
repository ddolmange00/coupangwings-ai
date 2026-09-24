import type { NextRequest } from "next/server";
import { POST as legacy } from "@/app/api/returns/action/route";
import { fail, message } from "../../../../_lib/http";
import { forwardPost } from "../../../../_lib/legacy";
import { idAfter } from "../../../../_lib/orders";

export const dynamic = "force-dynamic";

/** #48 반품 입고 확인 · 승인(환불) — 🔴 쿠팡 쓰기. 옛 returns/action 그대로 */
export async function POST(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "returns");
  if (id === null) return fail("receiptId(숫자)가 필요합니다", 400);
  let body: { action?: unknown; cancelCount?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    return await forwardPost(legacy, req, "/api/returns/action", { receiptId: id, action: body.action, cancelCount: body.cancelCount });
  } catch (error) {
    return fail(`반품을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
