import type { NextRequest } from "next/server";
import type { OverseasSkuRes } from "@/ui/src/lib/api/contract/skus";
import { readSourceCache, sourceCacheKey, sourceProductSnapshot } from "@/lib/multiSourceCache";
import { fail, message } from "../../../../_lib/http";
import { overseasFromPath, overseasSkuOf } from "../../../../_lib/skuCompare";
import { overseasAssessOptions } from "../../../../_lib/overseasOptions";

export const dynamic = "force-dynamic";

/**
 * #18b 해외 SKU 상세 — 읽기만(외부 호출 0): 저장된 상품 스냅샷 + 저장된 국내 시세(있으면 사업성 계산).
 * 국내 시세가 없으면 opportunity null — 화면의 [국내 시세 조회](POST …/market)로 채운다.
 */
export async function GET(req: NextRequest) {
  const p = overseasFromPath(req.nextUrl.pathname);
  if (!p.ok) return fail(p.reason, 400);
  // 발견 키워드 — 스냅샷이 키워드 단위로 저장된다(같은 상품도 키워드마다)
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim().slice(0, 100) ?? "";
  if (!keyword) return fail("발견 키워드가 없어 상품 스냅샷을 찾을 수 없습니다 — 키워드 화면의 SKU 후보에서 다시 여십시오", 400);
  try {
    const snap = sourceProductSnapshot({ keyword, platform: p.platform, itemId: p.id });
    if (!snap) return fail(`상품 스냅샷을 찾지 못했습니다 — "${keyword}" 로 다시 조회하면 새 스냅샷이 저장됩니다`, 404);
    const market = readSourceCache(sourceCacheKey({ keyword, overseasKeyword: keyword, mode: "market" }));
    return Response.json({ ok: true, asOf: new Date().toISOString(), sku: overseasSkuOf(keyword, snap, market?.ok ? market : null, await overseasAssessOptions(keyword, req.nextUrl.searchParams, false)) } satisfies OverseasSkuRes);
  } catch (error) {
    return fail(`해외 SKU 를 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
