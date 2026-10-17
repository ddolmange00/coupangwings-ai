import type { DatabaseSync } from "node:sqlite";
import { calcMargin, minMarginPrice, VAT_RATE, type FeeChoice, type SaleDecision } from "./margin.ts";

/**
 * **추천 판매가** — 원가 분해 + 시장 근거 → 등록할 판매가·정가·기대 이익·최소 수익가·시장 위치·근거(CP-35, 2026-10-10).
 *
 * 대표님 목표: "키워드 발굴 → 상품 소싱 → 정확한 마진 → 추천 판매가 세팅". 원칙: 수익 지향 — 근거 없는 감액을 겹겹이 두지 않되,
 * 없는 이익은 보이지 않는다.
 *
 * 규칙(대표님 2026-10-18 재확정 — 판정 lib/margin.ts judgeSale 이 고른 기준가 = anchor 위에서만 돈다):
 *   ① 동일상품 — 고객은 같은 물건의 '가격 + 배송비' 합계를 비교한다. 무료배송인 우리 판매가를 동일상품 **최저** 합계보다
 *      **100원 단위로 한 칸 아래**에 건다. 그 값이 최소 수익가(판매 방식별 최소마진 — 위탁 10% · 사입 15%) 아래면 최저 합계와 같은 값까지만, 그것도 안 되면
 *      추천가 없음 = 등록하지 않는다. 리뷰 수와 무관하다(리뷰 0 이어도 같은 물건이 그 값에 걸려 있다).
 *   ② 동일상품 없음(같은 종류 상품군만) — 🔴 시세 중앙값·평균에 걸지 않는다. **최소 수익가(최소마진가)에 건다.**
 *      같은 종류 시세 평균은 확인만 한다 — 최소마진가가 평균보다 비싸면 이길 수 없으니 추천가 없음(등록하지 않는다).
 *   ③ 판매가 미상 — 추천가 없음(등록하지 않는다).
 *   최소 수익가 = max(최소마진가(카테고리 수수료 · VAT 포함), 공급사 최소 재판매가). 등록가는 100원 단위로 올린다.
 *   정가(할인 전 가격) = 근거 있는 기준가가 있을 때만 판매가보다 높게 — 없으면 판매가와 같다(허위 할인 표시 방지).
 *   광고비 = 마진에서 빼지 않는다(대표님 2026-09-21: "광고하는 게 아니라 상품 등록을 하는 건데" — 입찰가는 수익성 증거).
 *            입찰가가 있으면 '광고 집행 시' 시나리오를 [가정]으로 따로 보이고, 없으면 "광고비 미확인 — 가정 없음"이다(10% 통설을 몰래 쓰지 않는다).
 *   반품 = 실측 반품률이 없으면 적용하지 않고 그렇다고 적는다(업계 사례를 기본값으로 쓰지 않는다 — lib/margin.ts calcAdvanced 와 같은 원칙).
 */

/** 등록가 단위(원) — 코드베이스의 등록가 관례(lib/productResolve.ts suggestedPrice 의 100원 올림)를 따른다 */
export const PRICE_UNIT = 100;
/** 예측가 폭 — lib/productResolve.ts PRICE_SPREAD 와 같은 ±5%(대표님 "2000원이면 1900~2100") */
export const PRICE_BAND_SPREAD = 0.05;
/**
 * 가격 규칙 판 — 등록 관문(app/api/products/create)이 이 판으로 만든 추천가만 받는다.
 * 2026-10-18: 동일상품 최저가 아래 · 없으면 최소마진가 · 최소마진 위탁 10%·사입 15%(이전 판의 시세 중앙값 초안은 다시 만들어야 등록된다).
 */
export const PRICING_RULE = "2026-10-18";

/** 쿠팡 판매가 입력 단위(10원) — 동일상품 최저 합계와 같은 값(무승부)을 걸 때 이 단위로 내린다 */
export const SALE_PRICE_STEP = 10;
const up = (n: number) => Math.ceil(n / PRICE_UNIT) * PRICE_UNIT;
const down10 = (n: number) => Math.floor(n / SALE_PRICE_STEP) * SALE_PRICE_STEP;
const up10 = (n: number) => Math.ceil(n / SALE_PRICE_STEP) * SALE_PRICE_STEP;
const krw = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

