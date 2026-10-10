import { shippingCostForSale } from "@/lib/supplyCompare";
import { readSettings } from "@/lib/settings";
import { NextRequest } from "next/server";
import { supplyDetail, searchSupply, isUsableModel, type Market } from "@/lib/domeggook";
import { calcMargin, grade, DEFAULT_CATEGORY_FEE, purchaseCost } from "@/lib/margin";
import { feeFromCategoryPath } from "@/lib/fees";
import { judge } from "@/lib/legalGate";
import { judgeDifficulty } from "@/lib/difficulty";
import { calcAdvanced, minRoas, marginTier } from "@/lib/margin";

export const dynamic = "force-dynamic";

/**
 * 상품 1건 — **상품번호만으로** 전부 채운다.
 *
 * 🔴 이 라우트가 존재하는 이유(대표님 실사용 지적 2026-08-03):
 *    상품 상세가 "이 상품이 어느 키워드에서 나왔는지 기록이 없어 조회할 수 없습니다"를
 *    띄웠다. **상품번호를 들고 있으면서** 그랬다. 다른 화면(키워드 상세)을 먼저 거쳐야만
 *    데이터가 생기는 구조 자체가 결함이다.
 *    → 페이지는 자기 URL 식별자(market, no)만으로 자족해야 한다.
 *
 * 도매꾹 getItemView 를 직접 부른다(lib/domeggook.ts 파서 재사용 — 계단가 포함).
 */
