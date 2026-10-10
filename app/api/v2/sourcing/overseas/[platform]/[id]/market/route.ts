import { NextRequest } from "next/server";
import type { OverseasSkuRes } from "@/ui/src/lib/api/contract/skus";
import { POST as legacyMultiSource } from "@/app/api/multi-source/route";
import type { MultiSourcePayload } from "@/lib/multiSource";
import { sourceProductSnapshot } from "@/lib/multiSourceCache";
import { fail, message } from "../../../../../_lib/http";
import { overseasFromPath, overseasSkuOf } from "../../../../../_lib/skuCompare";
import { overseasAssessOptions } from "../../../../../_lib/overseasOptions";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * #18b 국내 시세 조회 — 옛 multi-source(market 모드: 네이버·쿠팡, 6시간 캐시·같은 요청 합류)를 그대로 부르고 상세를 다시 만든다.
 * refresh=1 이면 캐시를 건너뛴다.
 */
export async function POST(req: NextRequest) {
  const p = overseasFromPath(req.nextUrl.pathname);
  if (!p.ok) return fail(p.reason, 400);
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim().slice(0, 100) ?? "";
  if (!keyword) return fail("발견 키워드가 필요합니다", 400);
  try {
    const snap = sourceProductSnapshot({ keyword, platform: p.platform, itemId: p.id });
    if (!snap) return fail(`상품 스냅샷을 찾지 못했습니다 — "${keyword}" 로 다시 조회하십시오`, 404);
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/multi-source";
    url.search = "";
    const res = await legacyMultiSource(
      new NextRequest(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keyword, mode: "market", refresh: req.nextUrl.searchParams.get("refresh") === "1" }) }),
    );
    const j = (await res.json()) as MultiSourcePayload | { ok: false; reason: string };
    if (!("items" in j)) return fail(j.reason ?? `국내 시세 조회 실패 — HTTP ${res.status}`, 502);
    if (!j.ok) return fail(`국내 시세 조회 실패 — ${j.attempts.filter((a) => !a.ok).map((a) => `${a.platform}: ${a.reason}`).join(" · ") || "상품을 못 받았습니다"}`, 502);
    return Response.json({ ok: true, asOf: new Date().toISOString(), sku: overseasSkuOf(keyword, snap, j, await overseasAssessOptions(keyword, req.nextUrl.searchParams, true)) } satisfies OverseasSkuRes);
  } catch (error) {
    return fail(`국내 시세 조회에 실패했습니다 — ${message(error)}`, 500);
  }
}
