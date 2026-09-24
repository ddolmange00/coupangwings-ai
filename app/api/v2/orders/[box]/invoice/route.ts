import type { NextRequest } from "next/server";
import { POST as legacy } from "@/app/api/orders/invoice/route";
import { fail, message } from "../../../_lib/http";
import { forwardPost } from "../../../_lib/legacy";
import { idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/** #44 송장 등록 — 🔴 쿠팡 쓰기(6개월 안 같은 번호 재등록 불가). 옛 orders/invoice 그대로 */
export async function POST(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  let body: { orderId?: unknown; vendorItemId?: unknown; deliveryCompanyCode?: unknown; invoiceNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    return await forwardPost(legacy, req, "/api/orders/invoice", { shipmentBoxId: box, orderId: body.orderId, vendorItemId: body.vendorItemId, deliveryCompanyCode: body.deliveryCompanyCode, invoiceNumber: body.invoiceNumber });
  } catch (error) {
    return fail(`송장을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
