import { PRODUCT_MARGIN_POLICY } from "./sourcingPolicy.ts";
import type { Market as DomeMarket, PriceTier as DomePriceTier, SupplyDetail as DomeSupplyDetail } from "./domeggook.ts";

/**
 * 쿠팡 마진 계산.
 *
 * 판매수수료 + 수수료 부가세. 결제수수료 2.9%를 별도로 가산하지 않는다.
 * 2026-10-09 확인: https://cloud.mkt.coupang.com/Fee-Table (결제수수료 이중 부과 없음)
 * https://marketplace.coupang.com/information-center/almyeon-alsurog-deo-joheun-kupang-susuryo-2
 * https://marketplace.coupang.com/mba/fulfillment (판매수수료 VAT 별도)
 * 개별 SKU의 현재 계약 요율은 미확인. 기본값은 공개 범위 상한 10.9%이며,
 * 계산 결과는 광고/월 이용료/매출 부가세 정산/소득세 전 공헌이익이다.
 */

export const PAYMENT_FEE_RATE = 0; // 기존 응답 항목 호환. 쿠팡 판매수수료에 추가 결제수수료를 중복 가산하지 않는다.
export const VAT_RATE = 0.1; // 수수료에 붙는 부가세
export const DEFAULT_CATEGORY_FEE = 0.109; // 카테고리 요율 상한 (보수적 기본값)

/**
 * 판정에 쓴 판매수수료율과 그 근거(CP-35, 2026-10-10).
 * 요율은 VAT 별도 값이다 — 부가세 10% 는 calcMargin 이 따로 붙인다(실효 = rate × 1.1).
 *   coupang-path  = 쿠팡 카테고리 경로(키워드의 쿠팡 카테고리 추천 · 등록 카테고리)로 공개 수수료표에서 찾은 값
 *   supplier-path = 도매꾹 분류 이름으로 대분류만 추정한 값
 *   max           = 카테고리를 특정하지 못해 공식 안내 범위 상한(10.9%)을 쓴 값
 * 🔴 요율표 조회(lib/fees.ts)는 여기서 하지 않는다 — 이 파일은 화면에서도 import 되는 순수 계산이다. 호출부가 골라서 넘긴다.
 */
export interface FeeChoice {
  /** 판매수수료율(0~1, VAT 별도) */
  rate: number;
  source: "coupang-path" | "supplier-path" | "max";
  /** 사람이 읽는 근거 한 줄 — 어느 표 행·어느 경로에서 왔나 */
  label: string;
}

/** 카테고리를 모를 때의 요율 — 공식 안내 범위 상한. 판정 결과에 이 라벨이 그대로 보인다 */
export const MAX_FEE_CHOICE: FeeChoice = {
  rate: DEFAULT_CATEGORY_FEE,
  source: "max",
  label: `카테고리 미확인 — 공식 안내 범위(4~10.9%) 상한 ${(DEFAULT_CATEGORY_FEE * 100).toFixed(1)}%`,
};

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
  /** 공급처 결제 방식. 무료배송 판매이므로 P·C 모두 셀러 부담, S만 공급처 무료. */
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
  /** 무료배송 판매에서 셀러가 부담하는 배송비. 공급처 무료(S)만 0. */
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

  const shippingBorne = shippingBearer === "S" ? 0 : shippingFee;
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

/**
 * **원가 단일 기준** — "도매꾹·도매매가 제시하는 원가"(대표님 2026-09-24).
 *
 *   = 그 상품을 **해당 시장**(위탁=도매매 supply · 사입=도매꾹 dome)에서 **최소 주문 수량**으로 살 때
 *     상세 API(getItemView)가 제시하는 **개당 가격**(수량 구간가 중 그 수량에 걸리는 구간).
 *     위탁은 1개, 사입은 qty.domeMoq 개.
 *
 * 🔴 목록 API(getItemList)의 price 는 원가가 아니다 — 상세로 확인하지 않은 값이라 판정에 쓰지 않는다(호출부가 "원가 미확인").
 * 🔴 다른 시장 가격으로 메우지 않는다(옛 app/api/item: `priceDome || priceSupply`). 없으면 없다고 돌려준다.
 * 🔴 이 파일(순수 계산)에 두는 이유: lib/domeggook.ts 는 env(node:fs)를 읽어 클라이언트 번들에 못 들어간다 —
 *    productResolve·overseasOpportunity 가 화면에서도 import 된다.
 * 배송비는 원가에 넣지 않는다 — 셀러 부담 배송비는 마진 계산(calcMargin)이 따로 뺀다.
 * 실측 근거(2026-09-24, 실DB product_match 최근 20건 상세 재조회): 위탁 목록가 = 상세 supply 가 19/19 일치.
 *   초안 원가 7,050원 vs 목록 4,050원(63411861)은 초안이 셀러 부담 배송비 3,000원을 원가에 합친 표기 차이였다.
 */
