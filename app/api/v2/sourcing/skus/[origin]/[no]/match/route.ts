import { NextRequest } from "next/server";
import type { SkuMatchRes } from "@/ui/src/lib/api/contract/skus";
import { POST as legacyMatch } from "@/app/api/product-match/route";
import { fail, logWrite, message, workerName } from "../../../../../_lib/http";
import { skuFromPath } from "../../../../../_lib/skuDetail";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * #19 시장가 대조 — 옛 app/api/product-match 를 그대로(시장가 체인 검색 → 같은 상품 판정 → product_match 저장).
 * 🔴 상품명·원가·배송은 옛 라우트가 도매꾹 상세에서 직접 읽어 lib/margin.ts purchaseCost 로 확정한다 —
 *    여기서는 상품번호·시장·키워드만 넘긴다(원가 출처를 호출자가 주장하지 않는다 · 상세 조회도 한 번만).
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
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/product-match";
    url.search = "";
    const res = await legacyMatch(
      new NextRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // keyword 가 비면 옛 라우트가 상세 원제목을 대조 기준어로 쓴다
        body: JSON.stringify({ no, market: origin, ...(keyword ? { keyword } : {}) }),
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
