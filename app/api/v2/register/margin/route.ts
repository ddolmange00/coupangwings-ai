import type { RegisterMarginReq, RegisterMarginRes } from "@/ui/src/lib/api/contract/drafts";
import { calcMargin, minMarginPrice } from "@/lib/margin";
import { fail } from "../../_lib/http";

export const dynamic = "force-dynamic";

const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * 등록 화면의 원가·최소마진가·마진 재계산 — 판매가·구매옵션 수량을 바꾸면 부른다. 계산만 한다(외부 호출·쓰기 0).
 * 🔴 판매 한 건 원가 = 단가 × 수량 + 셀러 부담 배송비(한 건에 한 번). 수량 5개 묶음을 1개 원가로 보면 건당 적자가 가려진다(2026-09-25).
 * 식은 lib/margin.ts 하나 — 등록 준비 판정(judgeSale)·SKU 화면과 같다.
 */
export async function POST(req: Request) {
  let b: Partial<RegisterMarginReq>;
  try {
    b = (await req.json()) as Partial<RegisterMarginReq>;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  if (!positive(b.unitCost)) return fail("unitCost(단가)는 0보다 커야 합니다 — 원가 미확인이면 마진을 셀 수 없습니다", 400);
  if (!Number.isInteger(b.qty) || (b.qty as number) < 1 || (b.qty as number) > 10_000) return fail("qty(수량)는 1~10,000 정수여야 합니다", 400);
  if (!positive(b.sellPrice)) return fail("sellPrice(판매가)는 0보다 커야 합니다", 400);
  if (typeof b.shippingFee !== "number" || b.shippingFee < 0) return fail("shippingFee 는 0 이상이어야 합니다", 400);
  if (typeof b.shippingBearer !== "string") return fail("shippingBearer 가 필요합니다", 400);
  if (typeof b.minMarginRate !== "number" || b.minMarginRate < 0 || b.minMarginRate >= 1) return fail("minMarginRate 는 0~1 이어야 합니다", 400);
  const goodsCost = (b.unitCost as number) * (b.qty as number);
  const m = calcMargin({ sellPrice: b.sellPrice as number, costPrice: goodsCost, shippingFee: b.shippingFee, shippingBearer: b.shippingBearer });
  return Response.json({
    ok: true,
    asOf: new Date().toISOString(),
    goodsCost,
    shippingBorne: m.shippingBorne,
    minMarginPrice: minMarginPrice(goodsCost, b.shippingFee, b.shippingBearer, b.minMarginRate),
    margin: m.margin,
    marginRate: m.marginRate,
    breakEvenPrice: m.breakEvenPrice,
  } satisfies RegisterMarginRes);
}