export interface PricingInput {
  /** 확정 원가(개당 · lib/margin.ts purchaseCost). 원가 미확인이면 추천가를 만들지 않는다(호출부가 부르지 않는다) */
  cost: number;
  shippingFee: number;
  shippingBearer: string;
  fee: FeeChoice;
  minMarginRate: number;
  resaleMinimum?: number | null;
  /** 판정 결과 — basis·price(배송비 포함 비교 합계)가 anchor 다 */
  decision: Pick<SaleDecision, "basis" | "price" | "basisLabel">;
  /** 동일상품 판매처가 쿠팡이었나(다나와 판매처 목록의 쿠팡 게시가) — 근거 문장에만 쓴다 */
  sameIsCoupang?: boolean;
  /** 같은 종류 상품군 분포(근거 문장·위치용). 판정이 합계 중앙값을 썼으면 합계 분포를 넘긴다 */
  band?: { sampleN: number; low: number | null; median: number | null; high: number | null } | null;
  /** 실측 반품률(0~1)과 반품 왕복 배송비. 없으면 미적용 */
  returns?: { rate: number | null; roundTripFee: number | null } | null;
  /** 광고 시나리오 재료 — 키워드 입찰가와 전환율 가정(settings.adCvr) */
  ad?: { bid: number | null; bidLabel: string; cvr: number | null } | null;
  /** 근거 있는 기준가(예: 공급사가 정한 소비자가). 없으면 정가 = 판매가 */
  referencePrice?: { price: number; label: string } | null;
}

export interface AdScenario {
  /** assumed = 입찰가와 전환율 가정으로 계산 · none = 입찰가가 없어 가정하지 않음 */
  status: "assumed" | "none";
  /** 🔴 항상 false — 추천가의 기대 이익에서 빼지 않는다(대표님 2026-09-21) */
  includedInMargin: false;
  bid: number | null;
  cvr: number | null;
  /** 주문 1건당 광고비 = 입찰가 ÷ 전환율 */
  perOrder: number | null;
  /** 광고를 집행했다면의 개당 이익·마진율 */
  marginAfterAd: number | null;
  marginRateAfterAd: number | null;
  note: string;
}

export interface PriceRecommendation {
  /** 이 추천가를 만든 가격 규칙 판(PRICING_RULE). 없으면 옛 규칙(시세 중앙값) 초안이다 */
  rule?: string;
  /** 추천 판매가(무료배송 · 쿠팡 등록가). 근거가 없거나 최소 수익가를 못 맞추면 null */
  salePrice: number | null;
  /** 정가(할인 전 가격) — 근거 있는 기준가가 없으면 salePrice 와 같다 */
  originalPrice: number | null;
  originalPriceNote: string;
  /** 걸 수 있는 폭(하단 ≥ 최소 수익가) */
  range: { low: number; high: number } | null;
  /** 최소 수익가(원 단위 문턱) — 이 아래로 팔면 최소마진 미달 또는 공급사 규정 위반 */
  minViablePrice: number | null;
  floorBinding: "margin" | "resale" | null;
  /** 추천가로 팔 때의 공헌이익(광고 전). 추천가가 없으면 null */
  expected: {
    margin: number;
    marginRate: number;
    breakEvenPrice: number;
    effectiveFeeRate: number;
    lines: { label: string; amount: number }[];
  } | null;
  fee: FeeChoice;
  /** 시장 대비 위치 — anchor = 판정이 고른 비교 합계 */
  position: { anchor: number | null; diff: number | null; label: string };
  ad: AdScenario;
  returns: { applied: boolean; note: string };
  /** 사람이 읽는 근거 — 화면에 그대로 */
  reasons: string[];
}