export type PurchaseCost =
  | { ok: true; cost: number; qty: number; market: DomeMarket; basis: string }
  | { ok: false; market: DomeMarket; reason: string };

/** 수량 qty 에 걸리는 구간가 — qty 이하 구간 중 가장 큰 수량의 가격. 구간이 없으면 단일가 */
export function priceAtQty(tiers: readonly DomePriceTier[], single: number, qty: number): number {
  if (!tiers.length) return single;
  let hit: DomePriceTier | undefined;
  for (const t of tiers) {
    if (Number.isInteger(t.qty) && t.qty > 0 && t.qty <= qty && Number.isFinite(t.price) && t.price > 0 && (!hit || t.qty > hit.qty)) hit = t;
  }
  // 계단가의 대표 single 값도 첫 구간에서 왔으므로 미달 수량에 단일가처럼 사용할 수 없다.
  return hit?.price ?? Number.NaN;
}

export function purchaseCost(
  d: Pick<DomeSupplyDetail, "priceSupply" | "priceDome" | "priceSupplyTiers" | "priceDomeTiers" | "domeMoq" | "supplyUnit" | "domeUnit">,
  market: DomeMarket,
): PurchaseCost {
  const via = market === "dome" ? "사입(도매꾹)" : "위탁(도매매)";
  const unit = market === "dome" ? d.domeUnit : d.supplyUnit;
  // null = 도매꾹 상세에 구매 단위가 없거나 0·형식 오류(lib/domeggook.ts parseUnit) — 1 로 메우지 않는다
  if (unit == null) {
    return { ok: false, market, reason: `원가 미확인 — ${via} 구매 단위 미상(도매꾹 상세에 값이 없거나 0·형식 오류)` };
  }
  if (unit !== 1) {
    return { ok: false, market, reason: `원가 미확인 — ${via} 구매 단위가 ${unit}개입니다(개당가×단위 여부 미확인)` };
  }
  const qty = market === "dome" ? Math.max(1, d.domeMoq) : 1;
  const tiers = market === "dome" ? d.priceDomeTiers : d.priceSupplyTiers;
  if (tiers.length && !tiers.some((t) => Number.isInteger(t.qty) && t.qty > 0 && t.qty <= qty && Number.isFinite(t.price) && t.price > 0)) {
    return { ok: false, market, reason: `원가 미확인 — ${via} 주문 ${qty}개에 적용 가능한 가격 구간이 없습니다` };
  }
  const cost = market === "dome" ? priceAtQty(d.priceDomeTiers, d.priceDome, qty) : priceAtQty(d.priceSupplyTiers, d.priceSupply, qty);
  if (!Number.isFinite(cost) || !(cost > 0)) return { ok: false, market, reason: `원가 미확인 — 도매꾹 상세에 ${via} 공급가가 없습니다` };
  return { ok: true, cost, qty, market, basis: `${via} 상세 공급가 · 최소 주문 ${qty}개 기준 개당 ${cost.toLocaleString("ko-KR")}원` };
}

