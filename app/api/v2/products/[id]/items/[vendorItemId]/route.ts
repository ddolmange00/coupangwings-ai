import { NextRequest } from "next/server";
import type { ItemAction, ItemChangeRes } from "@/ui/src/lib/api/contract/products";
import { POST as legacyItem } from "@/app/api/products/item/route";
import { fail, message } from "../../../../_lib/http";

export const dynamic = "force-dynamic";

const ACTIONS: readonly ItemAction[] = ["price", "quantity", "stop", "resume"];

/**
 * #39 옵션 가격·재고·판매중지·재개 — 🔴 쿠팡 쓰기. 옛 app/api/products/item POST 를 **그대로** 불러
 * approvals.log(시도 → 결과, 처리자)와 캐시 비우기를 한 벌로 유지한다. 쿠팡이 거절하면 Fail(사유 원문).
 */
export async function PATCH(req: NextRequest) {
  const parts = req.nextUrl.pathname.split("/");
  const vendorItemId = parts[parts.length - 1] ?? "";
  if (!/^\d{1,20}$/.test(vendorItemId)) return fail("옵션ID(vendorItemId, 숫자)가 필요합니다 — 임시저장 상품은 옵션ID 가 없어 수정할 수 없습니다", 400);
  let body: { action?: unknown; price?: unknown; quantity?: unknown; force?: unknown };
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
    return Response.json({ ok: true, asOf: new Date().toISOString(), done: j.reason ?? "완료" } satisfies ItemChangeRes);
  } catch (error) {
    return fail(`변경 요청을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
