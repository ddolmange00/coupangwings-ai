import type { NextRequest } from "next/server";
import type { DeliveryHistoryRes } from "@/ui/src/lib/api/contract/orders";
import { fetchDeliveryHistory } from "@/lib/coupangOps";
import { fail, message } from "../../../_lib/http";
import { deliveryEventRows, idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/** 배송상태 변경 이력(shipments/searching-delivery-status-change-history) — 쿠팡 쓰기 없음 */
export async function GET(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  try {
    const r = await fetchDeliveryHistory(box);
    if (!r.ok) return fail(`배송 이력을 읽지 못했습니다 — ${r.reason}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), events: deliveryEventRows(r.data) } satisfies DeliveryHistoryRes);
  } catch (error) {
    return fail(`배송 이력을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
