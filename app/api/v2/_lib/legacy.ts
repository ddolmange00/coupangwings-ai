import { NextRequest } from "next/server";
import { fail } from "./http";

/**
 * 옛 쓰기 라우트를 **그대로** 부르고 {ok, reason} 응답을 v2 모양(ActRes / Fail)으로 옮긴다.
 * 🔴 쿠팡 쓰기의 게이트·approvals.log·캐시 비우기는 옛 라우트에만 있다 — 두 벌로 갈라지지 않게 v2 는 부르기만 한다.
 */
export async function forwardPost(
  handler: (req: NextRequest) => Promise<Response>,
  from: NextRequest,
  pathname: string,
  body: unknown,
): Promise<Response> {
  const url = new URL(from.nextUrl.toString());
  url.pathname = pathname;
  url.search = "";
  const res = await handler(new NextRequest(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const j = (await res.json()) as { ok?: boolean; reason?: string };
  if (!j.ok) return fail(j.reason ?? `실패 — HTTP ${res.status}`, res.status >= 400 ? res.status : 502);
  return Response.json({ ok: true, asOf: new Date().toISOString(), done: j.reason ?? "완료" });
}
