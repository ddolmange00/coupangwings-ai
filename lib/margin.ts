import { PRODUCT_MARGIN_POLICY } from "./sourcingPolicy.ts";
import type { Market as DomeMarket, PriceTier as DomePriceTier, SupplyDetail as DomeSupplyDetail } from "./domeggook.ts";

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
  const sorted = [...tiers].sort((a, b) => a.qty - b.qty);
  let hit = sorted[0];
  for (const t of sorted) if (t.qty <= qty) hit = t;
  return hit.price;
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
  const cost = market === "dome" ? priceAtQty(d.priceDomeTiers, d.priceDome, qty) : priceAtQty(d.priceSupplyTiers, d.priceSupply, qty);
  if (!(cost > 0)) return { ok: false, market, reason: `원가 미확인 — 도매꾹 상세에 ${via} 공급가가 없습니다` };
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
  const borne = shippingBearer === "P" ? shippingFee : 0;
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
 * 이 가격이 **실제로 팔린 값인가** — 리뷰 수로 가른다.
 *   sold    = 리뷰 1건 이상 → 누군가 그 값에 샀다
 *   listed  = 리뷰 0건 → 올라와 있을 뿐 아무도 안 샀다(그 셀러의 등록가)
 *   unknown = 리뷰 수를 못 받았다(다나와 등 · 옛 행)
 */
export type PriceEvidence = "sold" | "listed" | "unknown";

export function priceEvidenceOf(reviewCount: number | null): PriceEvidence {
  return reviewCount == null ? "unknown" : reviewCount > 0 ? "sold" : "listed";
}

export interface SaleSample {
  title: string;
  price: number;
}

/** 배송비를 아는 표본만의 합계(가격+배송비) 중앙값 — 판정 근거 문구용. 배송비를 아는 표본이 없으면 null */
export function shippedTotalMedian(
  samples: readonly { price: number; shippingFee?: number | null }[],
): { n: number; median: number } | null {
  const totals = samples
    .filter((s) => s.shippingFee != null && s.shippingFee >= 0)
    .map((s) => s.price + (s.shippingFee ?? 0))
    .sort((a, b) => a - b);
  if (!totals.length) return null;
  const half = totals.length / 2;
  const mid = totals.length % 2 ? totals[(totals.length - 1) / 2] : (totals[half - 1] + totals[half]) / 2;
  return { n: totals.length, median: Math.round(mid) };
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
   * 국내 시장의 **정확히 같은 상품** 가격(확정 짝).
   * reviewCount = 그 시장 상품의 리뷰 수(null = 모름). 🔴 판매 흔적(리뷰 1건 이상)이 있을 때만 판매가 근거가 된다.
   * shippingFee = 그 시장 상품의 배송비(0 = 무료 · null·생략 = 모름) — 판정 문턱이 아니라 근거 문구의 합계 비교에만 쓴다.
   */
  same: { price: number; label: string; reviewCount: number | null; shippingFee?: number | null } | null;
  /**
   * 같은 종류·용도 상품군(시세 밴드)의 대표값(중앙값)과 표본.
   * soldN = 표본 중 판매 흔적(리뷰 1건 이상)이 있는 수(null = 모름). 판매 흔적 없는 동일상품을 대신하려면 1 이상이어야 한다.
   * shipped = 배송비를 아는 표본의 합계 중앙값(shippedTotalMedian · null·생략 = 배송비를 아는 표본 없음) — 근거 문구용.
   */
  predicted: {
    price: number;
    sampleN: number;
    soldN: number | null;
    samples: SaleSample[];
    label: string;
    shipped?: { n: number; median: number } | null;
  } | null;
  /**
   * 공급사 최소 재판매가(도매꾹 상세 price.resale.minimum). null·0·생략 = 공급사가 정하지 않았거나 이 단계에서 모른다
   * (목록·상품단위 대조 행은 상세를 안 봐서 모른다 — SKU 상세·초안·등록 준비가 다시 판다).
   */
  resaleMinimum?: number | null;
}

export interface SaleDecision {
  basis: SaleBasisKind;
  /** 판매가 — 동일상품가 또는 예측가. 미상이면 null. 🔴 최소마진가로 대체하지 않는다 */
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
}

