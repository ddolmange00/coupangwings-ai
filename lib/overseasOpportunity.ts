import { landedCost } from "./importCost.ts";
import { calcMargin, minPriceForTargetMargin } from "./margin.ts";
import {
  SELLING_PLATFORMS,
  type SourceItem,
} from "./multiSource.ts";
import {
  PRODUCT_MARGIN_POLICY,
  newListingViability,
  type NewListingViability,
} from "./sourcingPolicy.ts";
// 🔴 시장 분포(중앙값·사분위)와 가격격차 배수는 상품 단계(productResolve)와 같은 잣대를 쓴다 —
//    따로 구현하면 짝수 표본 중앙값처럼 두 화면이 다른 숫자를 낸다. (값 import 는 전부 클라이언트 안전: node:sqlite 는 type 뿐)
import { IMPLAUSIBLE_RATIO, marketPriceEvidence } from "./productResolve.ts";

export interface OverseasOpportunity {
  priceKrw: number | null;
  shippingKrw: number | null;
  landedCostKrw: number | null;
  shippingMissing: boolean;
  dutyKrw: number | null;
  vatPrepayKrw: number | null;
  marketSampleN: number;
  soldSampleN: number;
  marketLow: number | null;
  marketP25: number | null;
  marketMedian: number | null;
  marketP75: number | null;
  marketHigh: number | null;
  floorPrice: number | null;
  suggestedPrice: number | null;
  marginRate: number | null;
  marginKrw: number | null;
  /** 이 판정에 쓴 최소마진 — 해외 수입 기준(PRODUCT_MARGIN_POLICY.minimumOverseas). 화면 라벨이 이 값을 쓴다. */
  minMarginRate: number;
  viability: NewListingViability;
  /**
   * 국내 시장 중앙값 ÷ 수입원가. 원가나 시세를 모르면 null.
   * 🔴 실사고(2026-09-02): "칼꽂이"가 "knife sharpener"로 오역돼 831원 숫돌이 마진 78%로 표시됐다.
   */
  priceGapRatio: number | null;
  /** priceGapRatio 가 IMPLAUSIBLE_RATIO 를 넘었다 — 번역·상품군 불일치 가능. 후보는 남기고 자동에서만 뺀다. */
  priceGapWarning: boolean;
  autoReady: boolean;
  note: string;
}

function shippingKrw(item: SourceItem): number | null {
  if (item.shippingPrice == null) return null;
  if (item.currency === "KRW") return Math.round(item.shippingPrice);
  if (item.fxRate != null && item.fxRate > 0) {
    return Math.round(item.shippingPrice * item.fxRate);
  }
  return null;
}
export function assessOverseasOpportunity(
  item: SourceItem,
  marketItems: SourceItem[],
): OverseasOpportunity {
  const market = marketItems.filter(
    (row) =>
      SELLING_PLATFORMS.includes(row.platform) &&
      row.matchStatus !== "excluded" &&
      row.priceMin > 0,
  );
  // 정렬·사분위·짝수 표본 중앙값은 marketPriceEvidence 가 한다.
  const evidence = marketPriceEvidence(
    market.map((row) => ({
      name: row.title,
      price: Math.round(row.priceMin),
      source: row.platform,
      link: row.url || null,
    })),
  );
  const sampleN = evidence.sampleN;
  const soldSamples = market.filter((row) => (row.reviewCount ?? 0) > 0).length;
  const { low, p25, median, p75, high } = evidence;
  const minMarginRate = PRODUCT_MARGIN_POLICY.minimumOverseas;

  const priceKrw =
    item.priceKrw != null && item.priceKrw > 0
      ? Math.round(item.priceKrw)
      : item.currency === "KRW"
        ? Math.round(item.priceMin)
        : null;
  const shipKrw = shippingKrw(item);
  const landed =
    priceKrw != null
      ? landedCost({
          priceKrw,
          shippingKrw: shipKrw,
          hint: [item.title, item.category].filter(Boolean).join(" "),
        })
      : { ok: false as const, reason: "원화 환산가가 없어 수입원가를 계산할 수 없습니다" };

  const landedCostKrw = landed.ok ? landed.cost : null;
  const floor =
    landedCostKrw != null
      ? minPriceForTargetMargin(landedCostKrw, 0, minMarginRate)
      : null;
  const suggested =
    floor == null
      ? null
      : median != null && floor <= median
        ? median
        : p75 != null && floor <= p75
          ? floor
          : p75 ?? median ?? floor;
  const margin =
    landedCostKrw != null && suggested != null
      ? calcMargin({
          sellPrice: suggested,
          costPrice: landedCostKrw,
          shippingFee: 0,
          shippingBearer: "C",
        })
      : null;
  const viability = newListingViability({
    sampleN,
    soldSamples,
    floor,
    median,
    p75,
    hasPriceHint: suggested != null && margin != null,
  });
  // 국내 시세가 수입원가의 IMPLAUSIBLE_RATIO 배를 넘으면 같은 상품군인지부터 의심한다(오역·다른 물건).
  // 신규 발굴 lane 이라 후보에서 지우지 않고, 사람이 보기 전까지 자동 등록만 막는다.
  const priceGapRatio =
    median != null && landedCostKrw != null && landedCostKrw > 0 ? median / landedCostKrw : null;
  const priceGapWarning = priceGapRatio != null && priceGapRatio > IMPLAUSIBLE_RATIO;
  // 자동은 strong·viable 만 — watch(표본·판매흔적 부족)는 정책상 사람 몫이다.
  const autoReady =
    !landed.ok || landed.shippingMissing || priceGapWarning
      ? false
      : (viability === "strong" || viability === "viable") &&
        margin != null &&
        margin.marginRate >= minMarginRate &&
        margin.margin >= PRODUCT_MARGIN_POLICY.minimumUnitProfitKrw;
  const baseNote = !landed.ok
    ? landed.reason
    : landed.shippingMissing
      ? "국제배송비 미확정 — 현재 수입원가는 하한입니다. 후보 추천은 가능하지만 자동 등록은 보류합니다."
      : "국제배송비와 관세를 반영한 수입원가 기준입니다.";

  return {
    priceKrw,
    shippingKrw: shipKrw,
    landedCostKrw,
    shippingMissing: landed.ok ? landed.shippingMissing : true,
    dutyKrw: landed.ok ? landed.duty : null,
    vatPrepayKrw: landed.ok ? landed.vatPrepay : null,
    marketSampleN: sampleN,
    soldSampleN: soldSamples,
    marketLow: low,
    marketP25: p25,
    marketMedian: median,
    marketP75: p75,
    marketHigh: high,
    floorPrice: floor,
    suggestedPrice: suggested,
    marginRate: margin?.marginRate ?? null,
    marginKrw: margin?.margin ?? null,
    minMarginRate,
    viability,
    priceGapRatio,
    priceGapWarning,
    autoReady,
    note: priceGapWarning
      ? `${baseNote} 국내 시장 중앙값이 수입원가의 ${priceGapRatio!.toFixed(1)}배입니다 — 번역·상품군 불일치 가능 — 사람 확인 필요.`
      : baseNote,
  };
}
