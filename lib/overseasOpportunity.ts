import { landedCost } from "./importCost.ts";
import { judgeSale, saleView } from "./margin.ts";
import {
  SELLING_PLATFORMS,
  type SourceItem,
} from "./multiSource.ts";
import { PRODUCT_MARGIN_POLICY } from "./sourcingPolicy.ts";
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
  /** 최소마진가(판정 문턱) — 수입원가를 알면 있다 */
  floorPrice: number | null;
  /** 이 판정에 쓴 최소마진 — 해외 수입 기준(PRODUCT_MARGIN_POLICY.minimumOverseas). 화면 라벨이 이 값을 쓴다. */
  minMarginRate: number;
  /**
   * 국내 시장 중앙값 ÷ 수입원가. 원가나 시세를 모르면 null.
   * 🔴 실사고(2026-09-02): "칼꽂이"가 "knife sharpener"로 오역돼 831원 숫돌이 마진 78%로 표시됐다.
   */
  priceGapRatio: number | null;
  /** priceGapRatio 가 IMPLAUSIBLE_RATIO 를 넘었다 — 번역·상품군 불일치 가능. 후보는 남기고 사람이 확인한다. */
  priceGapWarning: boolean;
  note: string;
  /** 판매가 근거·판정 — 국내와 같은 단일 규칙(lib/margin.ts judgeSale). 원가 = 수입원가 */
  judge: ReturnType<typeof saleView>;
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
  // 🔴 판매가 규칙(대표님 2026-09-24, 국내와 같은 함수): 국내 동일상품가 → 같은 종류 상품군 중앙값(판매가 예측) → 미상.
  //    해외 상품의 "국내 동일상품"도 "같은 종류 상품군(밴드)"도 이 스냅샷에는 없다 — market 은 **키워드로 모은 국내 시세**
  //    (matchStatus = 키워드 단어 일치, lib/multiSource.ts assessItemMatch)라 다른 물건이 섞인다.
  //    국내 규칙(lib/productResolve.ts buildCandidate: 키워드 전체 표본은 판매가 예측이 아니다)과 같게 판매가 미상 → 판단 보류.
  //    키워드 시세는 참고로만 라벨에 싣는다. 최소마진가로 판매가를 대체하지 않는다.
  const decision = judgeSale({
    cost: landedCostKrw,
    costNote: landed.ok ? null : `수입원가 미확인 — ${landed.reason}`,
    shippingFee: 0,
    shippingBearer: "C",
    minMarginRate,
    same: null,
    predicted: null,
  });
  const judge = saleView(decision);
  if (median != null && sampleN > 0) {
    judge.basisLabel = `판매가 미상 — 국내 키워드 시세 ${sampleN}건 중앙값 ${Math.round(median).toLocaleString("ko-KR")}원(키워드로 모은 표본이라 같은 종류 판매가 예측이 아님)`;
  }
  // 🔴 판매가 근거(same·predicted)가 늘 없으므로 판매가·마진·시장 판단(viability)·자동 등록 준비는 싣지 않는다 —
  //    값이 늘 null·floor_only·false 인 칸을 계약에 두면 화면이 죽은 분기를 그린다. 판정은 judge 한 곳.
  //    해외 판매가 근거(국내 동일상품·같은 종류 예측)를 만드는 곳이 생기면 그때 judgeSale 의 same·predicted 로 넣는다.
  // 국내 시세가 수입원가의 IMPLAUSIBLE_RATIO 배를 넘으면 같은 상품군인지부터 의심한다(오역·다른 물건).
  // 신규 발굴 lane 이라 후보에서 지우지 않고 경고만 한다.
  const priceGapRatio =
    median != null && landedCostKrw != null && landedCostKrw > 0 ? median / landedCostKrw : null;
  const priceGapWarning = priceGapRatio != null && priceGapRatio > IMPLAUSIBLE_RATIO;
  const baseNote = !landed.ok
    ? landed.reason
    : landed.shippingMissing
      ? "국제배송비 미확정 — 현재 수입원가는 하한입니다."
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
    floorPrice: decision.minMarginPrice,
    minMarginRate,
    priceGapRatio,
    priceGapWarning,
    judge,
    note: priceGapWarning
      ? `${baseNote} 국내 시장 중앙값이 수입원가의 ${priceGapRatio!.toFixed(1)}배입니다 — 번역·상품군 불일치 가능 — 사람 확인 필요.`
      : baseNote,
  };
}
