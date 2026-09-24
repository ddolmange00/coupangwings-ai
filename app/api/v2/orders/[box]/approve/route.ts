import type { NextRequest } from "next/server";
import { POST as legacy } from "@/app/api/orders/approve/route";
import { fail, message } from "../../../_lib/http";
import { forwardPost } from "../../../_lib/legacy";
import { idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/** #43 결제완료 → 상품준비중 — 🔴 쿠팡 쓰기. 옛 orders/approve 그대로(approvals.log prepare) */
export async function POST(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  let body: { orderId?: unknown; snapshot?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    return await forwardPost(legacy, req, "/api/orders/approve", { shipmentBoxId: box, orderId: typeof body.orderId === "number" ? body.orderId : undefined, snapshot: body.snapshot ?? null });
  } catch (error) {
    return fail(`승인을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
