import type { NextRequest } from "next/server";
import type { CostRes } from "@/ui/src/lib/api/contract/products";
import { invalidate } from "@/lib/coupangCache";
import { readCosts, writeCost } from "@/lib/costs";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #40 원가 장부(costs.json) — key = 쿠팡 상품ID(등록 라우트·손익분기 판정이 쓰는 키). app/api/costs 와 같은 검사.
 * 원가가 바뀌면 손익분기·주문 실마진이 바뀐다 — 관련 캐시를 비우고 access_log 에 남긴다(누가 원가를 바꿨나).
 */
export async function PUT(req: NextRequest) {
  const key = decodeURIComponent(req.nextUrl.pathname.split("/").pop() ?? "").trim();
  if (!key || key.length > 100) return fail("원가 키(쿠팡 상품ID)가 필요합니다", 400);
  let body: { cost?: unknown; shipping?: unknown; name?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const cost = Number(body.cost);
  const shipping = Number(body.shipping ?? 0);
  if (!Number.isFinite(cost) || cost < 0) return fail("매입가는 0 이상의 숫자여야 합니다", 400);
  if (!Number.isFinite(shipping) || shipping < 0) return fail("배송비는 0 이상의 숫자여야 합니다", 400);
  try {
    const before = readCosts()[key];
    const book = writeCost(key, { cost: Math.round(cost), shipping: Math.round(shipping), name: typeof body.name === "string" ? body.name.slice(0, 100) : before?.name });
    invalidate("orders");
    invalidate("home");
    const worker = await workerName();
    logWrite(worker, "cost-set", key, `${before ? `${before.cost}+${before.shipping}` : "(없음)"} → ${Math.round(cost)}+${Math.round(shipping)}`);
    const saved = book[key]!;
    return Response.json({ ok: true, asOf: new Date().toISOString(), key, cost: saved.cost, shipping: saved.shipping, updatedAt: saved.updatedAt } satisfies CostRes);
  } catch (error) {
    return fail(`원가를 저장하지 못했습니다 — ${message(error)}`, 500);
  }
}
