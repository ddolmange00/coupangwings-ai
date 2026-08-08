import { NextRequest } from "next/server";
import { readCosts, writeCost } from "@/lib/costs";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ ok: true, costs: readCosts() });
}

export async function POST(req: NextRequest) {
  let body: { key?: string; cost?: unknown; shipping?: unknown; name?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const key = body.key?.trim();
  if (!key) return Response.json({ ok: false, reason: "key 가 필요합니다" }, { status: 400 });

  const cost = Number(body.cost);
  const shipping = Number(body.shipping ?? 0);
  if (!Number.isFinite(cost) || cost < 0) {
    return Response.json({ ok: false, reason: "매입가는 0 이상의 숫자여야 합니다" }, { status: 400 });
  }
  if (!Number.isFinite(shipping) || shipping < 0) {
    return Response.json({ ok: false, reason: "배송비는 0 이상의 숫자여야 합니다" }, { status: 400 });
  }

  try {
    writeCost(key, { cost: Math.round(cost), shipping: Math.round(shipping), name: body.name });
    // 수익 표시가 바뀌므로 관련 화면 캐시를 비운다
    invalidate("orders");
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json(
      { ok: false, reason: `저장 실패 — ${e instanceof Error ? e.message : String(e)}` },
      { status: 500 },
    );
  }
}
