import { NextRequest } from "next/server";
import { isSourcePlatform } from "@/lib/multiSource";
import { sourceProductSnapshot } from "@/lib/multiSourceCache";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim() ?? "";
  const platform = req.nextUrl.searchParams.get("platform")?.trim() ?? "";
  const itemId = req.nextUrl.searchParams.get("id")?.trim() ?? "";

  if (!keyword || !isSourcePlatform(platform) || !itemId) {
    return Response.json(
      { ok: false, reason: "keyword·platform·id가 필요합니다" },
      { status: 400 },
    );
  }

  const snapshot = sourceProductSnapshot({ keyword, platform, itemId });
  if (!snapshot) {
    return Response.json(
      { ok: false, reason: "상품 스냅샷을 찾지 못했습니다. 상품 모니터를 다시 조회해 주십시오." },
      { status: 404 },
    );
  }

  return Response.json({ ok: true, snapshot });
}
