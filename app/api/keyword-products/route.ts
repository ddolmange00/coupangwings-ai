import { NextRequest } from "next/server";
import { keywordProducts } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * 키워드 → 그 키워드의 상품들(저장된 매칭 결과).
 * 가지치기 드릴다운에서 행을 펼칠 때 호출한다 — 400행을 미리 전부 싣지 않기 위해서다.
 */
export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  }
  const r = keywordProducts(keyword);
  if (!r.ok) return Response.json({ ok: false, reason: r.reason });
  return Response.json({ ok: true, keyword, products: r.data });
}
