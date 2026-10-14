import type { NextRequest } from "next/server";
import type { ApprovalRes } from "@/ui/src/lib/api/contract/products";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { fetchProductDetail, requestProductApproval } from "@/lib/coupangOps";
import { listingChip } from "@/lib/listingCheck";
import { recordApprovalRequest } from "@/lib/listingCheckStore";
import { activeListings } from "@/lib/listings";
import { fail, message, workerName } from "../../../_lib/http";
import { productIdFromPath } from "../../../_lib/products";

export const dynamic = "force-dynamic";

/**
 * #41d 승인요청 — 🔴 쿠팡 쓰기(승인되면 실제 판매에 노출된다). 화면의 2단 확인(InlineConfirm)을 통과한 클릭만 온다.
 * 막는 조건(쿠팡에 보내기 전):
 *   ① 이 앱이 등록한 상품만(listings.json) — 외부 등록 상품은 이 앱의 법무·상표·인증 관문을 거치지 않았다
 *   ② 지금 상태가 임시저장일 때만 — 캐시가 아니라 **방금 읽은** 상품 조회로 확인한다(명세: 임시저장에서만 승인요청)
 * 기록: approvals.log(시도 → 결과, 처리자) · 화면용 요청 시각(listing_check). 성공·실패 모두 캐시를 비워 다음 화면이 새 상태를 읽게 한다.
 */
export async function POST(req: NextRequest) {
  const id = productIdFromPath(req.nextUrl.pathname);
  if (!id) return fail("쿠팡 상품ID(숫자)가 필요합니다", 400);
  try {
    const listing = activeListings().find((l) => l.coupang_product_id === id);
    if (!listing) return fail("이 앱으로 등록한 상품만 승인요청을 보냅니다 — 쿠팡 Wing 에서 직접 확인하십시오", 403);
    const now = await fetchProductDetail(id);
    if (!now.ok) return fail(`지금 상태를 확인하지 못해 보내지 않았습니다 — ${now.status ?? "-"} ${now.reason}`, 502);
    const status = now.data.statusName ?? null;
    if (listingChip(status) !== "draft") {
      invalidate("products");
      return fail(`지금 상태가 '${status ?? "모름"}'입니다 — 승인요청은 임시저장 상태에서만 보낼 수 있어 보내지 않았습니다`, 409);
    }
    const worker = await workerName();
    // 같은 상품 조회 → 승인요청 연타는 429 — 다른 쿠팡 호출과 같은 간격
    await new Promise((resolve) => setTimeout(resolve, 250));
    const r = await withApprovalLog({ action: "product-approval-request", worker, target: id, before: { statusName: status, name: listing.name } }, () => requestProductApproval(id));
    invalidate("products");
    if (!r.ok) return fail(`쿠팡이 승인요청을 받지 않았습니다 — ${r.reason}`, 502);
    const note = recordApprovalRequest(id, worker);
    const done = `승인요청을 보냈습니다 — 쿠팡 심사 뒤 승인되면 판매에 노출됩니다${note ? ` (${note})` : ""}`;
    return Response.json({ ok: true, asOf: new Date().toISOString(), done } satisfies ApprovalRes);
  } catch (error) {
    return fail(`승인요청을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
