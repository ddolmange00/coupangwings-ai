import { fetchSearchTrends, buzzOf, type BuzzRow } from "@/lib/naverApiHub";

export const dynamic = "force-dynamic";

/**
 * 키워드별 12개월 추이 + 유행 점수 — NAVER API HUB 공식 데이터랩.
 * 한 번에 100개까지(= API 최대 20회). 월 사용량은 lib/naverApiHub 가 장부로 지킨다.
 * 키워드 작업대가 현재 분기의 후보 전량을 자동 재정렬할 수 있는 상한이다.
 */
export async function POST(req: Request) {
  let body: { keywords?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const keywords = Array.isArray(body.keywords)
    ? body.keywords.filter((k): k is string => typeof k === "string" && k.trim().length > 0)
    : [];
  if (keywords.length === 0) {
    return Response.json({ ok: false, reason: "keywords 배열이 필요합니다" }, { status: 400 });
  }
  if (keywords.length > 100) {
    return Response.json(
      { ok: false, reason: `한 번에 100개까지입니다 (요청 ${keywords.length}개)` },
      { status: 400 },
    );
  }

  const trends = await fetchSearchTrends(keywords);
  if (!trends.ok) return Response.json({ ok: false, reason: trends.reason });

  // map(buzzOf) 로 넘기면 배열 index 가 두 번째 인자(now)로 들어간다 — 명시 호출로 막는다.
  const rows: BuzzRow[] = trends.data.map((series) => buzzOf(series));
  return Response.json({ ok: true, rows });
}
