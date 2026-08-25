import { googleTrendsKR } from "@/lib/googleTrends";
import { classifyKeywords } from "@/lib/llm";

export const dynamic = "force-dynamic";

/** 상품성 판정 결과 캐시 — 구글 트렌드 자체가 30분 캐시라 같은 주기로만 판정한다. */
const CLASSIFY_TTL_MS = 30 * 60 * 1000;
let classifyCache: { at: number; verdicts: Map<string, boolean> } | null = null;

/**
 * 실시간 급상승 검색어(한국) — 30분 서버 캐시라 부담 없이 부른다.
 *
 * 🔴 소싱 무관 검색어 필터(대표님 2026-08-26 "소싱 관련된 것만") — 급상승어는
 *    연예·뉴스가 대부분이라 LLM(로컬 우선)으로 상품성만 남긴다. LLM 이 없으면
 *    거르지 못한 채로 내보내되 filtered=false 로 정직하게 알린다(조용한 척 금지).
 */
export async function GET() {
  const result = await googleTrendsKR();
  if (!result.ok) return Response.json({ ok: false, reason: result.reason });

  let filtered = false;
  let hidden = 0;
  let items = result.data;
  try {
    const now = Date.now();
    if (!classifyCache || now - classifyCache.at > CLASSIFY_TTL_MS) {
      const res = await classifyKeywords(items.map((t) => t.keyword));
      classifyCache = {
        at: now,
        // 상품이면서 소싱 검색어로도 적합한 것만 통과(아반떼·복숭아 류 차단)
        verdicts: new Map(res.items.map((x) => [x.keyword, x.isProduct && x.sourcingFit])),
      };
    }
    const verdicts = classifyCache.verdicts;
    const kept = items.filter((t) => verdicts.get(t.keyword) !== false);
    hidden = items.length - kept.length;
    items = kept;
    filtered = true;
  } catch {
    // LLM 불가 — 필터 없이 내보내고 filtered=false 로 알린다
  }
  return Response.json({ ok: true, items, filtered, hidden });
}
