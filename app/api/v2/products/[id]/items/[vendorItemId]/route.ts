import { NextRequest } from "next/server";
import type { ItemAction, ItemChangeRes } from "@/ui/src/lib/api/contract/products";
import { POST as legacyItem } from "@/app/api/products/item/route";
import { cachedCall } from "@/lib/coupangCache";
import { fetchProductDetail } from "@/lib/coupangOps";
import { priceGuard } from "@/lib/listingCheckStore";
import { fail, message } from "../../../../_lib/http";

export const dynamic = "force-dynamic";

const ACTIONS: readonly ItemAction[] = ["price", "quantity", "stop", "resume"];

/**
 * #39 옵션 가격·재고·판매중지·재개 — 🔴 쿠팡 쓰기. 옛 app/api/products/item POST 를 **그대로** 불러
 * approvals.log(시도 → 결과, 처리자)와 캐시 비우기를 한 벌로 유지한다. 쿠팡이 거절하면 Fail(사유 원문).
 * 2026-10-11 판매가 관문(priceGuard): 최소마진가 아래 → 409 · 원가 모름 → costUnknownAck 없으면 409("원가 모름 …").
 * 🔴 옛 화면(app/products/ItemActions.tsx)은 옛 라우트(/api/products/item)를 직접 불러 이 관문을 지나지 않는다 — 그 요청에는 상품ID 가 없다.
 */
export async function PATCH(req: NextRequest) {
  const parts = req.nextUrl.pathname.split("/");
  const vendorItemId = parts[parts.length - 1] ?? "";
  if (!/^\d{1,20}$/.test(vendorItemId)) return fail("옵션ID(vendorItemId, 숫자)가 필요합니다 — 임시저장 상품은 옵션ID 가 없어 수정할 수 없습니다", 400);
  const productId = parts[parts.indexOf("products") + 1] ?? "";
  if (!/^\d{1,20}$/.test(productId)) return fail("쿠팡 상품ID(숫자)가 필요합니다", 400);
  let body: { action?: unknown; price?: unknown; quantity?: unknown; force?: unknown; costUnknownAck?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const action = ACTIONS.find((a) => a === body.action);
  if (!action) return fail("action 은 price · quantity · stop · resume 중 하나여야 합니다", 400);
  if (action === "price" && !(typeof body.price === "number" && body.price > 0 && body.price % 10 === 0)) return fail("판매가는 10원 단위 양수여야 합니다", 400);
  if (action === "quantity" && !(typeof body.quantity === "number" && Number.isInteger(body.quantity) && body.quantity >= 0)) return fail("재고는 0 이상 정수여야 합니다", 400);
  try {
    // 판매가 관문 — 가격 점검과 같은 함수로 최소마진가를 다시 계산해, 그 아래면 쿠팡에 보내지 않는다(409).
    // 원가를 모르면 화면에서 사람이 "원가 모름 확인"을 한 요청(costUnknownAck)만 통과. 상품 조회는 상세 화면과 같은 캐시 키.
    let guardNote: string | null = null;
    if (action === "price") {
      const read = await cachedCall(`products:detail:${productId}`, () => fetchProductDetail(productId));
      const g = priceGuard({ sellerProductId: productId, vendorItemId, price: body.price as number, costUnknownAck: body.costUnknownAck === true, detail: read.data });
      if (!g.ok) return fail(g.reason, 409);
      guardNote = g.note;
      // 방금 실제로 조회했으면 가격 변경 전에 쉰다(연타 429)
      if (!read.cached) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/products/item";
    const res = await legacyItem(
      new NextRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vendorItemId, action, price: body.price, quantity: body.quantity, force: body.force === true }),
      }),
    );
    const j = (await res.json()) as { ok?: boolean; reason?: string };
    if (!j.ok) return fail(j.reason ?? `변경하지 못했습니다 — HTTP ${res.status}`, res.status >= 400 ? res.status : 502);
    return Response.json({ ok: true, asOf: new Date().toISOString(), done: `${j.reason ?? "완료"}${guardNote ? ` · ${guardNote}` : ""}` } satisfies ItemChangeRes);
  } catch (error) {
    return fail(`변경 요청을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