export async function GET(req: NextRequest) {
  const no = req.nextUrl.searchParams.get("no")?.trim();
  const marketParam = req.nextUrl.searchParams.get("market");
  const market: Market = marketParam === "dome" ? "dome" : "supply";

  if (!no) {
    return Response.json({ ok: false, reason: "상품번호(no)가 필요합니다" }, { status: 400 });
  }

  const d = await supplyDetail(no, market);
  if (!d.ok) {
    return Response.json({ ok: false, no, market, reason: `도매꾹 조회 실패 — ${d.reason}` });
  }

  const ship = shippingCostForSale(d.data, market, readSettings().outboundShippingFee);
  if (!ship.ok) return Response.json({ ok: false, no, market, reason: ship.reason });
  const v = { ...d.data, shippingFee: ship.fee, shippingBearer: ship.bearer };
  // 🔴 원가 단일 기준(lib/margin.ts purchaseCost) — 해당 시장·최소 주문 수량의 상세 공급가.
  //    옛 `priceDome || priceSupply` 처럼 다른 시장 가격으로 메우지 않는다. 못 정하면 0 + costReason(원가 미확인).
  const bought = purchaseCost(v, market);
  const cost = bought.ok ? bought.cost : 0;
  const common = {
    shippingFee: v.shippingFee,
    shippingBearer: v.shippingBearer,
    categoryFeeRate: DEFAULT_CATEGORY_FEE,
    returnFee: v.returnShippingFee,
    returnRate: 0, // 반품률은 추정하지 않는다
  };

  const breakEven = cost
    ? calcMargin({ ...common, sellPrice: 0, costPrice: cost }).breakEvenPrice
    : null;

  // 최소 재판매가가 있으면 그것으로 마진까지 낸다(없는 판매가를 지어내지 않는다)
  const m =
    cost && v.resaleMinimum
      ? calcMargin({ ...common, sellPrice: v.resaleMinimum, costPrice: cost })
      : null;

  // 🔴 수수료율도 **도매꾹 카테고리 트리**에서 맺는다 — 키워드 분류 의존을 끊는다
  const fee = feeFromCategoryPath(v.categoryPath);

  // ⚖️ 합법성 게이트 — 판정 순서 1번(레포트 §7 P1-4)
  const legal = judge({
    name: v.title,
    categoryPath: v.categoryPath,
    // 원산지는 파싱본으로 — '수입산_아시아_중국' 같은 언더바 형식이 섞여 있다(실측)
    origin: v.countryName || v.countryRaw,
    keyword: req.nextUrl.searchParams.get("keyword"),
  });

  // 🧰 운영 난이도 — 부피는 필드 계약 대기라 자리만
  const difficulty = judgeDifficulty({
    name: v.title,
    categoryPath: v.categoryPath,
    optionCount: v.optionCount,
  });

  // 💰 마진 v2 — 최소 재판매가가 있을 때만(없는 판매가를 지어내지 않는다)
  const adv =
    cost && v.resaleMinimum
      ? calcAdvanced({ ...common, sellPrice: v.resaleMinimum, costPrice: cost })
      : null;

  // 공급 규모는 상품명 기반으로 한 번 가늠한다(실패해도 페이지는 산다)
  let supplyCount: number | null = null;
  if (v.title) {
    const list = await searchSupply(v.title.slice(0, 30), market, 1);
    if (list.ok) supplyCount = list.data.totalCount;
  }

  return Response.json({
    ok: true,
    no,
    market,
    name: v.title,
    cost,
    /** 원가 근거 문장(확정) 또는 미확인 사유 */
    costBasis: bought.ok ? bought.basis : null,
    costReason: bought.ok ? null : bought.reason,
    shippingBasis: ship.note,
    costQty: bought.ok ? bought.qty : null,
    priceDome: v.priceDome,
    priceSupply: v.priceSupply,
    tiers: market === "dome" ? v.priceDomeTiers : v.priceSupplyTiers,
    shippingFee: v.shippingFee,
    shippingBearer: v.shippingBearer,
    inventory: v.inventory,
    domeMoq: v.domeMoq,
    // 사입 초기 자본 = 확정 원가 × 최소 주문 수량. 원가 미확인이면 0(costReason 이 사유)
    initialCapital: market === "dome" ? (bought.ok ? bought.cost * bought.qty : 0) : v.priceDome * v.domeMoq,
    resaleMinimum: v.resaleMinimum,
    returnShippingFee: v.returnShippingFee,
    country: v.countryName || v.countryRaw,
    countryRaw: v.countryRaw,
    manufacturer: v.manufacturer,
    optionCount: v.optionCount,
    sellerType: v.sellerType,
    categoryCode: v.categoryCode,
    // ⚠️ 참고 라벨 전용 — 20/20 전건 true 라 변별력 미확인(게이트로 쓰지 않는다)
    imageReusable: v.imageReusable,
    model: v.model,
    modelUsable: isUsableModel(v.model),
    // 🔴 도매꾹 응답 280키 어디에도 인증 데이터가 없다(실측 2026-08-04).
    //    정보고시의 인증 항목도 20/20 전부 "상세정보별도표시" 다.
    //    → 앱이 KC/전파인증을 **아는 척하지 않는다**. 화면은 "자동 확인 불가"로 말한다.
    certAutoCheck: false,
    certReason:
      "자동 확인 불가 — 도매꾹 API 에 인증 데이터가 없습니다(실측). 공급사에 KC·전파인증 번호를 확인한 뒤 등록하십시오.",
    categoryPath: v.categoryPath,
    thumbOriginal: v.thumbOriginal,
    breakEven,
    margin: m ? { ...m, grade: grade(m.marginRate) } : null,
    supplyCount,
    fee: fee.ok ? fee.data : null,
    feeReason: fee.ok ? null : fee.reason,
    legal,
    difficulty,
    advanced: adv
      ? {
          withAd: adv.withAd,
          withAdRate: adv.withAdRate,
          adCost: adv.adCost,
          adRateUsed: adv.adRateUsed,
          minRoas: adv.minRoas,
          tier: adv.tier,
          returnProvision: adv.returnProvision,
        }
      : null,
    // 손익분기만 아는 상태에서도 등급·ROAS 는 낼 수 있다
    tierAtResale: m ? marginTier(m.marginRate) : null,
    minRoasAtResale: m ? minRoas(m.marginRate) : null,
  });
}
