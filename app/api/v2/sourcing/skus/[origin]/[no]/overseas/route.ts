import { NextRequest } from "next/server";
import type { OverseasAltRes } from "@/ui/src/lib/api/contract/skus";
import { GET as legacyGlobal } from "@/app/api/global-sourcing/route";
import { PRODUCT_MARGIN_POLICY } from "@/lib/sourcingPolicy";
import { fail, message } from "../../../../../_lib/http";
import { altRowOf, type GlobalAltRaw } from "../../../../../_lib/skuCompare";
import { skuFromPath } from "../../../../../_lib/skuDetail";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * #20 해외 교차 확인 — 옛 global-sourcing(Exa · 상품명 기준 · 1일 캐시)을 그대로 부르고 같은 판매가에 수입원가를 비춘다.
 * 🔴 참고 채널이다 — 원가로 쓰지 않는다. 키가 없거나 실패하면 사유 원문(빈 배열로 삼키지 않는다). 유료 호출이라 버튼으로만.
 */
export async function POST(req: NextRequest) {
  const parsed = skuFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, parsed.status);
  let body: { name?: unknown; salePrice?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
  if (!name) return fail("검색할 상품명이 필요합니다", 400);
  const salePrice = typeof body.salePrice === "number" && body.salePrice > 0 ? Math.round(body.salePrice) : null;
  try {
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/global-sourcing";
    url.search = new URLSearchParams({ name }).toString();
    const j = (await (await legacyGlobal(new NextRequest(url))).json()) as {
      ok: boolean;
      reason?: string;
      query?: string;
      translated?: boolean;
      translateNote?: string | null;
      items?: GlobalAltRaw[];
      fxReason?: string | null;
      importRatesReady?: boolean;
      cached?: boolean;
    };
    if (!j.ok) return fail(j.reason ?? "해외 검색에 실패했습니다", 502);
    const res: OverseasAltRes = {
      ok: true,
      asOf: new Date().toISOString(),
      query: j.query ?? name,
      translated: Boolean(j.translated),
      translateNote: j.translateNote ?? null,
      items: (j.items ?? []).map((it) => altRowOf(it, salePrice)),
      minMarginRate: PRODUCT_MARGIN_POLICY.minimumOverseas,
      salePrice,
      fxReason: j.fxReason ?? null,
      importRatesReady: Boolean(j.importRatesReady),
      cached: Boolean(j.cached),
    };
    return Response.json(res);
  } catch (error) {
    return fail(`해외 교차 확인에 실패했습니다 — ${message(error)}`, 500);
  }
}
