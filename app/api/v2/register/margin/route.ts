import type { RegisterMarginLine, RegisterMarginReq, RegisterMarginRes } from "@/ui/src/lib/api/contract/drafts";
import { calcMargin, minMarginPrice, MAX_FEE_CHOICE } from "@/lib/margin";
import { resolveCategoryFee } from "@/lib/fees";
import { shippingCostForSale } from "@/lib/supplyCompare";
import { fail } from "../../_lib/http";

export const dynamic = "force-dynamic";

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const MAX_LINES = 200;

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
  if (!Number.isInteger(b.qty) || (b.qty as number) < 1 || (b.qty as number) > 10_000) return fail("qty(수량)는 1~10,000 정수여야 합니다", 400);
  if (typeof b.shippingFee !== "number" || !Number.isFinite(b.shippingFee) || b.shippingFee < 0) return fail("shippingFee 는 유한한 0 이상이어야 합니다", 400);
  if (typeof b.shippingBearer !== "string") return fail("shippingBearer 가 필요합니다", 400);
  if (typeof b.minMarginRate !== "number" || b.minMarginRate < 0 || b.minMarginRate >= 1) return fail("minMarginRate 는 0~1 이어야 합니다", 400);
  // 옵션 상품은 옵션마다 한 줄(단가 = 기본 공급가 + 옵션 추가금) — 쿠팡 한 상품 아이템 최대 200개와 같은 상한
  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > MAX_LINES) return fail(`lines 는 1~${MAX_LINES}줄 배열이어야 합니다`, 400);
  for (const [i, l] of b.lines.entries()) {
    if (!positive(l?.unitCost)) return fail(`lines[${i}].unitCost(단가)는 0보다 커야 합니다 — 원가 미확인이면 마진을 셀 수 없습니다`, 400);
    if (!positive(l.sellPrice)) return fail(`lines[${i}].sellPrice(판매가)는 0보다 커야 합니다`, 400);
  }
  const qty = b.qty as number;
  let shippingFee = b.shippingFee;
  let shippingBearer = b.shippingBearer;
  if (b.shippingBasis !== undefined) {
    const s = b.shippingBasis;
    if (!s || !["supply", "dome"].includes(s.market) || !["P", "S", "C"].includes(s.supplierBearer) || !Number.isFinite(s.supplierFee) || s.supplierFee < 0 || !Number.isInteger(s.domeMoq) || s.domeMoq < 0 || !Number.isInteger(s.outboundShippingFee) || s.outboundShippingFee < 0) return fail("배송비 계산 입력이 올바르지 않습니다", 400);
    const shipping = shippingCostForSale({ shippingFee: s.supplierFee, shippingBearer: s.supplierBearer, shippingRule: s.rule, domeMoq: s.domeMoq }, s.market, s.outboundShippingFee, qty);
    if (!shipping.ok || !Number.isFinite(shipping.fee)) return fail(shipping.ok ? "배송비 계산 결과가 올바르지 않습니다" : shipping.reason, 400);
    shippingFee = shipping.fee;
    shippingBearer = shipping.bearer;
  }
  const minMarginRate = b.minMarginRate;
  // 판매수수료 — 등록 카테고리 경로(상품 단위)가 오면 그 요율, 아니면 초안이 쓴 요율, 둘 다 없으면 상한(옛 화면). 초안 판정과 같은 요율로 본다.
  const path = Array.isArray(b.categoryPath) ? b.categoryPath.filter((s): s is string => typeof s === "string" && s.trim() !== "").slice(0, 8) : [];
  const fee = path.length
    ? resolveCategoryFee({ coupangPath: path, productLevel: true, coupangWhy: "등록 카테고리" })
    : typeof b.categoryFeeRate === "number" && Number.isFinite(b.categoryFeeRate) && b.categoryFeeRate >= 0 && b.categoryFeeRate < 1
      ? { ...MAX_FEE_CHOICE, rate: b.categoryFeeRate, label: "초안 판정 요율" }
      : MAX_FEE_CHOICE;
  const lines: RegisterMarginLine[] = b.lines.map((l) => {
    const goodsCost = l.unitCost * qty;
    const m = calcMargin({ sellPrice: l.sellPrice, costPrice: goodsCost, shippingFee, shippingBearer, categoryFeeRate: fee.rate });
    return {
      goodsCost,
      shippingBorne: m.shippingBorne,
      minMarginPrice: minMarginPrice(goodsCost, shippingFee, shippingBearer, minMarginRate, fee.rate),
      margin: m.margin,
      marginRate: m.marginRate,
      breakEvenPrice: m.breakEvenPrice,
    };
  });
  return Response.json({ ok: true, asOf: new Date().toISOString(), lines, fee: { rate: fee.rate, label: fee.label } } satisfies RegisterMarginRes);
}