const krw = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

/**
 * **판매가·판정 단일 규칙**(국내·해외 공통, 대표님 2026-09-24 · 판매 흔적 규칙 2026-09-26).
 *   판매가 ① 판매 흔적(리뷰 1건 이상) 있는 동일상품가
 *          ② 없으면 같은 종류·용도 상품군 대표값(판매가 예측) — 판매 흔적 없는 동일상품이 있을 때는 표본에 판매 흔적이 있어야 한다
 *          ③ 둘 다 없으면 미상 — 판매 흔적 없는 동일상품가는 "등록가일 뿐" 사유와 함께 판단 보류
 *   판정  판매가 < 공급사 최소 재판매가 → 비추천(규정 위반 — 원가를 몰라도) ·
 *         판매가 ≥ 최소마진가 → 추천 · 판매가 < 최소마진가 → 비추천 · 판매가 미상·원가 미확인 → 판단 보류.
 * 🔴 판매 흔적 규칙의 근거(실측 2026-09-26): 동일상품 근거 초안 196건 중 170건이 리뷰 0 등록가였고 62건은 판매 흔적 표본
 *    중앙값의 1.5배를 넘었다(도매매 24218943: 동일상품 10,200원 리뷰 0 · 판매 흔적 있는 같은 종류 6건 1,580~4,180원).
 *    아무도 안 산 값을 판매가로 쓰면 없는 이익이 만들어진다.
 * 🔴 판정 문턱은 **상품가끼리** 비교한다 — 우리 쿠팡 판매가는 배송비를 따로 받는 값이고(calcMargin 의 sellPrice 도 상품가),
 *    시장 상품가도 상품가다. 배송비를 아는 시장 상품은 합계(가격+배송비)를 근거 문구에만 함께 적는다(소비자 체감가 참고).
 * 🔴 최소마진가로 판매가를 채우지 않는다. 판정과 근거는 따로 보인다 — 비추천이어도 등록은 사람이 할 수 있다
 *    (단 재판매가 미만 판매가는 쿠팡 등록(app/api/products/create)이 거절한다 — 공급사 규정이라 사람이 풀 수 없다).
 */
