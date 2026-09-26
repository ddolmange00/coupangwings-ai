import { NextRequest } from "next/server";
import type { SkuCompareRes } from "@/ui/src/lib/api/contract/skus";
import { productByNo } from "@/lib/db";
import { supplyDetail } from "@/lib/domeggook";
import { judgeSale } from "@/lib/margin";
import { readSettings } from "@/lib/settings";
import { minMarginRateFor } from "@/lib/sourcingPolicy";
import { fail, message } from "../../../../../_lib/http";
import { pickSkuMatches, skuSaleInputs, supplySection, type SideInput } from "../../../../../_lib/marketEvidence";
import { skuFromPath } from "../../../../../_lib/skuDetail";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * #18c 매입 방식 비교 — 같은 상품번호를 위탁(도매매)·사입(도매꾹) 두 시장에서 도매꾹 상세(supplyDetail)로 직접 읽는다(조회 2건).
 * 옛 app/api/item 을 거치지 않는다 — 그 응답에는 시장 칸별 배송 규칙(shippingRule)이 없어 묶음 원가를 못 센다(그리고 시장마다 검색 1건이 더 붙었다).
 * 판매가 = 저장된 대조의 판매가 근거(SKU 상세 #18 과 같은 입력 · lib/margin.ts judgeSale). 없으면 손익분기만.
 * 한 시장 조회가 실패하면 그 칸에 사유가 실린다(다른 칸은 그대로).
 */
export async function GET(req: NextRequest) {
  const parsed = skuFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, parsed.status);
  const { origin, no } = parsed;
  const read = async (market: "supply" | "dome"): Promise<SideInput> => {
    try {
      const got = await supplyDetail(no, market);
      return got.ok ? { ok: true, detail: got.data } : { ok: false, reason: `도매꾹 조회 실패 — ${got.reason}` };
    } catch (error) {
      return { ok: false, reason: `조회 실패 — ${message(error)}` };
    }
  };
  try {
    const [supply, dome] = await Promise.all([read("supply"), read("dome")]);
    const stored = productByNo(no);
    const picked = pickSkuMatches(stored.ok ? stored.data : [], origin);
    // 판매가만 본다(원가 없이) — 판매가 근거는 리뷰 수·표본 판매 흔적으로 정해지고 원가와 무관하다(lib/margin.ts judgeSale)
    const decision = judgeSale({ cost: null, costNote: null, shippingFee: 0, shippingBearer: "C", minMarginRate: minMarginRateFor(origin), ...skuSaleInputs(picked) });
    const res: SkuCompareRes = {
      ok: true,
      asOf: new Date().toISOString(),
      salePrice: decision.price,
      saleLabel: decision.price !== null ? decision.basisLabel : `${decision.basisLabel} — 손익분기만 비교합니다([시장가 대조] 뒤 마진이 채워집니다)`,
      supply: supplySection({
        no,
        current: origin,
        got: { supply, dome },
        salePrice: decision.price,
        outboundShippingFee: readSettings().outboundShippingFee,
        // 묶음표의 시장 개당가 = 이 판정의 판매가(판매가 근거를 둘로 나누지 않는다)
        decision,
      }),
    };
    return Response.json(res);
  } catch (error) {
    return fail(`비교표를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
