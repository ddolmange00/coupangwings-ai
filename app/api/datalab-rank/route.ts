import { NextRequest } from "next/server";
import { categoryRanks, DATALAB_CATEGORIES } from "@/lib/datalabCrawl";

export const dynamic = "force-dynamic";

/**
 * 쇼핑 카테고리 인기검색어 랭킹 + 직전 대비 순위 변화.
 * 크롤 기반(일일 캐시)이라 같은 날 재요청은 네트워크를 타지 않는다.
 */
export async function GET(req: NextRequest) {
  const cid = req.nextUrl.searchParams.get("cid") ?? DATALAB_CATEGORIES[8].cid;
  const result = await categoryRanks(cid);
  if (!result.ok) return Response.json({ ok: false, reason: result.reason });
  return Response.json({ ok: true, ...result.data });
}
