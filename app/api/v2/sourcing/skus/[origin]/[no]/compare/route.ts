import { NextRequest } from "next/server";
import type { SkuCompareRes } from "@/ui/src/lib/api/contract/skus";
import { GET as legacyItem } from "@/app/api/item/route";
import { productByNo } from "@/lib/db";
import { fail, message } from "../../../../../_lib/http";
import { compareRowOf, type LegacyItem } from "../../../../../_lib/skuCompare";
import { skuFromPath } from "../../../../../_lib/skuDetail";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * #18c 매입 방식 비교 — 같은 상품번호를 위탁(도매매)·사입(도매꾹) 두 시장에서 옛 app/api/item 으로 읽고 같은 판매가에 비춘다.
 * 판매가 = 저장된 같은 상품 대조가(시장 무관). 없으면 손익분기만. 해외는 #20(상품명 기준, 버튼)으로 따로.
 */
export async function GET(req: NextRequest) {
  const parsed = skuFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, parsed.status);
  const { origin, no } = parsed;
  const read = async (market: "supply" | "dome"): Promise<LegacyItem | { error: string }> => {
    try {
      const url = new URL(req.nextUrl.toString());
      url.pathname = "/api/item";
      url.search = new URLSearchParams({ no, market }).toString();
      return (await (await legacyItem(new NextRequest(url))).json()) as LegacyItem;
    } catch (error) {
      return { error: `조회 실패 — ${message(error)}` };
    }
  };
  try {
    const [supply, dome] = await Promise.all([read("supply"), read("dome")]);
    const stored = productByNo(no);
    const same = (stored.ok ? stored.data : []).find((m) => m.verdict === "matched" && (m.market_price ?? 0) > 0) ?? null;
    const salePrice = same?.market_price ?? null;
    const res: SkuCompareRes = {
      ok: true,
      asOf: new Date().toISOString(),
      salePrice,
      saleLabel: same ? `같은 상품 대조가 · ${same.market_source ?? "시장"} ${same.market_name ?? ""}`.trim() : "판매가 근거 없음 — 손익분기만 비교합니다([시장가 대조] 뒤 마진이 채워집니다)",
      rows: [compareRowOf("supply", origin === "supply", supply, salePrice), compareRowOf("dome", origin === "dome", dome, salePrice)],
    };
    return Response.json(res);
  } catch (error) {
    return fail(`비교표를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
