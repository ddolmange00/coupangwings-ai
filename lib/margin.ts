import { PRODUCT_MARGIN_POLICY } from "./sourcingPolicy.ts";

/**
 * 쿠팡 마진 계산.
 *
 * ⚠️ 흔한 오답: 판매수수료(4~10.9%)만 빼는 것. 실제 부담은 그보다 훨씬 크다.
 *   판매수수료(카테고리별) + 결제수수료 2.9% → 그 합계에 부가세 10%
 *   = 실부담 약 7.6% ~ 15.2% (업계 통설 "13~18%"와 정합)
 * 출처: https://oscsnm.com/coupang-seller-fee-2026/ , https://www.vizensoft.com/about/itinsight/read?no=742
 *
 * ⚠️ 미확인: 카테고리별 **정확한** 요율표. 아래 기본값은 상한(10.9%)이며 보수적으로 잡은 값이다.
 *   Phase 0에서 쿠팡 1차 자료로 확정해야 한다.
 */

export const PAYMENT_FEE_RATE = 0.029; // 결제수수료
export const VAT_RATE = 0.1; // 수수료에 붙는 부가세
export const DEFAULT_CATEGORY_FEE = 0.109; // 카테고리 요율 상한 (보수적 기본값)

/** 월 서비스 이용료 — 월매출 임계 초과 시 부과 */
export const MONTHLY_SERVICE_FEE = 55_000;
export const SERVICE_FEE_THRESHOLD = 1_000_000; // 가전·디지털은 5,000,000

export interface MarginInput {
  /** 판매가 (원) */
  sellPrice: number;
  /** 매입가 (원) */
  costPrice: number;
  /** 배송비 (원) */
  shippingFee: number;
  /** 배송비 부담주체: 'P'=선불(셀러 부담) / 'C'=착불(구매자 부담) */
  shippingBearer: string;
  /** 카테고리 판매수수료율 (0~1). 미지정 시 상한값 */
  categoryFeeRate?: number;
  /** 반품 배송비 (원) */
  returnFee?: number;
  /** 예상 반품률 (0~1). 미지정 시 0 — **추정하지 않는다** */
  returnRate?: number;
}

export interface MarginResult {
  sellPrice: number;
  costPrice: number;
  /** 셀러가 실제로 부담하는 배송비 (착불이면 0) */
  shippingBorne: number;
  saleFee: number;
  paymentFee: number;
  vat: number;
  /** 수수료 합계 (판매+결제+부가세) */
  totalFee: number;
  /** 실효 수수료율 */
  effectiveFeeRate: number;
  returnCost: number;
  margin: number;
  marginRate: number;
  /** 손익분기 판매가 — 이 아래로 팔면 적자 */
  breakEvenPrice: number;
}

export function calcMargin(input: MarginInput): MarginResult {
  const {
    sellPrice,
    costPrice,
    shippingFee,
    shippingBearer,
    categoryFeeRate = DEFAULT_CATEGORY_FEE,
    returnFee = 0,
    returnRate = 0,
  } = input;

  const shippingBorne = shippingBearer === "P" ? shippingFee : 0;
  const saleFee = Math.round(sellPrice * categoryFeeRate);
  const paymentFee = Math.round(sellPrice * PAYMENT_FEE_RATE);
  const vat = Math.round((saleFee + paymentFee) * VAT_RATE);
  const totalFee = saleFee + paymentFee + vat;
  const returnCost = Math.round(returnFee * returnRate);

  const margin = sellPrice - costPrice - shippingBorne - totalFee - returnCost;
  const feeMultiplier = (categoryFeeRate + PAYMENT_FEE_RATE) * (1 + VAT_RATE);

  return {
    sellPrice,
    costPrice,
    shippingBorne,
    saleFee,
    paymentFee,
    vat,
    totalFee,
    effectiveFeeRate: feeMultiplier,
    returnCost,
    margin,
    marginRate: sellPrice > 0 ? margin / sellPrice : 0,
    // 판매가 P 에 대해 P(1 - feeMultiplier) = 원가+배송+반품 이 되는 지점
    breakEvenPrice: Math.ceil(
      (costPrice + shippingBorne + returnCost) / (1 - feeMultiplier),
    ),
  };
}

/** 목표 마진율을 맞추는 최소 판매가 (소싱 단계 역산용) */
export function minPriceForTargetMargin(
  costPrice: number,
  shippingBorne: number,
  targetMarginRate: number,
  categoryFeeRate = DEFAULT_CATEGORY_FEE,
): number {
  const feeMultiplier = (categoryFeeRate + PAYMENT_FEE_RATE) * (1 + VAT_RATE);
  const denom = 1 - feeMultiplier - targetMarginRate;
  if (denom <= 0) return Number.POSITIVE_INFINITY;
  return Math.ceil((costPrice + shippingBorne) / denom);
}

export function grade(marginRate: number): "good" | "thin" | "loss" {
  if (marginRate >= PRODUCT_MARGIN_POLICY.priority) return "good";
  if (marginRate > 0) return "thin";
  return "loss";
}

