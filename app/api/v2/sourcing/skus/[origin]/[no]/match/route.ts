import { NextRequest } from "next/server";
import type { SkuMatchRes } from "@/ui/src/lib/api/contract/skus";
import { GET as legacyItem } from "@/app/api/item/route";
import { POST as legacyMatch } from "@/app/api/product-match/route";
import { fail, logWrite, message, workerName } from "../../../../../_lib/http";
import { skuFromPath } from "../../../../../_lib/skuDetail";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * #19 시장가 대조 — 옛 app/api/product-match 를 그대로(시장가 체인 검색 → 같은 상품 판정 → product_match 저장).
 * 상품명·매입가·배송은 도매꾹 상세에서 다시 읽어 넘긴다(화면이 들고 있는 값을 믿지 않는다).
 */
export async function POST(req: NextRequest) {
  const parsed = skuFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, parsed.status);
  const { origin, no } = parsed;
  let keyword = "";
  try {
    const b = (await req.json().catch(() => ({}))) as { keyword?: unknown };
    keyword = typeof b.keyword === "string" ? b.keyword.trim().slice(0, 100) : "";
  } catch {
    keyword = "";
  }
  try {
    const itemUrl = new URL(req.nextUrl.toString());
    itemUrl.pathname = "/api/item";
    itemUrl.search = new URLSearchParams({ no, market: origin }).toString();
    const it = (await (await legacyItem(new NextRequest(itemUrl))).json()) as { ok: boolean; reason?: string; name?: string; cost?: number; shippingFee?: number; shippingBearer?: string };
    if (!it.ok) return fail(it.reason ?? "도매꾹 조회 실패", 502);
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/product-match";
    url.search = "";
    const res = await legacyMatch(
      new NextRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ no, name: it.name, keyword: keyword || it.name, market: origin, cost: it.cost, shippingFee: it.shippingFee, shippingBearer: it.shippingBearer }),
      }),
    );
    const j = (await res.json()) as { ok: boolean; reason?: string; verdict?: "matched" | "ambiguous" | "no_match"; market_name?: string | null; market_price?: number | null; similarity?: number | null; verdict_note?: string | null; persisted?: boolean; persistWarning?: string };
    logWrite(await workerName(), "sku-match", `${origin}:${no}`, j.ok ? (j.verdict ?? null) : `실패 — ${j.reason ?? ""}`);
    if (!j.ok || !j.verdict) return fail(j.reason ?? "시장가 대조 실패", 502);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      verdict: j.verdict,
      marketTitle: j.market_name ?? null,
      marketPrice: j.market_price ?? null,
      similarity: j.similarity ?? null,
      note: j.verdict_note ?? null,
      persisted: j.persisted === true,
      persistWarning: j.persistWarning ?? null,
    } satisfies SkuMatchRes);
  } catch (error) {
    return fail(`시장가 대조를 하지 못했습니다 — ${message(error)}`, 500);
  }
}
