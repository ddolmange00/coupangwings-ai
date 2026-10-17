import { CRITERIA_MIN_MARGIN_RATE, CRITERIA_MIN_MARGIN_RATE_DOME } from "./criteria.ts";
import keywordPolicy from "../ui/src/lib/api/contract/keywordPolicy.json" with { type: "json" };

/**
 * 소싱 운영 기준의 단일 출처.
 *
 * 원칙:
 * - 키워드는 넓게 탐색하고 점수는 우선순위에만 쓴다.
 * - 광고 입찰가·클릭단가는 **우리 광고비가 아니라 수익성 증거**다 — 광고주가 클릭 1회에 그만큼
 *   낸다는 것은 그 키워드로 팔면 남는다는 뜻이다. 키워드 점수의 가점으로만 쓰고 상품 손익에서 빼지 않는다.
 * - 상품 economics(매입가·판매가·마진)는 SKU 단계에서만 쓴다.
 * - 최소마진은 판매 방식별: 위탁 10% · 사입/해외 15%(근거 lib/criteria.ts). 15%는 우선검토, 20%는 강한 수익선이다.
 */
export const KEYWORD_POLICY = {
  /** 자동 선별 풀의 검색량 상한 — 대형 브랜드 키워드 회피용 [가정: 근거 약함, 기존 pickKeywords 값] */
  maxMonthlyQc: 60_000,
  /** 한 중위 카테고리에서 뽑는 최대 키워드 수 — 한 분야 몰림 방지 [가정] */
  maxPerMidCategory: 3,
  intakeMinMonthlyQc: 1_000,
  promoteMinMonthlyQc: 3_000,
  minAdDepth: 1,
  maxAdDepth: 10,
  strongSupplyMin: 20,
  nicheSupplyMin: 50,
  holdSupplyMin: 1,
  promoteScore: 72,
  watchScore: 58,
  minConfidence: keywordPolicy.screenCoverage,
  autoDraftConfidence: keywordPolicy.autoCoverage,
} as const;

export const PRODUCT_MARGIN_POLICY = {
  /** 위탁(도매매) 최소마진 — 재고·초기자본 0 */
  minimum: CRITERIA_MIN_MARGIN_RATE,
  /** 사입(도매꾹) 최소마진 — MOQ×단가만큼 자본·재고가 묶인다 */
  minimumDome: CRITERIA_MIN_MARGIN_RATE_DOME,
  /** 해외 수입 — 사입과 같이 자본·재고·통관 위험을 진다 */
  minimumOverseas: CRITERIA_MIN_MARGIN_RATE_DOME,
  priority: 0.15,
  strong: 0.20,
  /** 자동 초안/등록 후보의 개당 순이익 하한. 수동 검토 목록에는 이보다 낮아도 남길 수 있다. */
  minimumUnitProfitKrw: 1_000,
} as const;

export type SupplyOrigin = "supply" | "dome" | "overseas";

/** 판매 방식별 최소마진. supply=위탁(도매매) · dome=사입(도매꾹) · overseas=해외 수입. */
export function minMarginRateFor(origin: SupplyOrigin): number {
  return origin === "supply"
    ? PRODUCT_MARGIN_POLICY.minimum
    : origin === "dome"
      ? PRODUCT_MARGIN_POLICY.minimumDome
      : PRODUCT_MARGIN_POLICY.minimumOverseas;
}

export const NEW_LISTING_POLICY = {
  bandMinSamples: 3,
  decisionMinSamples: 8,
  strongSoldSamples: 2,
  viableSoldSamples: 1,
} as const;

export type KeywordSupplyState = "confirmed" | "candidate" | "rejected";

export function keywordSupplyState(monthlyQc: number, supplyCount: number): KeywordSupplyState {
  if (supplyCount < KEYWORD_POLICY.holdSupplyMin) return "rejected";
  if (
    (monthlyQc >= KEYWORD_POLICY.promoteMinMonthlyQc && supplyCount >= KEYWORD_POLICY.strongSupplyMin) ||
    (monthlyQc >= KEYWORD_POLICY.intakeMinMonthlyQc && supplyCount >= KEYWORD_POLICY.nicheSupplyMin)
  ) return "confirmed";
  return "candidate";
}

export type NewListingViability = "strong" | "viable" | "watch" | "uncompetitive" | "floor_only";

export function newListingViability(input: {
  sampleN: number;
  soldSamples: number;
  floor: number | null;
  median: number | null;
  p75: number | null;
  hasPriceHint: boolean;
}): NewListingViability {
  if (
    input.sampleN < NEW_LISTING_POLICY.bandMinSamples ||
    !input.hasPriceHint ||
    input.floor == null
  ) return "floor_only";
  if (input.p75 != null && input.floor > input.p75) return "uncompetitive";
  if (
    input.sampleN >= NEW_LISTING_POLICY.decisionMinSamples &&
    input.soldSamples >= NEW_LISTING_POLICY.strongSoldSamples &&
    input.median != null &&
    input.floor <= input.median
  ) return "strong";
  if (
    input.sampleN >= NEW_LISTING_POLICY.decisionMinSamples &&
    input.soldSamples >= NEW_LISTING_POLICY.viableSoldSamples &&
    input.p75 != null &&
    input.floor <= input.p75
  ) return "viable";
  return "watch";
}
