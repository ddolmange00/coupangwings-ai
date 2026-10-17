import type { NextRequest } from "next/server";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { CANCEL_REASONS, cancelOrder, type CancelReason } from "@/lib/coupangOps";
import { fail, message, workerName } from "../../../_lib/http";
import { idAfter } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/**
 * 판매자 주문 취소(품절·가격 오류·상품 오류) — 🔴 쿠팡 쓰기 · 되돌릴 수 없고 판매자 출고 점수가 깎인다(명세 shipments/cancel-an-order).
 *   결제완료는 즉시 취소, 상품준비중은 출고중지로 바뀐다. 이 묶음배송의 모든 옵션을 한 번에(부분 취소 불가). approvals.log order-cancel.
 */
export async function POST(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  let body: { orderId?: unknown; items?: unknown; reason?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const orderId = typeof body.orderId === "number" && Number.isInteger(body.orderId) ? body.orderId : null;
  const items = Array.isArray(body.items)
    ? (body.items as { vendorItemId?: unknown; count?: unknown }[]).filter((i) => typeof i.vendorItemId === "number" && typeof i.count === "number").map((i) => ({ vendorItemId: i.vendorItemId as number, count: i.count as number }))
    : [];
  const reason = CANCEL_REASONS.find((c) => c.code === body.reason)?.code as CancelReason | undefined;
  if (orderId === null) return fail("orderId 가 필요합니다", 400);
  if (!items.length) return fail("취소할 옵션이 없습니다 — 발주서에 옵션ID 가 없습니다", 400);
  if (!reason) return fail("취소 사유(CCTTER 품절 · CCPNER 가격 오류 · CCPRER 상품 오류)가 필요합니다", 400);
  try {
    const worker = await workerName();
    const r = await withApprovalLog({ action: "order-cancel", worker, target: box, before: { orderId, items, reason } }, () => cancelOrder({ orderId, items, reason }));
    if (!r.ok) return fail(`주문 취소 실패 — ${r.reason}`);
    invalidate("orders");
    invalidate("cs");
    invalidate("home");
    return Response.json({ ok: true, asOf: new Date().toISOString(), done: `주문 ${orderId} 을(를) 취소했습니다(${CANCEL_REASONS.find((c) => c.code === reason)!.label}) — 상품준비중이었다면 출고중지로 바뀝니다` } satisfies ActRes);
  } catch (error) {
    return fail(`주문을 취소하지 못했습니다 — ${message(error)}`, 500);
  }
}
