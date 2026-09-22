import { judge } from "@/lib/legalGate";
import { loadCoupangCategoryTree } from "@/lib/sourcingCategoryTree";
import { buildCuratedTree, CURATED_MARKETS } from "@/lib/sourcingSeeds";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 수집 시장 화면(FocusPicker)용 — 16개 큐레이션 시장 전부의 상위 > 중위 > 하위 트리, 제외 목록,
 * 보정 목록(규칙표에 걸렸지만 ignoreRules·keep 으로 남긴 하위 — 넘긴 규칙과 사유).
 *
 * 켜고 끄는 것은 시장 라벨 단위(settings.sourcingFocus, 정확 일치)이고, 트리는 수집기
 * (lib/sourcingCollector.ts runSourcingCollection)와 같은 buildCuratedTree 로 만든다 —
 * 화면이 보여 주는 하위·제외·보정이 곧 수집 범위다. 꺼진 시장도 구조를 보여 주려고 전부 해석한다.
 */
export async function GET() {
  try {
    const { tree, note } = await loadCoupangCategoryTree();
    const curated = buildCuratedTree(tree, CURATED_MARKETS, judge);
    return Response.json({
      ok: true,
      markets: curated.markets,
      excluded: curated.excluded,
      corrections: curated.corrections,
      seedsTotal: curated.seeds.length,
      note,
    });
  } catch (error) {
    return Response.json({
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
