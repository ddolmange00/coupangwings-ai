import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { approveReturn, confirmReturnReceipt } from "@/lib/coupangOps";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";

export const dynamic = "force-dynamic";

/**
 * 반품 처리 — ① 입고 확인(반품접수 → 입고완료) ② 승인(= 환불 실행).
 * 🔴 승인은 되돌릴 수 없다. 규칙 엔진("단순변심 + 금액 X 이하 → 자동 승인")은 넣지 않았다 —
 *    자동 승인의 근거가 될 실반품 표본이 0건이라 지금 넣으면 근거 없는 자동 환불이다. 사람이 누른다.
 */
export async function POST(req: NextRequest) {
  let body: { receiptId?: number | string; action?: string; cancelCount?: number };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const receiptId = body.receiptId;
  if (!receiptId) return Response.json({ ok: false, reason: "receiptId 가 필요합니다" }, { status: 400 });

  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);

  if (body.action === "confirm") {
    const r = await withApprovalLog({ action: "return-confirm", worker, target: receiptId }, () => confirmReturnReceipt(receiptId));
    if (!r.ok) return Response.json({ ok: false, reason: `입고 확인 실패 — ${r.reason}` });
    invalidate("cs");
    return Response.json({ ok: true, reason: "입고 확인 처리했습니다 — 이제 승인(환불)할 수 있습니다" });
  }
  if (body.action === "approve") {
    const count = Number(body.cancelCount);
    if (!Number.isInteger(count) || count <= 0) return Response.json({ ok: false, reason: "cancelCount(승인 수량)가 필요합니다" }, { status: 400 });
    const r = await withApprovalLog({ action: "return-approve", worker, target: receiptId, before: { cancelCount: count } }, () =>
      approveReturn(receiptId, count),
    );
    if (!r.ok) return Response.json({ ok: false, reason: `반품 승인 실패 — ${r.reason}` });
    invalidate("cs");
    invalidate("home");
    return Response.json({ ok: true, reason: "반품을 승인했습니다 — 쿠팡이 환불을 진행합니다" });
  }
  return Response.json({ ok: false, reason: "action 은 confirm | approve 여야 합니다" }, { status: 400 });
}
