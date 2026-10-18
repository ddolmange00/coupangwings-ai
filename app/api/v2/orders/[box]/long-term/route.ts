import type { NextRequest } from "next/server";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { completeLongTermUndelivery } from "@/lib/coupangOps";
import { fail, message, workerName } from "../../../_lib/http";
import { idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/**
 * 장기 미배송 배송완료 처리 — 🔴 쿠팡 쓰기. 배송지시 뒤 30일이 넘었는데 택배사 배송완료가 안 잡힌 주문을 배송완료로 바꾼다.
 * 조건이 안 맞으면 쿠팡이 거절한다(사유 원문을 화면에). approvals.log long-term-complete.
 */
export async function POST(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  let body: { invoiceNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const inv = typeof body.invoiceNumber === "string" ? body.invoiceNumber.replace(/[\s-]/g, "") : "";
  if (!/^\d{8,16}$/.test(inv)) return fail("이 주문의 송장번호(숫자 8~16자리)가 필요합니다", 400);
  try {
    const worker = await workerName();
    const r = await withApprovalLog({ action: "long-term-complete", worker, target: box, before: { invoiceNumber: inv } }, () => completeLongTermUndelivery(box, inv));
    if (!r.ok) return fail(`장기 미배송 완료 처리 실패 — ${r.reason}`);
    invalidate("orders");
    invalidate("home");
    return Response.json({ ok: true, asOf: new Date().toISOString(), done: "배송완료로 처리했습니다 — 구매확정·정산으로 넘어갑니다" } satisfies ActRes);
  } catch (error) {
    return fail(`장기 미배송 완료 처리를 하지 못했습니다 — ${message(error)}`, 500);
  }
}
