import type { NextRequest } from "next/server";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { COURIER_CODES, uploadPickupInvoice } from "@/lib/coupangOps";
import { fail, message, workerName } from "../../../_lib/http";
import { idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/**
 * 회수 송장 등록(returns/upload-a-pickup-waybill) — 🔴 쿠팡 쓰기. 판매자가 직접 회수 택배를 보냈을 때(수기 회수).
 *   type RETURN = id 는 반품 접수번호(반품접수 상태에서만) · EXCHANGE = id 는 교환 ID(회수 전에만). approvals.log pickup-invoice.
 */
export async function POST(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "pickups");
  if (id === null) return fail("접수번호(숫자)가 필요합니다", 400);
  let body: { type?: unknown; deliveryCompanyCode?: unknown; invoiceNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const type = body.type === "RETURN" || body.type === "EXCHANGE" ? body.type : null;
  const code = typeof body.deliveryCompanyCode === "string" ? body.deliveryCompanyCode : "";
  const inv = typeof body.invoiceNumber === "string" ? body.invoiceNumber.replace(/[\s-]/g, "") : "";
  if (!type) return fail("type 은 RETURN | EXCHANGE 여야 합니다", 400);
  if (!COURIER_CODES.some((c) => c.code === code)) return fail("택배사 코드를 고르십시오", 400);
  if (!/^\d{8,16}$/.test(inv)) return fail("회수 송장번호(숫자 8~16자리)가 필요합니다", 400);
  try {
    const worker = await workerName();
    const r = await withApprovalLog(
      { action: "pickup-invoice", worker, target: id, before: { type, deliveryCompanyCode: code, invoiceNumber: inv } },
      () => uploadPickupInvoice({ type, receiptId: id, deliveryCompanyCode: code, invoiceNumber: inv }),
    );
    if (!r.ok) return fail(`회수 송장 등록 실패 — ${r.reason}`);
    invalidate("cs");
    return Response.json({ ok: true, asOf: new Date().toISOString(), done: `회수 송장 ${COURIER_CODES.find((c) => c.code === code)!.name} ${inv} 을(를) 올렸습니다` } satisfies ActRes);
  } catch (error) {
    return fail(`회수 송장을 올리지 못했습니다 — ${message(error)}`, 500);
  }
}