/**
 * 최소마진가 — 원가·셀러 부담 배송비·수수료로 **최소마진율을 맞추는 판매가**(1원 단위 올림).
 * 🔴 판매가가 아니다. 판매가(동일상품·예측)가 이보다 낮으면 "비추천"이라는 **판정의 문턱**으로만 쓴다(대표님 2026-09-24).
 * 🔴 문턱이라 100원으로 올리지 않는다 — 올리면 문턱 아래 최대 99원 구간의 정상 마진 상품이 비추천이 된다
 *    (tests/sourcingRun.test.ts: 원가 100원·동일상품 160원 = 마진 22.5% 인데 100원 올림 문턱 200원에 걸려 비추천).
 *    등록가 하한(100원 단위)은 lib/productResolve.ts suggestedPrice 가 이 값을 올려 쓴다.
 * 수수료+최소마진이 100% 이상이라 어떤 값으로도 못 맞추면 null.
 * 🔴 역산식(⌈C ÷ 분모⌉)은 수수료를 연속값으로 보지만 calcMargin 은 항목별로 반올림한다 — 문턱에서 마진율이 목표 아래로
 *    떨어질 수 있다(원가 1,000·착불·10%: 역산 1,337원 → calcMargin 마진율 9.948%). 그래서 calcMargin 으로 확인하며
 *    목표에 닿을 때까지 1원씩 올려 확정한다 — 문턱에서 "추천"이면 calcMargin 마진율도 최소마진 이상이다.
 */
export function minMarginPrice(
  cost: number,
  shippingFee: number,
  shippingBearer: string,
  minMarginRate: number,
  categoryFeeRate = DEFAULT_CATEGORY_FEE,
): number | null {
  const borne = shippingBearer === "S" ? 0 : shippingFee;
  let p = minPriceForTargetMargin(cost, borne, minMarginRate, categoryFeeRate);
  if (!Number.isFinite(p)) return null;
  // 반올림 차이는 몇 원이다 — 상한 안에 못 닿으면 산식이 어긋난 것이라 던진다(틀린 문턱을 내지 않는다)
  const MAX_STEP = 100;
  for (let step = 0; step <= MAX_STEP; step += 1, p += 1) {
    if (calcMargin({ sellPrice: p, costPrice: cost, shippingFee, shippingBearer, categoryFeeRate }).marginRate >= minMarginRate) return p;
  }
  throw new Error(`최소마진가를 확정하지 못했습니다 — 역산가에서 ${MAX_STEP}원을 올려도 calcMargin 마진율이 ${minMarginRate} 미만(원가 ${cost}·배송 ${shippingFee}/${shippingBearer})`);
}

/** 판매가 근거 — 동일상품(국내 시장에 정확히 같은 상품) · 판매가 예측(같은 종류·용도 상품군 대표값) · 판매가 미상 */
export type SaleBasisKind = "same" | "predicted" | "unknown";
export type SaleJudgement = "추천" | "비추천" | "판단 보류";

export const SALE_BASIS_WORD: Readonly<Record<SaleBasisKind, string>> = {
  same: "동일상품",
  predicted: "판매가 예측",
  unknown: "판매가 미상",
};

/**
 * 등록 오퍼의 과거 구매 활동 신호. 리뷰만으로 현재 가격의 실제 거래를 입증하지 못한다.
 *   sold    = 리뷰 1건 이상(기존 저장값 이름 유지). 현재 가격으로 팔렸다는 뜻은 아니다.
 *   listed  = 리뷰 0건. 미판매 증거가 아니라 리뷰 없는 등록 오퍼다.
 *   unknown = 리뷰 수를 못 받았다(다나와 등 · 옛 행)
 */
export type PriceEvidence = "sold" | "listed" | "unknown";

export function priceEvidenceOf(reviewCount: number | null): PriceEvidence {
  return reviewCount == null || !Number.isFinite(reviewCount) || reviewCount < 0 ? "unknown" : reviewCount > 0 ? "sold" : "listed";
}

export interface SaleSample {
  title: string;
  price: number;
}

/** 배송비를 아는 표본만의 합계(가격+배송비) 중앙값·평균 — 판정 근거 문구·시세 기준용. 배송비를 아는 표본이 없으면 null */
export function shippedTotalMedian(
  samples: readonly { price: number; shippingFee?: number | null }[],
): { n: number; median: number; mean: number } | null {
  const totals = samples
    .filter((s) => Number.isFinite(s.price) && s.price > 0 && s.shippingFee != null && Number.isFinite(s.shippingFee) && s.shippingFee >= 0)
    .map((s) => s.price + (s.shippingFee ?? 0))
    .sort((a, b) => a - b);
  if (!totals.length) return null;
  const half = totals.length / 2;
  const mid = totals.length % 2 ? totals[(totals.length - 1) / 2] : (totals[half - 1] + totals[half]) / 2;
  return { n: totals.length, median: Math.round(mid), mean: Math.round(totals.reduce((a, b) => a + b, 0) / totals.length) };
}