// ─────────────────────────────────────────────────────────────────────────
// 마진 계산기 v2 — 셀러들이 빼먹는 항목 (SOURCING-REPORT §7 P1-2)
// 🔴 기존 calcMargin 이 SSOT 다. 아래는 그 위에 얹는 확장이고, 수수료 산식을
//    다시 구현하지 않는다(이원화 금지).
// ─────────────────────────────────────────────────────────────────────────

/** 광고비율 기본값 — 현업 통설. [통설]로 화면에 표기하고 입력으로 덮을 수 있다. */
export const DEFAULT_AD_RATE = 0.1;

/**
 * 최소 ROAS = 1 ÷ 마진율.
 * 마진율 24.8% → 403% (광고비 1원당 4원 이상 팔아야 본전).
 * 저가·저마진 상품은 광고를 태울 수 없다는 것이 이 숫자의 뜻이다(레포트 §1.2).
 */
export function minRoas(marginRate: number): number | null {
  if (!Number.isFinite(marginRate) || marginRate <= 0) return null;
  return 1 / marginRate;
}

export type MarginTier = "good" | "adRisk" | "danger";

/**
 * 손익선 등급 — 레포트 §2 S5 / §3.
 * 30%↑ 양호(광고 태울 여력) · 20~30% 광고 불가 경고 · 20% 미만 위험.
 * "20%면 OK vs 20%면 순익 0원" 충돌은 광고비 10%와 종소세 포함 여부 차이였다.
 */
export function marginTier(marginRate: number): {
  tier: MarginTier;
  label: string;
  note: string;
} {
  if (marginRate >= 0.3)
    return {
      tier: "good",
      label: "양호",
      note: "광고를 태울 여력이 있습니다 (위탁 권장 하한 30%)",
    };
  if (marginRate >= 0.2)
    return {
      tier: "adRisk",
      label: "광고 불가",
      note: "무광고로만 가능합니다 — 광고비 10%·종합소득세를 넣으면 순익이 0에 수렴한 실사례가 있습니다",
    };
  return {
    tier: "danger",
    label: "위험",
    note: "위탁 하한(20%) 미달 — 팔수록 손해가 될 수 있습니다",
  };
}

export interface AdvancedInput extends MarginInput {
  /** 광고비율(0~1). 미지정 시 DEFAULT_AD_RATE */
  adRate?: number;
  /** 반품률(0~1). 🔴 미지정이면 **적용하지 않는다** — 첫 판매 실측 전까지 지어넣지 않는다 */
  returnRateActual?: number | null;
  /** 반품 왕복 배송비(원) */
  roundTripShipping?: number;
}

export interface AdvancedResult {
  base: MarginResult;
  /** 광고를 태웠을 때의 개당 순이익 */
  withAd: number;
  withAdRate: number;
  adCost: number;
  adRateUsed: number;
  /** 반품충당 — 입력이 없으면 null(미적용) */
  returnProvision: number | null;
  afterReturn: number | null;
  minRoas: number | null;
  tier: ReturnType<typeof marginTier>;
}

/**
 * 광고비·반품충당까지 반영한 마진.
 * 🔴 반품률은 **입력이 있을 때만** 차감한다. 업계 사례(7.8%)를 기본값으로 쓰지 않는다
 *    — 내 계정 실측이 아니면 거짓 원가가 된다(레포트 §3 반품충당 행).
 */
export function calcAdvanced(input: AdvancedInput): AdvancedResult {
  const base = calcMargin(input);
  const adRateUsed = input.adRate ?? DEFAULT_AD_RATE;
  const adCost = Math.round(input.sellPrice * adRateUsed);
  const withAd = base.margin - adCost;

  const rr = input.returnRateActual;
  const roundTrip = input.roundTripShipping ?? 0;
  const returnProvision =
    rr != null && Number.isFinite(rr) && rr > 0 ? Math.round(rr * roundTrip) : null;
  const afterReturn = returnProvision == null ? null : withAd - returnProvision;

  return {
    base,
    withAd,
    withAdRate: input.sellPrice > 0 ? withAd / input.sellPrice : 0,
    adCost,
    adRateUsed,
    returnProvision,
    afterReturn,
    minRoas: minRoas(base.marginRate),
    tier: marginTier(base.marginRate),
  };
}

/**
 * 운전자본 — "팔릴수록 망한다"(레포트 §4-2).
 * 매입은 선결제인데 정산은 지연된다. 월매출 M, 원가율 c, 정산지연 d일이면
 * 묶이는 현금 ≈ M × c × (d/30).
 * ⚠️ 정산 스케줄 실값은 [미확인] — 첫 정산 실측 전까지 통설(주정산 70% ≈30일)로 계산하고
 *    화면에 그 사실을 함께 띄운다.
 */
export const SETTLEMENT_LAG_DAYS = 30;

export function workingCapital(
  monthlyRevenue: number,
  costRatio: number,
  lagDays = SETTLEMENT_LAG_DAYS,
): { amount: number; basis: string } {
  const amount = Math.round(monthlyRevenue * costRatio * (lagDays / 30));
  return {
    amount,
    basis: `월매출 ${monthlyRevenue.toLocaleString("ko-KR")}원 × 원가율 ${(costRatio * 100).toFixed(0)}% × 정산지연 ${lagDays}일 [계산 · 정산주기 실측 전 통설]`,
  };
}