function adScenario(ad: PricingInput["ad"], salePrice: number | null, margin: number | null): AdScenario {
  const bid = ad?.bid != null && Number.isFinite(ad.bid) && ad.bid > 0 ? ad.bid : null;
  const cvr = ad?.cvr != null && Number.isFinite(ad.cvr) && ad.cvr > 0 && ad.cvr <= 1 ? ad.cvr : null;
  const base = { includedInMargin: false as const, bid, cvr };
  if (bid == null) {
    return { ...base, status: "none", perOrder: null, marginAfterAd: null, marginRateAfterAd: null, note: "광고비 미확인 — 이 키워드의 광고 입찰가가 없어 광고비를 가정하지 않았습니다(통설 10%도 적용하지 않음)" };
  }
  if (cvr == null) {
    return { ...base, status: "none", perOrder: null, marginAfterAd: null, marginRateAfterAd: null, note: `광고 입찰가 ${krw(bid)}은 있으나 전환율 가정이 없어 광고비를 계산하지 않았습니다` };
  }
  const perOrder = Math.round(bid / cvr);
  const after = margin != null ? margin - perOrder : null;
  return {
    ...base,
    status: "assumed",
    perOrder,
    marginAfterAd: after,
    marginRateAfterAd: after != null && salePrice ? after / salePrice : null,
    note:
      `[가정] 광고 집행 시 주문당 광고비 ${krw(perOrder)} = ${ad!.bidLabel} ${krw(bid)} ÷ 전환율 ${(cvr * 100).toFixed(1)}%(설정 adCvr)` +
      ` — 네이버 검색광고 입찰가라 쿠팡 광고 CPC가 아닙니다 · 추천가 마진에서 빼지 않았습니다(입찰가는 수익성 증거)`,
  };
}

