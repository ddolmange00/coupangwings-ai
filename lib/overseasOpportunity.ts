import {
  landedCost,
  proxyLandedCost,
  stockLandedCost,
  type CostLine,
  type FxBasis,
  type ProxyCostInput,
  type ProxyCostOk,
  type StockCostInput,
  type StockCostOk,
} from "./importCost.ts";
import { judgeSale, saleView, type FeeChoice, type SaleDecision } from "./margin.ts";
import {
  SELLING_PLATFORMS,
  type SourceItem,
} from "./multiSource.ts";
import { recommendPrice, type PriceRecommendation } from "./pricing.ts";
import { PRODUCT_MARGIN_POLICY } from "./sourcingPolicy.ts";
// 🔴 시장 분포(중앙값·사분위)와 가격격차 배수는 상품 단계(productResolve)와 같은 잣대를 쓴다 —
//    따로 구현하면 짝수 표본 중앙값처럼 두 화면이 다른 숫자를 낸다. (값 import 는 전부 클라이언트 안전: node:sqlite 는 type 뿐)
import { IMPLAUSIBLE_RATIO, marketPriceEvidence } from "./productResolve.ts";

/**
 * 운영자가 붙인 **국내 동일상품** 근거(CP-28). 🔴 키워드 시세(market)에서 뽑지 않는다 — 키워드 단어 일치라 다른 물건이 섞인다.
 * 판매 흔적(리뷰 1건 이상)이 있어야 판매가 근거가 된다(judgeSale 규칙 그대로). 리뷰 0·모름이면 판단 보류가 유지된다.
 */
export interface DomesticSameEvidence {
  /** 국내 판매처 상품 주소(http·https) */
  url: string;
  /** 게시 판매가(원) */
  price: number;
  /** 리뷰 수 — null = 모름 */
  reviewCount: number | null;
  /** 배송비(원). 0 = 무료, null·생략 = 모름 */
  shippingFee?: number | null;
  title?: string | null;
}

/** 방식별 판정 재료 — 모두 선택. 없으면 미입력으로 표시하고 원가는 하한이 된다 */
export interface OverseasAssessOptions {
  /** 카테고리 판매수수료(lib/fees.ts keywordCategoryFee). 없으면 상한 10.9% */
  fee?: FeeChoice | null;
  same?: DomesticSameEvidence | null;
  /** USD 1달러 = 원(lib/fx.ts). 구매대행 소액면세 판정에 필요 — 없으면 판정 미확인 */
  usdKrw?: number | null;
  /** 환율 시점 — 없으면 상품 수집 시각 */
  fxAsOf?: string | null;
  /** 운영자가 확인한 판매처 배송비(현지 통화 · 무료 0) — 스냅샷 값(item.shippingPrice)을 덮는다. null·생략 = 스냅샷 값 */
  platformShipping?: number | null;
  proxy?: Partial<Pick<ProxyCostInput, "forwarderKrw" | "unitsPerOrder" | "shipFrom" | "listClearanceExcluded" | "taxBearer" | "vatBasis">>;
  stock?: Partial<Pick<StockCostInput, "orderQty" | "freightKrw" | "insuranceKrw" | "customsFeeKrw" | "inboundKrw">> & {
    /** 국내 출고 택배비(원, 개당) — 무료배송 판매라 판매자 부담. null = 미입력 */
    outboundShipKrw?: number | null;
  };
}

type JudgeView = ReturnType<typeof saleView>;

