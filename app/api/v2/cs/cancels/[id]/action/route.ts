import type { NextRequest } from "next/server";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { fail, message, workerName } from "../../../../_lib/http";
import { idAfter } from "../../../../_lib/orders";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { COURIER_CODES, alreadyShipped, stopShipment } from "@/lib/coupangOps";

export const dynamic = "force-dynamic";

/**
 * 고객 취소 요청 처리 — 🔴 쿠팡 쓰기. approvals.log cancel-stop · cancel-shipped
 *   stop    출고중지 완료(아직 안 보냄) — cancelCount 는 접수 수량과 같아야 한다. 도매처 발주를 먼저 막은 뒤 누른다
 *           (출고중지 요청 상품이 배송되면 왕복 반품 배송비는 판매자 귀책 — 명세).
 *   shipped 이미출고(이미 보냄) — 택배사·송장번호. 고객에게 간 뒤 반품으로 이어진다.
 */
export async function POST(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "cancels");
  if (id === null) return fail("receiptId(숫자)가 필요합니다", 400);
  let body: { action?: unknown; cancelCount?: unknown; deliveryCompanyCode?: unknown; invoiceNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    const worker = await workerName();
    if (body.action === "stop") {
      const count = Number(body.cancelCount);
      if (!Number.isInteger(count) || count <= 0) return fail("cancelCount(접수 수량)가 필요합니다", 400);
      const r = await withApprovalLog({ action: "cancel-stop", worker, target: id, before: { cancelCount: count } }, () => stopShipment(id, count));
      if (!r.ok) return fail(`출고중지 완료 실패 — ${r.reason}`);
      invalidate("cs");
      invalidate("orders");
      return Response.json({ ok: true, asOf: new Date().toISOString(), done: "출고중지 완료로 처리했습니다 — 고객 취소가 확정됩니다" } satisfies ActRes);
    }
    if (body.action === "shipped") {
      const code = typeof body.deliveryCompanyCode === "string" ? body.deliveryCompanyCode : "";
      const inv = typeof body.invoiceNumber === "string" ? body.invoiceNumber.replace(/[\s-]/g, "") : "";
      if (!COURIER_CODES.some((c) => c.code === code)) return fail("택배사 코드를 고르십시오", 400);
      if (!/^\d{9,14}$/.test(inv)) return fail("송장번호(숫자 9~14자리)가 필요합니다", 400);
      const r = await withApprovalLog({ action: "cancel-shipped", worker, target: id, before: { deliveryCompanyCode: code, invoiceNumber: inv } }, () => alreadyShipped(id, code, inv));
      if (!r.ok) return fail(`이미출고 처리 실패 — ${r.reason}`);
      invalidate("cs");
      invalidate("orders");
      return Response.json({ ok: true, asOf: new Date().toISOString(), done: "이미출고로 처리했습니다 — 고객이 받은 뒤 반품으로 이어집니다" } satisfies ActRes);
    }
    return fail("action 은 stop | shipped 여야 합니다", 400);
  } catch (error) {
    return fail(`취소 요청을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