/** 추천 판매가 — 파일 머리 규칙 그대로. 순수 함수 */
export function recommendPrice(input: PricingInput): PriceRecommendation {
  const { cost, shippingFee, shippingBearer, fee, minMarginRate } = input;
  const reasons: string[] = [];
  const rr = input.returns?.rate;
  const returnApplied = rr != null && Number.isFinite(rr) && rr > 0 && (input.returns?.roundTripFee ?? 0) > 0;
  const returns = returnApplied
    ? { applied: true, note: `반품 충당 = 실측 반품률 ${(rr! * 100).toFixed(1)}% × 왕복 배송비 ${krw(input.returns!.roundTripFee!)}` }
    : { applied: false, note: "반품 충당 미적용 — 이 계정의 실측 반품률이 없습니다(업계 사례를 기본값으로 쓰지 않음)" };
  const marginAt = (price: number) =>
    calcMargin({
      sellPrice: price,
      costPrice: cost,
      shippingFee,
      shippingBearer,
      categoryFeeRate: fee.rate,
      ...(returnApplied ? { returnFee: input.returns!.roundTripFee!, returnRate: rr! } : {}),
    });

  // 최소 수익가 — 최소마진가(카테고리 수수료)와 공급사 최소 재판매가 중 높은 쪽
  const marginFloor = cost > 0 ? minMarginPrice(cost, shippingFee, shippingBearer, minMarginRate, fee.rate) : null;
  const resale = input.resaleMinimum != null && input.resaleMinimum > 0 ? input.resaleMinimum : null;
  const floorBinding: PriceRecommendation["floorBinding"] =
    marginFloor == null && resale == null ? null : resale != null && (marginFloor == null || resale > marginFloor) ? "resale" : "margin";
  const minViable = floorBinding === "resale" ? resale : marginFloor;
  if (marginFloor == null) reasons.push(`수수료와 최소마진 ${Math.round(minMarginRate * 100)}%를 합치면 100%를 넘어 어떤 판매가로도 맞출 수 없습니다`);
  else reasons.push(
    `최소 수익가 ${krw(minViable!)} — ${floorBinding === "resale" ? `공급사 최소 재판매가(최소마진가 ${krw(marginFloor)}보다 높음)` : `최소마진 ${Math.round(minMarginRate * 100)}% 문턱`}` +
      ` · 판매수수료 ${(fee.rate * 100).toFixed(1)}% + 부가세 = 실효 ${(fee.rate * (1 + VAT_RATE) * 100).toFixed(2)}%(${fee.label})`,
  );

  const anchor = input.decision.price;
  const basis = input.decision.basis;
  let salePrice: number | null = null;
  let range: PriceRecommendation["range"] = null;
  let positionLabel = "";

  if (minViable != null && anchor != null && anchor > 0 && basis === "same") {
    const where = input.sameIsCoupang ? "쿠팡 게시가" : "동일상품";
    const beat = up(anchor) - PRICE_UNIT;
    if (beat >= minViable && beat > 0) {
      salePrice = beat;
      range = { low: Math.min(up(minViable), beat), high: beat };
      positionLabel = `${where} 합계 ${krw(anchor)}보다 ${krw(anchor - beat)} 낮음 — 가격 비교에서 이기는 가장 높은 ${PRICE_UNIT}원 단위 값`;
      reasons.push(`${input.decision.basisLabel} · 고객 부담 합계 ${krw(anchor)} 바로 아래(${krw(beat)})에 겁니다 — 이기는 데 필요한 만큼만 낮춥니다`);
    } else if (anchor >= minViable) {
      // 쿠팡 입력 단위(10원)로 맞춘다 — 합계 이하 10원 단위가 최소 수익가 아래면 최소 수익가를 10원 올림(합계와 9원 이내)
      salePrice = Math.max(down10(anchor), up10(minViable));
      range = { low: salePrice, high: salePrice };
      positionLabel = `${where} 합계 ${krw(anchor)}와 같음 — 최소 수익가 때문에 더 낮출 수 없습니다`;
      reasons.push(`${where} 합계 ${krw(anchor)}보다 낮추면 최소 수익가(${krw(minViable)}) 아래라 같은 값에 겁니다(무승부 · 이길 여지 없음)`);
    } else {
      positionLabel = `${where} 합계 ${krw(anchor)} < 최소 수익가 ${krw(minViable)}`;
      reasons.push(`동일상품 합계 ${krw(anchor)}가 최소 수익가 ${krw(minViable)}보다 낮아 이기면서 남길 값이 없습니다 — 추천가 없음`);
    }
  } else if (minViable != null && anchor != null && anchor > 0 && basis === "predicted") {
    // 🔴 최소마진가에 건다 — 시세 평균은 넘지 않는지 확인만 한다(대표님 2026-10-18)
    const target = up(minViable);
    const b = input.band;
    if (target <= anchor) {
      salePrice = target;
      range = { low: target, high: target };
      positionLabel = `최소마진가 ${krw(target)} — 같은 종류 시세 평균 ${krw(anchor)}보다 ${krw(anchor - target)} 낮음` +
        (b?.low != null && b.high != null ? ` · 시장 ${krw(b.low)}~${krw(b.high)}(${b.sampleN}건)` : "");
      reasons.push(`${input.decision.basisLabel} · 동일상품이 없어 ${floorBinding === "resale" ? "공급사 최소 재판매가" : "최소마진가"}(${krw(target)})에 겁니다 — 시세 평균 ${krw(anchor)}은 기준으로만 봅니다`);
    } else {
      positionLabel = `최소마진가 ${krw(target)} > 같은 종류 시세 평균 ${krw(anchor)}`;
      reasons.push(`최소마진가 ${krw(target)}가 같은 종류 시세 평균 ${krw(anchor)}보다 비쌉니다 — 이길 값이 없어 추천가 없음(등록하지 않음)`);
    }
  } else if (basis === "unknown" || anchor == null) {
    positionLabel = "판매가 근거 없음";
    reasons.push(`판매가 근거가 없어 추천가를 만들지 않습니다 — 최소 수익가${minViable != null ? ` ${krw(minViable)}` : ""}는 판매가가 아닙니다`);
  }

  const m = salePrice != null ? marginAt(salePrice) : null;
  const expected = m
    ? {
        margin: m.margin,
        marginRate: m.marginRate,
        breakEvenPrice: m.breakEvenPrice,
        effectiveFeeRate: m.effectiveFeeRate,
        lines: [
          { label: "무료배송 판매가", amount: m.sellPrice },
          { label: "상품 매입가", amount: -m.costPrice },
          { label: "판매자 부담 배송비", amount: -m.shippingBorne },
          { label: `판매수수료 ${(fee.rate * 100).toFixed(1)}%`, amount: -m.saleFee },
          { label: "수수료 부가세", amount: -m.vat },
          ...(m.returnCost ? [{ label: "반품 충당(실측)", amount: -m.returnCost }] : []),
        ],
      }
    : null;
  if (expected) reasons.push(`추천가 ${krw(salePrice!)} 기준 개당 ${krw(expected.margin)} · 마진 ${(expected.marginRate * 100).toFixed(1)}%(광고 전 공헌이익)`);

  const ref = input.referencePrice;
  const refOk = salePrice != null && ref != null && Number.isFinite(ref.price) && ref.price > salePrice;
  return {
    rule: PRICING_RULE,
    salePrice,
    originalPrice: salePrice == null ? null : refOk ? ref!.price : salePrice,
    originalPriceNote: refOk
      ? `정가 ${krw(ref!.price)} — ${ref!.label}`
      : "할인 표시 근거(공급사 소비자가·이전 판매가)가 없어 정가 = 판매가입니다 — 근거 없는 할인율은 표시하지 않습니다",
    range,
    minViablePrice: minViable,
    floorBinding,
    expected,
    fee,
    position: { anchor: anchor ?? null, diff: salePrice != null && anchor != null ? salePrice - anchor : null, label: positionLabel },
    ad: adScenario(input.ad, salePrice, expected?.margin ?? null),
    returns,
    reasons,
  };
}