/**
 * 동일상품 여러 판매처 중 **고객 부담 합계(가격+배송비)가 가장 낮은 것** — 판매가 상한(대표님 2026-10-18).
 * 배송비를 모르는 판매처는 상품가 그대로(배송비 0)로 본다 — 상한을 낮게 잡는 쪽이다.
 */
export function lowestSame<T extends { price: number; shippingFee?: number | null }>(offers: readonly (T | null | undefined)[]): T | null {
  const total = (o: T) => o.price + (o.shippingFee != null && Number.isFinite(o.shippingFee) && o.shippingFee >= 0 ? o.shippingFee : 0);
  let best: T | null = null;
  for (const o of offers) {
    if (!o || !Number.isFinite(o.price) || o.price <= 0) continue;
    if (!best || total(o) < total(best)) best = o;
  }
  return best;
}

export interface SaleInput {
  /** 확정 원가(purchaseCost · 해외는 수입원가). null = 원가 미확인 */
  cost: number | null;
  /** 원가가 null 인 이유(판정 사유에 그대로 싣는다) */
  costNote?: string | null;
  shippingFee: number;
  shippingBearer: string;
  minMarginRate: number;
  /**
   * 국내 시장의 **정확히 같은 상품** 중 고객 부담 합계가 가장 낮은 판매처(lowestSame — 쿠팡 실시간 검색 포함).
   * reviewCount = 그 시장 상품의 리뷰 수(null = 모름) — 근거 문구에만 쓴다. 🔴 리뷰 0이어도 판매가 상한이다(대표님 2026-10-18:
   *   같은 물건이 더 싸게 걸려 있으면 고객은 그쪽을 산다 — 리뷰 0 이라고 무시하면 우리만 비싸게 걸린다).
   * shippingFee = 그 시장 상품의 배송비(0 = 무료 · null·생략 = 모름) — 무료배송 판매가와 고객 부담 합계로 비교한다.
   */
  same: { price: number; label: string; reviewCount: number | null; shippingFee?: number | null } | null;
  /**
   * 같은 종류·용도 상품군(시세 밴드) — 🔴 판매가가 아니라 **시세 기준(평균)**이다. 판매가는 최소마진가로 건다(lib/pricing.ts).
   * price = 상품가 대표값(호출부 호환) · mean = 상품가 평균(있으면 기준으로 쓴다).
   * soldN = 표본 중 판매 흔적(리뷰 1건 이상)이 있는 수(null = 모름) — 근거 문구용.
   * shipped = 배송비를 아는 표본의 합계 중앙값·평균(shippedTotalMedian) — 확인 표본이 절반(최소 3건) 이상이면 합계 평균을 기준으로 쓴다.
   */
  predicted: {
    price: number;
    mean?: number | null;
    sampleN: number;
    soldN: number | null;
    samples: SaleSample[];
    label: string;
    shipped?: { n: number; median: number; mean?: number } | null;
  } | null;
  /**
   * 공급사 최소 재판매가(도매꾹 상세 price.resale.minimum). null·0·생략 = 공급사가 정하지 않았거나 이 단계에서 모른다
   * (목록·상품단위 대조 행은 상세를 안 봐서 모른다 — SKU 상세·초안·등록 준비가 다시 판다).
   */
  resaleMinimum?: number | null;
  /**
   * 실제로 걸 판매가(초안·등록 준비처럼 이미 정해진 값). 생략하면 동일상품은 기준가, 같은 종류는 최소마진가(100원 올림)로 마진을 낸다.
   */
  sellPrice?: number | null;
  /**
   * 카테고리 판매수수료(lib/fees.ts resolveCategoryFee 가 고른 값). null·생략 = 카테고리 미확인 → 상한 10.9%(MAX_FEE_CHOICE).
   * 최소마진가·마진이 같은 요율로 계산된다.
   */
  fee?: FeeChoice | null;
}

