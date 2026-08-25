import { googleTrendsKR } from "@/lib/googleTrends";

export const dynamic = "force-dynamic";

/** 실시간 급상승 검색어(한국) — 30분 서버 캐시라 부담 없이 부른다. */
export async function GET() {
  const result = await googleTrendsKR();
  if (!result.ok) return Response.json({ ok: false, reason: result.reason });
  return Response.json({ ok: true, items: result.data });
}
