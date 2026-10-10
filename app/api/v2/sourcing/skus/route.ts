import type { NextRequest } from "next/server";
import type { SkuLane, SkuListRes, SkuSort } from "@/ui/src/lib/api/contract/skus";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";
import { laneCounts, sortSkus } from "../../_lib/skuList";
import { loadSkuList } from "../../_lib/skuListLoad";

export const dynamic = "force-dynamic";

const LANES: readonly SkuLane[] = ["pass", "below", "unpriced"];
const SORTS: readonly SkuSort[] = ["unit", "rate"];

/**
 * #17 후보 SKU — 상품단위 대조(product_match)의 최신 SKU 를 한 표로 — 같은 상품으로 확인된 것(verdict=matched) +
 *   같은 상품은 없지만 판매가 예측(predicted_price>0)이 있는 것(ambiguous 등, lib/db.ts latestMatchedProducts). 저장분만(외부 호출 0 · 쓰기 0).
 * 레인 = 최소마진 이상 · 미달 · 판매가 미확인. 정렬 = 개당 순이익(기본) · 마진율.
 * 행 읽기는 _lib/skuListLoad.ts loadSkuList 한 곳(#17k 키워드별 대표 후보와 같은 행).
 */
export async function GET(req: NextRequest) {
  const lane = LANES.find((l) => l === (req.nextUrl.searchParams.get("lane") ?? "pass"));
  const sort = SORTS.find((s) => s === (req.nextUrl.searchParams.get("sort") ?? "unit"));
  if (!lane || !sort) return fail("lane 은 pass·below·unpriced, sort 는 unit·rate 중 하나여야 합니다", 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const loaded = loadSkuList(db);
    if (!loaded.ok) return fail(loaded.reason, 500);
    const { rows, excluded } = loaded;
    const latestDate = rows.reduce<string | null>((a, r) => (a === null || r.matchedDate > a ? r.matchedDate : a), null);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      lane,
      sort,
      rows: sortSkus(rows.filter((r) => r.lane === lane), sort),
      counts: laneCounts(rows),
      matchedTotal: rows.length,
      latestDate,
      excluded,
      reason: loaded.reason,
    } satisfies SkuListRes);
  } catch (error) {
    return fail(`후보 SKU 를 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