export interface SaleDecision {
  basis: SaleBasisKind;
  /**
   * 시장 기준가(고객 부담 합계) — same = 동일상품 최저 합계(우리 판매가 상한) · predicted = 같은 종류 시세 평균(최소마진가가 넘으면 안 되는 선).
   * 미상이면 null. 실제 등록 판매가는 lib/pricing.ts recommendPrice 가 이 값과 최소마진가로 정한다.
   */
  price: number | null;
  basisLabel: string;
  sampleN: number | null;
  samples: SaleSample[];
  minMarginRate: number;
  /** 판정 문턱. 원가 미확인이면 null */
  minMarginPrice: number | null;
  /** 판매가·원가를 다 알 때만 */
  margin: MarginResult | null;
  /** 판정에 넣은 공급사 최소 재판매가. 없거나 모르면 null */
  resaleMinimum: number | null;
  judgement: SaleJudgement;
  reason: string;
  /** 숫자에 포함되지 않은 비용과 가격 근거의 한계. 결과 설명에 함께 보인다. */
  assumptions?: string[];
  /** 최소마진가·마진에 쓴 판매수수료율과 근거. 2026-10-10 이전 결과에는 없다(그때는 상한 10.9%) */
  fee?: FeeChoice;
}

const krw = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

/**
 * **판매가·판정 단일 규칙**(국내·해외 공통 — 대표님 2026-10-18 재확정, 이전 '판매 흔적'·'시세 중앙값' 규칙 폐기).
 *   기준가 ① 동일상품이 있으면 그 **최저 고객 부담 합계**(리뷰 수와 무관 — 쿠팡 실시간 검색 포함) = 우리 판매가 상한
 *          ② 동일상품이 없으면 같은 종류 상품군 **시세 평균** = 최소마진가가 넘으면 안 되는 선(판매가 아님)
 *          ③ 둘 다 없으면 미상 — 판단 보류(등록하지 않는다)
 *   판정  기준가 < 공급사 최소 재판매가 → 비추천(규정 위반 — 원가를 몰라도) ·
 *         기준가 ≥ 최소마진가(위탁 10% · 사입 15%) → 추천 · 기준가 < 최소마진가 → 비추천 · 기준가 미상·원가 미확인 → 판단 보류.
 *   등록 판매가(lib/pricing.ts recommendPrice) — ① 동일상품 최저 합계 바로 아래(최소마진 이상일 때만) ② 최소마진가.
 * 🔴 폐기한 규칙(2026-09-26 '판매 흔적'): 리뷰 0 동일상품을 근거에서 빼고 시세 중앙값으로 판매가를 잡았다 — 그 결과
 *    같은 물건이 4,010원(네이버)·3,500원(G마켓)에 걸려 있는데 우리는 8,900·7,900원에 올려 주문 0건이었다(2026-10-18 실측).
 * 무료배송 판매이므로 확인된 경쟁 오퍼의 상품가+배송비 합계와 비교한다.
 * 배송비를 모르면 상품가를 보수적인 하한으로 사용하고 가정에 미확인을 표시한다.
 */
