import type { NextRequest } from "next/server";
import type { SheetRes } from "@/ui/src/lib/api/contract/orders";
import { fetchOrderSheet } from "@/lib/coupangOps";
import { fail, message } from "../../_lib/http";
import { idAfter, sheetStatusOf } from "../../_lib/orders";

export const dynamic = "force-dynamic";

/**
 * 발주서 단건 다시 읽기(shipments/single-po-query-using-shipmentboxid) — 목록 캐시를 거치지 않고 이 한 건만 쿠팡에서 지금 읽는다.
 * 쿠팡 쓰기 없음. 처리 뒤 상태가 바뀌었는지 · 송장이 붙었는지 확인하는 데 쓴다.
 */
export async function GET(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  try {
    const r = await fetchOrderSheet(box);
    if (!r.ok) return fail(`발주서를 읽지 못했습니다 — ${r.reason}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), sheet: sheetStatusOf(r.data) } satisfies SheetRes);
  } catch (error) {
    return fail(`발주서를 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
