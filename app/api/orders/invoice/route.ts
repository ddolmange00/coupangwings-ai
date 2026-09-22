import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { COURIER_CODES, uploadInvoice } from "@/lib/coupangOps";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";

export const dynamic = "force-dynamic";

/**
 * 송장 등록 — 상품준비중(INSTRUCT) 주문에 택배사·송장번호를 올린다. 위탁이라 송장은 도매처가 준다(사람이 입력).
 * 🔴 되돌리기 어렵다(6개월 안 같은 번호 재등록 불가). 화면의 [등록] 버튼만 부른다.
 */
export async function POST(req: NextRequest) {
  let body: { shipmentBoxId?: number; orderId?: number; vendorItemId?: number; deliveryCompanyCode?: string; invoiceNumber?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const { shipmentBoxId, orderId, vendorItemId } = body;
  const deliveryCompanyCode = String(body.deliveryCompanyCode ?? "").trim();
  const invoiceNumber = String(body.invoiceNumber ?? "").trim();
  if (!shipmentBoxId || !orderId || !vendorItemId) {
    return Response.json({ ok: false, reason: "shipmentBoxId · orderId · vendorItemId 가 필요합니다" }, { status: 400 });
  }
  if (!COURIER_CODES.some((c) => c.code === deliveryCompanyCode)) {
    return Response.json({ ok: false, reason: `택배사 코드가 공식 표에 없습니다 — ${deliveryCompanyCode || "(비어 있음)"}` }, { status: 400 });
  }
  if (!invoiceNumber) return Response.json({ ok: false, reason: "송장번호가 필요합니다" }, { status: 400 });

  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);
  const r = await withApprovalLog(
    { action: "invoice", worker, target: shipmentBoxId, before: { orderId, vendorItemId, deliveryCompanyCode, invoiceNumber } },
    () => uploadInvoice({ shipmentBoxId, orderId, vendorItemId, deliveryCompanyCode, invoiceNumber }),
  );
  if (!r.ok) return Response.json({ ok: false, reason: `송장 등록 실패 — ${r.reason}` });
  if (!r.data.succeed) {
    return Response.json({
      ok: false,
      reason: `쿠팡이 거부했습니다 — ${r.data.resultCode ?? ""} ${r.data.resultMessage ?? "사유 없음"}${r.data.retryRequired ? " (재시도 가능)" : ""}`.trim(),
    });
  }
  invalidate("orders");
  invalidate("home");
  return Response.json({ ok: true, reason: "송장을 등록했습니다 — 배송지시 상태로 넘어갑니다" });
}