export function judgeSale(input: SaleInput): SaleDecision {
  const same = input.same;
  const predicted = input.predicted;
  const sameEvidence = same ? priceEvidenceOf(same.reviewCount) : null;
  const basis: SaleBasisKind = same ? "same" : predicted ? "predicted" : "unknown";
  /**
   * 🔴 2026-10-01 무료배송 등록(대표님 "(라)") — 우리 쿠팡 판매가는 공급사 배송비를 품는다(배송비를 따로 받지 않는다).
   *    고객이 비교하는 값은 시장 상품의 **가격 + 배송비 합계**다. 배송비를 아는 시장 상품은 합계로, 모르면 상품가 그대로
   *    (배송비 0 으로 본다 — 판매가를 높게 잡지 않는 쪽). 예측은 배송비를 아는 표본이 절반(최소 3건) 이상일 때만 합계 중앙값.
   */
  const sameShipKnown = same?.shippingFee != null && same.shippingFee >= 0 ? same.shippingFee : null;
  // 같은 종류 시세 기준 = 평균(대표님 "비슷한 시세 평균을 보긴 하는데") — 배송비 확인 표본이 절반(최소 3건) 이상이면 합계 평균
  const shippedOk = predicted?.shipped && predicted.shipped.n >= Math.max(3, Math.ceil(predicted.sampleN / 2)) ? predicted.shipped : null;
  const predictedTotal = shippedOk ? (shippedOk.mean ?? shippedOk.median) : null;
  const price =
    basis === "same" ? same!.price + (sameShipKnown ?? 0) : basis === "predicted" ? (predictedTotal ?? predicted!.mean ?? predicted!.price) : null;
  const sameReviewNote = same
    ? sameEvidence === "listed" ? " · 리뷰 0건(그래도 같은 물건이 이 값에 걸려 있다)" : sameEvidence === "unknown" ? " · 리뷰 수 모름" : ""
    : "";
  const basisLabel =
    basis === "same"
      ? `${SALE_BASIS_WORD.same} 최저가 · ${same!.label}${sameReviewNote}`
      : basis === "predicted"
        ? `${SALE_BASIS_WORD.predicted} · ${predicted!.label} — 시세 기준일 뿐 판매가는 최소마진가`
        : `${SALE_BASIS_WORD.unknown} — 국내에 같은 상품도 같은 종류 상품군도 확인하지 못했습니다`;
  // 기준가가 시장 배송비를 더한 합계면 그 내역을 적는다(무료배송인 우리 판매가와 비교하는 값). 배송비를 모르면 상품가 그대로라 덧붙이지 않는다
  const shipNote =
    basis === "same" && sameShipKnown != null
      ? ` · 시장 ${krw(same!.price)} + 배송비 ${krw(sameShipKnown)} = 고객 부담 합계(무료배송인 우리 판매가와 비교)`
      : basis === "predicted" && predictedTotal != null
        ? ` · 배송비 포함 합계 평균(배송비를 아는 표본 ${shippedOk!.n}/${predicted!.sampleN}건 — 무료배송인 우리 판매가와 비교)`
        : "";
  const resaleMinimum = input.resaleMinimum != null && input.resaleMinimum > 0 ? input.resaleMinimum : null;
  // 카테고리 판매수수료 — 호출부가 고른 값(lib/fees.ts), 없으면 상한. 최소마진가와 마진이 같은 요율을 쓴다.
  const fee: FeeChoice = input.fee && Number.isFinite(input.fee.rate) && input.fee.rate >= 0 && input.fee.rate < 1 ? input.fee : MAX_FEE_CHOICE;
  const base = {
    fee,
    basis,
    price,
    basisLabel,
    sampleN: basis === "predicted" ? predicted!.sampleN : null,
    samples: basis === "predicted" ? predicted!.samples.slice(0, 3) : [],
    minMarginRate: input.minMarginRate,
    resaleMinimum,
    assumptions: [
      "검색·판매처에 게시된 가격 기준입니다. 리뷰 수는 과거 구매 활동 신호이며 현재 가격의 실제 거래를 증명하지 않습니다.",
      ...(input.shippingBearer === "C" && input.shippingFee > 0 ? ["무료배송 판매 기준으로 공급처 배송비를 셀러 비용에 포함했습니다. 발주 시 선불 결제를 선택하거나 배송비를 셀러가 별도 정산해야 합니다."] : []),
      ...(basis === "same" && sameShipKnown == null ? ["비교 판매처 배송비는 미확인입니다. 게시 상품가를 보수적인 비교 하한으로 사용했습니다."] : []),
      ...(basis === "predicted" ? [predictedTotal != null
        ? `시세 기준 = 배송비 확인 표본 ${shippedOk!.n}/${predicted!.sampleN}건의 고객 부담 합계 평균입니다. 판매가는 최소마진가입니다.`
        : "시세 기준 = 유사상품 게시 상품가 평균입니다(배송비 확인 표본 부족). 판매가는 최소마진가입니다."] : []),
      `판매수수료 ${(fee.rate * 100).toFixed(1)}%(${fee.label}) + 수수료 부가세 ${(VAT_RATE * 100).toFixed(0)}%로 계산합니다. 윙 계약 요율은 미확인이며 별도 결제수수료 가산은 없습니다.`,
      "광고비·반품충당·포장/작업비·월 서비스 이용료 배부·매출 부가세 정산·소득세는 포함하지 않은 공헌이익입니다.",
    ],
  };
  const cost = input.cost != null && input.cost > 0 ? input.cost : null;
  const floor = cost != null ? minMarginPrice(cost, input.shippingFee, input.shippingBearer, input.minMarginRate, fee.rate) : null;
  // 마진 = 우리가 실제로 걸 값 기준 — 동일상품은 그 최저 합계(상한) · 같은 종류는 최소마진가(판매가)
  const sellAt = input.sellPrice != null && input.sellPrice > 0
    ? input.sellPrice
    : basis === "predicted" ? (floor != null ? Math.ceil(Math.max(floor, resaleMinimum ?? 0) / 100) * 100 : null) : price;
  const margin = cost != null && price != null && sellAt != null ? calcMargin({ sellPrice: sellAt, costPrice: cost, shippingFee: input.shippingFee, shippingBearer: input.shippingBearer, categoryFeeRate: fee.rate }) : null;
  const word = basis === "same" ? "동일상품 최저가" : "같은 종류 시세 평균";
  // 공급사 최소 재판매가 — 최소마진 문턱과 같은 자리의 판매가 하한. 그 아래 판매가는 규정 위반이라 원가와 무관하게 비추천이다.
  if (price != null && resaleMinimum != null && price < resaleMinimum) {
    return { ...base, minMarginPrice: floor, margin, judgement: "비추천", reason: `${word} ${krw(price)} < 공급사 최소 재판매가 ${krw(resaleMinimum)} — 그 값으로는 공급사 규정 위반입니다` };
  }
  if (cost == null) {
    return { ...base, minMarginPrice: null, margin: null, judgement: "판단 보류", reason: input.costNote || "원가 미확인 — 도매꾹 상세로 확인한 원가가 없습니다" };
  }
  const rate = `${Math.round(input.minMarginRate * 100)}%`;
  if (floor == null) {
    return { ...base, minMarginPrice: null, margin, judgement: "비추천", reason: `수수료와 최소마진 ${rate}를 합치면 100%를 넘어 어떤 판매가로도 맞출 수 없습니다` };
  }
  if (price == null || margin == null) {
    return { ...base, minMarginPrice: floor, margin: null, judgement: "판단 보류", reason: `${SALE_BASIS_WORD.unknown} — 판단 보류(최소마진가 ${krw(floor)}) · 등록하지 않습니다` };
  }
  return price >= floor
    ? { ...base, minMarginPrice: floor, margin, judgement: "추천", reason: `${word} ${krw(price)} ≥ 최소마진가 ${krw(floor)}(최소마진 ${rate})${shipNote}` }
    : { ...base, minMarginPrice: floor, margin, judgement: "비추천", reason: `${word} ${krw(price)} < 최소마진가 ${krw(floor)}(최소마진 ${rate})${shipNote}` };
}