export function judgeSale(input: SaleInput): SaleDecision {
  const same = input.same;
  const predicted = input.predicted;
  const sameEvidence = same ? priceEvidenceOf(same.reviewCount) : null;
  // 판매 흔적 없는 동일상품이 있으면 예측도 판매 흔적 있는 표본이어야 대신 선다. 동일상품이 없으면 예측 규칙 그대로(2026-09-24).
  const predictedUsable = predicted != null && (same == null || (predicted.soldN ?? 0) > 0);
  const basis: SaleBasisKind = same && sameEvidence === "sold" ? "same" : predictedUsable ? "predicted" : "unknown";
  /**
   * 🔴 2026-10-01 무료배송 등록(대표님 "(라)") — 우리 쿠팡 판매가는 공급사 배송비를 품는다(배송비를 따로 받지 않는다).
   *    고객이 비교하는 값은 시장 상품의 **가격 + 배송비 합계**다. 배송비를 아는 시장 상품은 합계로, 모르면 상품가 그대로
   *    (배송비 0 으로 본다 — 판매가를 높게 잡지 않는 쪽). 예측은 배송비를 아는 표본이 절반(최소 3건) 이상일 때만 합계 중앙값.
   */
  const sameShipKnown = same?.shippingFee != null && same.shippingFee >= 0 ? same.shippingFee : null;
  const predictedTotal =
    predicted?.shipped && predicted.shipped.n >= Math.max(3, Math.ceil(predicted.sampleN / 2)) ? predicted.shipped.median : null;
  const price =
    basis === "same" ? same!.price + (sameShipKnown ?? 0) : basis === "predicted" ? (predictedTotal ?? predicted!.price) : null;
  // 판매가 근거에서 뺀 동일상품 — 왜 뺐는지를 근거 문구에 남긴다(조용히 버리지 않는다)
  const unsoldSame =
    same && basis !== "same"
      ? `동일상품 ${same.label} ${krw(same.price)}은 ${
          sameEvidence === "listed" ? "판매 흔적 없음(리뷰 0건) — 등록가일 뿐" : "판매 흔적 미확인(리뷰 수를 받지 못함)"
        }이라 판매가 근거가 아닙니다`
      : null;
  const unsoldPredicted =
    unsoldSame && predicted && !predictedUsable
      ? ` · 같은 종류 상품 ${predicted.sampleN}건도 판매 흔적이 ${predicted.soldN == null ? "확인되지 않았습니다" : "없습니다"}`
      : "";
  const basisLabel =
    basis === "same"
      ? `${SALE_BASIS_WORD.same} · ${same!.label}`
      : basis === "predicted"
        ? `${SALE_BASIS_WORD.predicted} · ${predicted!.label}${unsoldSame ? ` · ${unsoldSame}` : ""}`
        : unsoldSame
          ? `${SALE_BASIS_WORD.unknown} — ${unsoldSame}${unsoldPredicted}`
          : `${SALE_BASIS_WORD.unknown} — 국내에 같은 상품도 같은 종류 상품군도 확인하지 못했습니다`;
  // 판매가가 시장 배송비를 더한 합계면 그 내역을 적는다(무료배송인 우리 판매가와 비교하는 값). 배송비를 모르면 상품가 그대로라 덧붙이지 않는다
  const shipNote =
    basis === "same" && sameShipKnown != null
      ? ` · 시장 ${krw(same!.price)} + 배송비 ${krw(sameShipKnown)} = 고객 부담 합계(무료배송인 우리 판매가와 비교)`
      : basis === "predicted" && predictedTotal != null
        ? ` · 배송비 포함 합계 중앙값(배송비를 아는 표본 ${predicted!.shipped!.n}/${predicted!.sampleN}건 — 무료배송인 우리 판매가와 비교)`
        : "";
  const resaleMinimum = input.resaleMinimum != null && input.resaleMinimum > 0 ? input.resaleMinimum : null;
  const base = {
    basis,
    price,
    basisLabel,
    sampleN: basis === "predicted" ? predicted!.sampleN : null,
    samples: basis === "predicted" ? predicted!.samples.slice(0, 3) : [],
    minMarginRate: input.minMarginRate,
    resaleMinimum,
  };
  const cost = input.cost != null && input.cost > 0 ? input.cost : null;
  const floor = cost != null ? minMarginPrice(cost, input.shippingFee, input.shippingBearer, input.minMarginRate) : null;
  const margin = cost != null && price != null ? calcMargin({ sellPrice: price, costPrice: cost, shippingFee: input.shippingFee, shippingBearer: input.shippingBearer }) : null;
  const word = basis === "same" ? "동일상품가" : "예측가";
  // 공급사 최소 재판매가 — 최소마진 문턱과 같은 자리의 판매가 하한. 그 아래 판매가는 규정 위반이라 원가와 무관하게 비추천이다.
  if (price != null && resaleMinimum != null && price < resaleMinimum) {
    return { ...base, minMarginPrice: floor, margin, judgement: "비추천", reason: `${word} ${krw(price)} < 공급사 최소 재판매가 ${krw(resaleMinimum)} — 그 값으로는 공급사 규정 위반입니다` };
  }
  if (cost == null) {
    return { ...base, minMarginPrice: null, margin: null, judgement: "판단 보류", reason: input.costNote || "원가 미확인 — 도매꾹 상세로 확인한 원가가 없습니다" };
  }
  if (price == null || margin == null) {
    const why = unsoldSame
      ? sameEvidence === "listed"
        ? "판매 흔적 없음 — 동일상품가는 등록가일 뿐"
        : "판매 흔적 미확인 — 동일상품의 리뷰 수를 모름"
      : SALE_BASIS_WORD.unknown;
    return { ...base, minMarginPrice: floor, margin: null, judgement: "판단 보류", reason: `${why} — 판단 보류${floor != null ? `(최소마진가 ${krw(floor)})` : ""}` };
  }
  const rate = `${Math.round(input.minMarginRate * 100)}%`;
  if (floor == null) {
    return { ...base, minMarginPrice: null, margin, judgement: "비추천", reason: `수수료와 최소마진 ${rate}를 합치면 100%를 넘어 어떤 판매가로도 맞출 수 없습니다` };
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
