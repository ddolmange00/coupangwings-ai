import type { NextRequest } from "next/server";
import type { InvalidateRes } from "@/ui/src/lib/api/contract/today";
import { invalidate } from "@/lib/coupangCache";
import { fail } from "../../_lib/http";

export const dynamic = "force-dynamic";

/** app/api/coupang-refresh/route.ts 와 같은 scope 목록 — 오타로 아무것도 안 지워지고 "갱신됐다"고 보이는 것을 막는다 */
const SCOPES = ["home", "orders", "cs", "products", "profit", "tax"] as const;

/**
 * #6 화면 단위 쿠팡 캐시 비우기(메모리 쓰기) — [새로고침]이 부르고 이어서 그 화면의 GET 을 다시 부른다.
 */
export async function POST(req: NextRequest) {
  const scope = req.nextUrl.searchParams.get("scope")?.trim() ?? "";
  if (!(SCOPES as readonly string[]).includes(scope)) return fail(`알 수 없는 scope '${scope}' — ${SCOPES.join(", ")} 중 하나`, 400);
  const cleared = invalidate(scope);
  return Response.json({ ok: true, asOf: new Date().toISOString(), scope, cleared } satisfies InvalidateRes);
}
