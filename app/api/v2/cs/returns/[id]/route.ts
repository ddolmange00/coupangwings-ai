import type { NextRequest } from "next/server";
import type { ReturnOneRes } from "@/ui/src/lib/api/contract/orders";
import { fetchReturnRequest } from "@/lib/coupangOps";
import { fail, message } from "../../../_lib/http";
import { idAfter, returnRowOf } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/** 반품요청 단건 다시 읽기(returns/query-one-return-request) — 목록 캐시를 거치지 않고 이 한 건만. 쿠팡 쓰기 없음 */
export async function GET(req: NextRequest) {
  const id = idAfter(req.nextUrl.pathname, "returns");
  if (id === null) return fail("receiptId(숫자)가 필요합니다", 400);
  try {
    const r = await fetchReturnRequest(id);
    if (!r.ok) return fail(`반품을 읽지 못했습니다 — ${r.reason}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), row: r.data ? returnRowOf(r.data) : null } satisfies ReturnOneRes);
  } catch (error) {
    return fail(`반품을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
