import { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { resolveProducts, type ResolveProductsDeps } from "@/lib/productResolve";
import { searchSupply } from "@/lib/domeggook";

export const dynamic = "force-dynamic";

/**
 * 키워드 하나의 **상품 후보 목록**. 조건 화면과 상품 화면이 같이 쓴다.
 *
 * 🔴 목록은 시장·해외를 조회하지 않는다(상세 몫이다). 도매 매물 + 추천 판매가만이라
 *    실측 2초 안에 끝난다 — 조건을 움직일 때마다 다시 부르는 화면이 성립하는 이유다.
 */
export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim() ?? "";
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  }
  const minMarginRate = Number(req.nextUrl.searchParams.get("minMarginRate") ?? "");
  const percentile = Number(req.nextUrl.searchParams.get("sellPricePercentile") ?? "");
  // 사입(도매꾹) 최소마진 — 없으면 위탁 값(minMarginRate)을 따른다(resolveProducts 계약).
  const domeRaw = req.nextUrl.searchParams.get("minMarginRateDome");
  const minMarginRateDome = domeRaw == null ? undefined : Number(domeRaw);
  if (minMarginRateDome !== undefined && !Number.isFinite(minMarginRateDome)) {
    return Response.json({ ok: false, reason: `minMarginRateDome 이 숫자가 아닙니다 — ${domeRaw}` }, { status: 400 });
  }

  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const deps: ResolveProductsDeps = {
      searchSupply: async (kw, market, size) => {
        const r = await searchSupply(kw, market, size);
        if (!r.ok) return r;
        return {
          ok: true,
          data: {
            totalCount: r.data.totalCount,
            items: r.data.items.map((i) => ({
              no: String(i.no),
              title: i.title,
              price: i.price,
              moq: i.unitQty ?? null,
              shipFee: i.shippingFee ?? null,
              shipBearer: i.shippingBearer ?? null,
              url: i.url ?? null,
            })),
          },
        };
      },
      // 목록에서는 부르지 않는 것들 — 계약을 채우되 호출되면 사유를 남긴다.
      searchMarket: async () => ({ ok: false, reason: "목록 단계에서는 시장을 조회하지 않습니다" }),
      fetchOffers: async () => ({ ok: false, reason: "목록 단계에서는 판매처를 조회하지 않습니다" }),
      searchOverseas: async () => ({ ok: false, reason: "목록 단계에서는 해외를 조회하지 않습니다" }),
      now: () => new Date(),
    };

    const result = await resolveProducts(
      db,
      {
        keyword,
        // 🔴 마진 하한을 0 으로 받으면 조건을 움직일 때마다 추천가가 흔들린다.
        //    조건 화면은 한 번 뽑아 두고 조건만 갈아 끼우므로 여기서는 넓게 잡는다.
        minMarginRate: Number.isFinite(minMarginRate) ? minMarginRate : 0,
        minMarginRateDome,
        sellPricePercentile: Number.isFinite(percentile) ? percentile : undefined,
        limit: 30,
      },
      deps,
    );
    if (!result.ok) return Response.json({ ok: false, reason: result.reason }, { status: 200 });
    return Response.json({ ok: true, keyword, rows: result.data });
  } catch (error) {
    return Response.json(
      { ok: false, reason: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  } finally {
    db.close();
  }
}
