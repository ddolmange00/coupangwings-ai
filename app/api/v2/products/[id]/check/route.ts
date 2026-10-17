import type { NextRequest } from "next/server";
import type { CheckRes } from "@/ui/src/lib/api/contract/products";
import { cachedCall } from "@/lib/coupangCache";
import { fetchItemInventory, fetchProductDetail, fetchProductHistories } from "@/lib/coupangOps";
import { env } from "@/lib/env";
import { assembleCheck, mergeLive, readLive, withCheckInputs } from "@/lib/listingCheckStore";
import { activeListings } from "@/lib/listings";
import { fail, message } from "../../../_lib/http";
import { productIdFromPath } from "../../../_lib/products";

export const dynamic = "force-dynamic";

/**
 * #41c 한 상품의 등록 상태(이력·반려 사유)·가격 점검. 쿠팡은 캐시 경유(상세 화면 #38 과 같은 상품 조회 키) — 이력은 반려·대기·모름일 때만.
 * 🔴 저장하지 않는다(GET 부작용 0). 쿠팡을 못 읽으면 저장된 마지막 점검으로 답하고 live=false + 사유.
 */
export async function GET(req: NextRequest) {
  const id = productIdFromPath(req.nextUrl.pathname);
  if (!id) return fail("쿠팡 상품ID(숫자)가 필요합니다", 400);
  try {
    const listing = activeListings().find((l) => l.coupang_product_id === id);
    if (!listing) {
      return Response.json({ ok: true, asOf: new Date().toISOString(), check: null, reason: "이 앱으로 등록한 상품이 아니라 등록 상태·가격 점검을 하지 않습니다(원가·등록 근거가 없습니다)", live: false } satisfies CheckRes);
    }
    const live = env().COUPANG_VENDOR_ID
      ? await readLive(id, {
          detail: (x) => cachedCall(`products:detail:${x}`, () => fetchProductDetail(x)),
          histories: (x) => cachedCall(`products:histories:${x}`, () => fetchProductHistories(x)),
          // 옵션 판매중/중지·재고 — 같은 상품 페이지(Chrome)는 상세 화면에서 읽지 않는다(느림 — 목록 점검이 저장한 값을 쓴다)
          inventory: (v) => cachedCall(`products:inventory:${v}`, () => fetchItemInventory(v)),
        })
      : null;
    return withCheckInputs((inputs) => {
      const prev = inputs.stored.get(id) ?? null;
      const merged = live ? mergeLive(prev, id, live, inputs.now) : prev;
      const ok = Boolean(live && !live.error);
      const check = assembleCheck(listing, inputs, ok ? merged : prev);
      return Response.json({
        ok: true,
        asOf: new Date().toISOString(),
        check,
        reason: live === null ? "쿠팡 업체코드가 없어 저장된 마지막 점검으로 보여줍니다" : live.error ? `${live.error} — 저장된 마지막 점검으로 보여줍니다` : live.historyError,
        live: ok,
      } satisfies CheckRes);
    });
  } catch (error) {
    return fail(`등록 상태를 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