/**
 * 키워드의 최신 광고 입찰가(keyword_daily bid3 우선, 없으면 bid1 — lib/adCost.ts keywordMerit 와 같은 관례).
 * 🔴 네이버 검색광고 순위별 입찰가다. 쿠팡 광고 CPC 가 아니고, 우리 비용도 아니다 — 시나리오 재료로만 쓴다.
 */
export function readKeywordAdBid(db: DatabaseSync, keyword: string): { bid: number; label: string } | null {
  const k = keyword.trim();
  if (!k) return null;
  try {
    const row = db
      .prepare(
        "SELECT bid1, bid3, snapshot_date FROM keyword_daily WHERE keyword = ? AND (bid3 IS NOT NULL OR bid1 IS NOT NULL) ORDER BY snapshot_date DESC LIMIT 1",
      )
      .get(k) as { bid1: number | null; bid3: number | null; snapshot_date: string } | undefined;
    if (!row) return null;
    const bid = row.bid3 ?? row.bid1;
    if (bid == null || !(bid > 0)) return null;
    return { bid, label: `네이버 검색광고 ${row.bid3 != null ? "3위" : "1위"} 입찰가(${row.snapshot_date} «${k}»)` };
  } catch {
    return null;
  }
}

/**
 * 초안에 추천가를 싣는다 — lib/sourcingRun.ts 가 draftFrom 직후에 부른다(자동 소싱·SKU 하나 초안 공통).
 *   추천가가 있으면 price.low/mid/high 와 marginRate 를 추천가 기준으로 바꾸고, 근거 전체를 evidence.pricing 에 남긴다.
 *   추천가가 없으면(판매가 근거 없음·최소 수익가 미달) 가격은 draftFrom 그대로 두고 evidence.pricing 으로 "왜 없나"만 남긴다.
 * 🔴 price.floor(손익분기·최소마진 문턱)는 건드리지 않는다 — 초안 판정(judgeDraftSale)의 문턱 자리다.
 * 🔴 evidence 는 통째로 JSON 저장(lib/productDraft.ts saveDraft)이라 pricing 이 그대로 남는다.
 */
export function applyPriceRecommendation<
  D extends { price: { low: number; mid: number; high: number; floor: number }; marginRate: number | null; evidence: object },
>(draft: D, rec: PriceRecommendation | null | undefined): D;
export function applyPriceRecommendation<
  D extends { price: { low: number; mid: number; high: number; floor: number }; marginRate: number | null; evidence: object },
>(draft: D | null, rec: PriceRecommendation | null | undefined): D | null;
export function applyPriceRecommendation<
  D extends { price: { low: number; mid: number; high: number; floor: number }; marginRate: number | null; evidence: object },
>(draft: D | null, rec: PriceRecommendation | null | undefined): D | null {
  if (!draft || !rec) return draft;
  const evidence = { ...draft.evidence, pricing: rec };
  if (rec.salePrice == null || !rec.expected || !rec.range) return { ...draft, evidence };
  return {
    ...draft,
    price: { low: rec.range.low, mid: rec.salePrice, high: Math.max(rec.range.high, rec.salePrice), floor: draft.price.floor },
    marginRate: rec.expected.marginRate,
    evidence,
  };
}
