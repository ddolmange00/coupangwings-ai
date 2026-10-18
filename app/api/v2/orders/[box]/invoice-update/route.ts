import type { NextRequest } from "next/server";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { COURIER_CODES, updateInvoice } from "@/lib/coupangOps";
import { fail, message, workerName } from "../../../_lib/http";
import { idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/**
 * 송장 수정(shipments/updating-waybills) — 🔴 쿠팡 쓰기. 배송지시·배송중·배송완료 상태에서만 받는다.
 * 잘못 올린 송장 · 택배사를 바꿔 다시 보낸 경우. approvals.log invoice-update.
 */
export async function POST(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  let body: { orderId?: unknown; vendorItemId?: unknown; deliveryCompanyCode?: unknown; invoiceNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const orderId = typeof body.orderId === "number" && Number.isInteger(body.orderId) ? body.orderId : null;
  const vendorItemId = typeof body.vendorItemId === "number" && Number.isInteger(body.vendorItemId) ? body.vendorItemId : null;
  const code = typeof body.deliveryCompanyCode === "string" ? body.deliveryCompanyCode : "";
  const inv = typeof body.invoiceNumber === "string" ? body.invoiceNumber.replace(/[\s-]/g, "") : "";
  if (orderId === null) return fail("orderId 가 필요합니다", 400);
  if (vendorItemId === null) return fail("옵션ID(vendorItemId)가 필요합니다 — 발주서에 없습니다", 400);
  if (!COURIER_CODES.some((c) => c.code === code)) return fail("택배사 코드를 고르십시오", 400);
  if (!/^\d{8,16}$/.test(inv)) return fail("송장번호(숫자 8~16자리)가 필요합니다", 400);
  try {
    const worker = await workerName();
    const r = await withApprovalLog(
      { action: "invoice-update", worker, target: box, before: { orderId, vendorItemId, deliveryCompanyCode: code, invoiceNumber: inv } },
      () => updateInvoice({ shipmentBoxId: box, orderId, vendorItemId, deliveryCompanyCode: code, invoiceNumber: inv }),
    );
    if (!r.ok) return fail(`송장 수정 실패 — ${r.reason}`);
    invalidate("orders");
    invalidate("home");
    return Response.json({ ok: true, asOf: new Date().toISOString(), done: `송장을 ${COURIER_CODES.find((c) => c.code === code)!.name} ${inv} 로 고쳤습니다` } satisfies ActRes);
  } catch (error) {
    return fail(`송장을 고치지 못했습니다 — ${message(error)}`, 500);
  }
}
