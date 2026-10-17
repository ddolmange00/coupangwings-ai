import type { NextRequest } from "next/server";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { fail, message, workerName } from "../../../../_lib/http";
import { idAfter } from "../../../../_lib/orders";
import type { ActRes } from "@/ui/src/lib/api/contract/orders";
import { confirmExchangeReceipt, rejectExchange } from "@/lib/coupangOps";

export const dynamic = "force-dynamic";

/**
 * 교환 요청 처리 — 🔴 쿠팡 쓰기. approvals.log exchange-confirm · exchange-reject
 *   confirm 회수 상품 입고 확인 · reject 거부(SOLDOUT 품절 · WITHDRAW 고객 철회 — 명세가 허용하는 두 사유뿐)
 *   교환 상품 송장은 명세에 요청 본문이 없어(2026-10-18) 쿠팡 Wing 에서 올린다.
 */
export async function POST(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "exchanges");
  if (id === null) return fail("exchangeId(숫자)가 필요합니다", 400);
  let body: { action?: unknown; code?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    const worker = await workerName();
    if (body.action === "confirm") {
      const r = await withApprovalLog({ action: "exchange-confirm", worker, target: id }, () => confirmExchangeReceipt(id));
      if (!r.ok) return fail(`교환 입고 확인 실패 — ${r.reason}`);
      invalidate("cs");
      return Response.json({ ok: true, asOf: new Date().toISOString(), done: "교환 회수 상품 입고를 확인했습니다 — 교환 상품 송장은 쿠팡 Wing 에서 올리십시오(10분 뒤부터)" } satisfies ActRes);
    }
    if (body.action === "reject") {
      const code = body.code === "SOLDOUT" || body.code === "WITHDRAW" ? body.code : null;
      if (!code) return fail("거부 사유(SOLDOUT 품절 · WITHDRAW 고객 철회)가 필요합니다", 400);
      const r = await withApprovalLog({ action: "exchange-reject", worker, target: id, before: { code } }, () => rejectExchange(id, code));
      if (!r.ok) return fail(`교환 거부 실패 — ${r.reason}`);
      invalidate("cs");
      return Response.json({ ok: true, asOf: new Date().toISOString(), done: `교환을 거부했습니다(${code === "SOLDOUT" ? "품절" : "고객 철회"})` } satisfies ActRes);
    }
    return fail("action 은 confirm | reject 여야 합니다", 400);
  } catch (error) {
    return fail(`교환을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