/** 방식 하나의 원가·판정·추천가 */
export interface OverseasModeAssessment {
  mode: "overseas_proxy" | "overseas_stock";
  /** 판정에 넣은 판매 1건 원가. 계산 못 하면 null */
  costKrw: number | null;
  /** 원가 분해 — 줄마다 확인·가정·미확인 */
  breakdown: CostLine[];
  warnings: string[];
  judge: JudgeView;
  /** 추천 판매가(lib/pricing.ts recommendPrice) — 원가 미확인·구매자 세금 부담이면 null */
  pricing: PriceRecommendation | null;
  /** 구매대행: 소액면세 판정 · 구매자 세금 부담 여부 */
  deMinimis?: ProxyCostOk["deMinimis"];
  customerPaysTax?: boolean;
  /** 사입: 로트 수량·운전자본 */
  lot?: { qty: number; moq: number; workingCapitalKrw: number; vatPrepayKrw: number };
}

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
  /** 판매가 근거·판정 — 국내와 같은 단일 규칙(lib/margin.ts judgeSale). 원가 = 수입원가(단품 CIF+관세 — 예전 기준) */
  judge: ReturnType<typeof saleView>;
  /** 판정에 쓴 운영자 동일상품 근거(없으면 null) */
  same: DomesticSameEvidence | null;
  /** 방식별(구매대행·사입) 원가 분해·판정·추천가(CP-28) */
  modes: { overseas_proxy: OverseasModeAssessment; overseas_stock: OverseasModeAssessment };
}

function shippingKrw(item: SourceItem): number | null {
  if (item.shippingPrice == null) return null;
  if (item.currency === "KRW") return Math.round(item.shippingPrice);
  if (item.fxRate != null && item.fxRate > 0) {
    return Math.round(item.shippingPrice * item.fxRate);
  }
  return null;
}

