import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { withApprovalLog } from "@/lib/approvalsLog";
import { invalidate } from "@/lib/coupangCache";
import { changeItemPrice, changeItemQuantity, fetchProductDetail, resumeItemSale, stopItemSale } from "@/lib/coupangOps";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";

export const dynamic = "force-dynamic";

/** 옵션 목록 — 가격·재고·판매상태 변경의 키(vendorItemId)를 화면이 여기서 받는다. */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("sellerProductId")?.trim();
  if (!id) return Response.json({ ok: false, reason: "sellerProductId 가 필요합니다" }, { status: 400 });
  const r = await fetchProductDetail(id);
  if (!r.ok) return Response.json({ ok: false, reason: r.reason });
  return Response.json({
    ok: true,
    statusName: r.data.statusName ?? null,
    items: (r.data.items ?? []).map((it) => ({
      vendorItemId: it.vendorItemId ?? null,
      itemName: it.itemName ?? "",
      salePrice: it.salePrice ?? null,
      maximumBuyCount: it.maximumBuyCount ?? null,
      modelNo: it.modelNo ?? null,
    })),
  });
}

/**
 * 옵션 단위 변경 — 가격 · 재고 · 판매중지 · 판매재개.
 * 🔴 실계정 상태 변경이다. 화면 확인 다이얼로그를 통과한 요청만 온다(예전 stop-sale 라우트의 규율 그대로).
 *    이 라우트가 stop-sale 을 대체한다 — 경로가 확인되지 않아 막아 두던 자리를 공식 문서 경로로 채웠다(2026-09-05).
 */
export async function POST(req: NextRequest) {
  let body: { vendorItemId?: number | string; action?: string; price?: number; quantity?: number; force?: boolean };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const id = body.vendorItemId;
  if (!id) return Response.json({ ok: false, reason: "vendorItemId 가 필요합니다" }, { status: 400 });
  const action = body.action;
  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);
  let r: { ok: boolean; reason?: string };
  let done: string;
  if (action === "price") {
    const price = Number(body.price);
    r = await withApprovalLog({ action: "item-price", worker, target: id, before: { price, force: Boolean(body.force) } }, () =>
      changeItemPrice(id, price, Boolean(body.force)),
    );
    done = `판매가를 ${price.toLocaleString("ko-KR")}원으로 바꿨습니다`;
  } else if (action === "quantity") {
    const quantity = Number(body.quantity);
    r = await withApprovalLog({ action: "item-quantity", worker, target: id, before: { quantity } }, () => changeItemQuantity(id, quantity));
    done = `재고를 ${quantity}개로 바꿨습니다`;
  } else if (action === "stop") {
    r = await withApprovalLog({ action: "item-stop", worker, target: id }, () => stopItemSale(id));
    done = "판매를 중지했습니다";
  } else if (action === "resume") {
    r = await withApprovalLog({ action: "item-resume", worker, target: id }, () => resumeItemSale(id));
    done = "판매를 재개했습니다";
  } else {
    return Response.json({ ok: false, reason: "action 은 price | quantity | stop | resume 여야 합니다" }, { status: 400 });
  }
  if (!r.ok) return Response.json({ ok: false, reason: `실행 실패 — ${r.reason}` });
  invalidate("products");
  invalidate("home");
  return Response.json({ ok: true, reason: done });
}
