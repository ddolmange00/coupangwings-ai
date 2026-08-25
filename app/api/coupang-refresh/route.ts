import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

/**
 * 화면 단위 쿠팡 캐시 무효화 — "최신 정보 불러오기" 버튼이 부른다.
 *
 * 여기서는 **지우기만** 한다. 실제 재조회는 버튼이 이어서 부르는 `router.refresh()`로
 * 서버 컴포넌트가 다시 렌더될 때 일어난다(캐시가 비었으니 실호출).
 *
 * 🔴 소싱 파이프라인(/api/refresh)과는 별개다 — 저쪽은 시장 데이터 수집, 이쪽은 쿠팡 조회 캐시.
 */
const SCOPES = ["home", "diag", "orders", "cs", "products", "profit", "tax"] as const;

export async function POST(req: NextRequest) {
  const scope = req.nextUrl.searchParams.get("scope")?.trim();
  if (!scope) {
    return Response.json({ ok: false, reason: "scope 가 필요합니다" }, { status: 400 });
  }
  if (!(SCOPES as readonly string[]).includes(scope)) {
    // 오타로 아무것도 안 지워지고 "갱신됐다"고 보이는 것을 막는다
    return Response.json(
      { ok: false, reason: `알 수 없는 scope '${scope}' — ${SCOPES.join(", ")} 중 하나여야 합니다` },
      { status: 400 },
    );
  }

  const cleared = invalidate(scope);
  return Response.json({
    ok: true,
    scope,
    cleared,
    reason: cleared > 0 ? `${cleared}건 비웠습니다 — 다시 조회합니다` : "비울 캐시가 없어 바로 조회합니다",
  });
}