/** 화면·계약용 판정 요약(ui/src/lib/api/contract/skus.ts SaleJudgementView 와 같은 모양) */
export function saleView(d: SaleDecision): {
  basis: SaleBasisKind;
  basisLabel: string;
  price: number | null;
  sampleN: number | null;
  samples: SaleSample[];
  minMarginPrice: number | null;
  judgement: SaleJudgement;
  reason: string;
  calculation: { lines: { label: string; amount: number }[]; effectiveFeeRate: number; margin: number; marginRate: number } | null;
  assumptions: string[];
} {
  return {
    basis: d.basis,
    basisLabel: d.basisLabel,
    price: d.price,
    sampleN: d.sampleN,
    samples: d.samples,
    minMarginPrice: d.minMarginPrice,
    judgement: d.judgement,
    reason: d.reason,
    calculation: d.margin ? {
      lines: [
        { label: "무료배송 판매가", amount: d.margin.sellPrice },
        { label: "상품 매입가", amount: -d.margin.costPrice },
        { label: "판매자 부담 배송비", amount: -d.margin.shippingBorne },
        { label: "판매수수료", amount: -d.margin.saleFee },
        { label: "수수료 부가세", amount: -d.margin.vat },
        ...(d.margin.returnCost ? [{ label: "반품 비용", amount: -d.margin.returnCost }] : []),
      ],
      effectiveFeeRate: d.margin.effectiveFeeRate,
      margin: d.margin.margin,
      marginRate: d.margin.marginRate,
    } : null,
    assumptions: d.assumptions ?? [],
  };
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