/** 운영자 입력 동일상품 — 주소·가격이 성하지 않으면 버린다(판정 근거로 쓰지 않는다) */
export function validSame(same: DomesticSameEvidence | null | undefined): DomesticSameEvidence | null {
  if (!same) return null;
  if (!/^https?:\/\//i.test(same.url ?? "")) return null;
  if (!Number.isFinite(same.price) || same.price <= 0) return null;
  const reviewCount = same.reviewCount != null && Number.isFinite(same.reviewCount) && same.reviewCount >= 0 ? Math.floor(same.reviewCount) : null;
  const shippingFee = same.shippingFee != null && Number.isFinite(same.shippingFee) && same.shippingFee >= 0 ? Math.round(same.shippingFee) : null;
  return { url: same.url, price: Math.round(same.price), reviewCount, shippingFee, title: same.title ?? null };
}

function sameInput(same: DomesticSameEvidence | null): Parameters<typeof judgeSale>[0]["same"] {
  if (!same) return null;
  let host = same.url;
  try {
    host = new URL(same.url).hostname.replace(/^www\./, "");
  } catch {
    // validSame 이 주소 모양을 봤다 — 여기 오면 원문 그대로 라벨에 쓴다
  }
  const label = `운영자 확인 국내 동일상품 ${same.title ? `«${same.title}» ` : ""}(${host} · 리뷰 ${same.reviewCount ?? "모름"})`;
  return { price: same.price, label, reviewCount: same.reviewCount, shippingFee: same.shippingFee ?? null };
}

/** 1688·타오바오는 현지 배대지를 거친다. 알리·테무는 한국 직배송으로 본다(가정) */
const NEEDS_FORWARDER = new Set(["1688", "taobao"]);

function fxOf(item: SourceItem, opts: OverseasAssessOptions): FxBasis | null {
  const cur = (item.currency || "").toUpperCase();
  const rate =
    cur === "KRW"
      ? 1
      : item.fxRate != null && item.fxRate > 0
        ? item.fxRate
        : item.priceKrw != null && item.priceKrw > 0 && item.priceMin > 0
          ? item.priceKrw / item.priceMin
          : null;
  if (rate == null) return null;
  return {
    currency: cur || "?",
    rate,
    usdKrw: cur === "USD" ? rate : opts.usdKrw != null && opts.usdKrw > 0 ? opts.usdKrw : null,
    asOf: opts.fxAsOf ?? item.collectedAt ?? null,
  };
}

function decide(cost: number | null, costNote: string | null, shippingFee: number, opts: OverseasAssessOptions, minMarginRate: number): SaleDecision {
  return judgeSale({
    cost,
    costNote,
    shippingFee,
    shippingBearer: "C",
    minMarginRate,
    same: sameInput(validSame(opts.same)),
    predicted: null,
    fee: opts.fee ?? null,
  });
}

function priced(cost: number | null, shippingFee: number, d: SaleDecision, minMarginRate: number): PriceRecommendation | null {
  if (cost == null || cost <= 0 || !d.fee) return null;
  return recommendPrice({ cost, shippingFee, shippingBearer: "C", fee: d.fee, minMarginRate, decision: d });
}

function proxyAssessment(item: SourceItem, opts: OverseasAssessOptions, minMarginRate: number): OverseasModeAssessment {
  const fx = fxOf(item, opts);
  const r = fx
    ? proxyLandedCost({
        unitPrice: item.priceMin,
        unitsPerOrder: opts.proxy?.unitsPerOrder,
        fx,
        platformShipping: item.shippingPrice,
        forwarderKrw: opts.proxy?.forwarderKrw ?? null,
        forwarderNeeded: NEEDS_FORWARDER.has(item.platform),
        shipFrom: opts.proxy?.shipFrom ?? "CN",
        listClearanceExcluded: opts.proxy?.listClearanceExcluded,
        hint: [item.title, item.category].filter(Boolean).join(" "),
        taxBearer: opts.proxy?.taxBearer,
        vatBasis: opts.proxy?.vatBasis,
      })
    : { ok: false as const, mode: "overseas_proxy" as const, reason: "환율이 없어 원화 원가를 계산할 수 없습니다" };
  const cost = r.ok ? r.cost : null;
  const d = decide(cost, r.ok ? null : `구매대행 원가 미확인 — ${r.reason}`, 0, opts, minMarginRate);
  const judge = saleView(d);
  let pricing = priced(cost, 0, d, minMarginRate);
  if (r.ok) {
    judge.assumptions = [
      ...judge.assumptions,
      r.vatBasis === "full_sale"
        ? "구매대행 매출 부가세 차이(해외 매입분 ÷ 11)를 원가에 넣었습니다 — 대행수수료 과세가 인정되면 빠집니다(세무 확인 전 보수 기준)."
        : "구매대행 매출 부가세는 대행수수료만 과세로 보았습니다(국세청 해석 — 증빙 소명 필요).",
      "배대지 요금은 현지 창고 → 한국 → 고객 배송까지 포함으로 봅니다(가정).",
    ];
    if (r.customerPaysTax) {
      // 구매자가 통관 때 세금을 따로 낸다 — 같은 상품을 국내에서 사는 것과 비교가 안 된다. 등록 비추천
      judge.judgement = "비추천";
      judge.reason = `주문 1건 상품가 USD ${r.deMinimis.goodsUsd!.toFixed(2)} > 소액면세 한도 USD ${r.deMinimis.limitUsd} — 구매자가 관·부가세를 따로 냅니다(관부가세 포함 판매로 바꾸면 원가에 포함해 다시 판정)`;
      pricing = null;
    } else if (r.deMinimis.status === "unknown" && judge.judgement === "추천") {
      judge.judgement = "판단 보류";
      judge.reason = `소액면세 판정 불가(USD 환율 없음) — ${judge.reason}`;
    }
  }
  return {
    mode: "overseas_proxy",
    costKrw: cost,
    breakdown: r.ok ? r.lines : [],
    warnings: r.ok ? r.warnings : [r.reason],
    judge,
    pricing,
    ...(r.ok ? { deMinimis: r.deMinimis, customerPaysTax: r.customerPaysTax } : {}),
  };
}

function stockAssessment(item: SourceItem, opts: OverseasAssessOptions, minMarginRate: number): OverseasModeAssessment {
  const fx = fxOf(item, opts);
  const st = opts.stock ?? {};
  const r: StockCostOk | { ok: false; reason: string } = fx
    ? stockLandedCost({
        unitPrice: item.priceMin,
        fx,
        moq: item.minOrderQty,
        orderQty: st.orderQty,
        platformShipping: item.shippingPrice,
        freightKrw: st.freightKrw ?? null,
        insuranceKrw: st.insuranceKrw,
        customsFeeKrw: st.customsFeeKrw ?? null,
        inboundKrw: st.inboundKrw ?? null,
        hint: [item.title, item.category].filter(Boolean).join(" "),
      })
    : { ok: false, reason: "환율이 없어 원화 원가를 계산할 수 없습니다" };
  const outbound = st.outboundShipKrw != null && Number.isFinite(st.outboundShipKrw) && st.outboundShipKrw >= 0 ? Math.round(st.outboundShipKrw) : null;
  const cost = r.ok ? r.cost : null;
  const d = decide(cost, r.ok ? null : `사입 원가 미확인 — ${r.reason}`, outbound ?? 0, opts, minMarginRate);
  const judge = saleView(d);
  const pricing = priced(cost, outbound ?? 0, d, minMarginRate);
  const breakdown: CostLine[] = r.ok
    ? [
        ...r.lines,
        outbound == null
          ? { key: "outbound", label: "국내 출고 택배(개당)", amountKrw: 0, tag: "미확인", note: "택배 계약 단가 미입력 — 0 으로 계산(원가 하한)", inCost: false }
          : { key: "outbound", label: "국내 출고 택배(개당)", amountKrw: outbound, tag: "가정", note: "운영자 입력 — 무료배송 판매라 판매자 부담(판정의 배송비 칸)", inCost: false },
      ]
    : [];
  if (r.ok) {
    judge.assumptions = [
      ...judge.assumptions,
      `사입 단가 원가 = 로트(${r.qty.toLocaleString("ko-KR")}개) 원가 ÷ 수량 — 팔리지 않은 재고·보관비는 넣지 않았습니다.`,
    ];
  }
  return {
    mode: "overseas_stock",
    costKrw: cost,
    breakdown,
    warnings: r.ok ? [...r.warnings, ...(outbound == null ? ["국내 출고 택배비 미입력 — 판정의 배송비를 0 으로 계산했습니다"] : [])] : [r.reason],
    judge,
    pricing,
    ...(r.ok ? { lot: { qty: r.qty, moq: r.moq, workingCapitalKrw: r.workingCapital, vatPrepayKrw: r.vatPrepay } } : {}),
  };
}

export function assessOverseasOpportunity(
  snapshotItem: SourceItem,
  marketItems: SourceItem[],
  opts: OverseasAssessOptions = {},
): OverseasOpportunity {
  const item: SourceItem =
    opts.platformShipping != null && Number.isFinite(opts.platformShipping) && opts.platformShipping >= 0
      ? { ...snapshotItem, shippingPrice: opts.platformShipping }
      : snapshotItem;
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
  const same = validSame(opts.same);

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
  //    market 은 **키워드로 모은 국내 시세**(matchStatus = 키워드 단어 일치, lib/multiSource.ts assessItemMatch)라 다른 물건이 섞인다 —
  //    판매가 근거로 쓰지 않는다. 판매가 근거는 운영자가 붙인 국내 동일상품(opts.same, CP-28)뿐이다.
  //    키워드 시세는 참고로만 라벨에 싣는다. 최소마진가로 판매가를 대체하지 않는다.
  const decision = judgeSale({
    cost: landedCostKrw,
    costNote: landed.ok ? null : `수입원가 미확인 — ${landed.reason}`,
    shippingFee: 0,
    shippingBearer: "C",
    minMarginRate,
    same: sameInput(same),
    predicted: null,
    fee: opts.fee ?? null,
  });
  const judge = saleView(decision);
  if (decision.basis === "unknown" && median != null && sampleN > 0) {
    judge.basisLabel = `판매가 미상 — 국내 키워드 시세 ${sampleN}건 중앙값 ${Math.round(median).toLocaleString("ko-KR")}원(키워드로 모은 표본이라 같은 종류 판매가 예측이 아님)`;
  }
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
    same,
    modes: {
      overseas_proxy: proxyAssessment(item, opts, minMarginRate),
      overseas_stock: stockAssessment(item, opts, minMarginRate),
    },
    note: priceGapWarning
      ? `${baseNote} 국내 시장 중앙값이 수입원가의 ${priceGapRatio!.toFixed(1)}배입니다 — 번역·상품군 불일치 가능 — 사람 확인 필요.`
      : baseNote,
  };
}
