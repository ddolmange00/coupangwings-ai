import type { Market, PriceTier, SupplyDetail } from "./domeggook.ts";
import { DEFAULT_CATEGORY_FEE, minMarginPrice, priceAtQty, purchaseCost } from "./margin.ts";
import { supplyPageUrl } from "./sourcingLinks.ts";

/**
 * 매입 방식 비교 — 위탁(도매매)·사입(도매꾹)을 나란히, 묶음(1·2·3·5개) 원가표까지. 순수 계산이다(I/O 없음).
 * 🔴 이 파일은 화면(브라우저 번들)에서도 읽힐 수 있다 — lib/domeggook.ts(env → node:fs)는 **타입만** import 한다.
 *    배송비 규칙(ShippingRule)의 원문 파싱은 lib/domeggook.ts shippingFromDeli 가 하고, 여기서는 계산만 한다.
 */

/**
 * 한 시장(deli.dome / deli.supply) 칸의 배송비 규칙 — lib/domeggook.ts shippingFromDeli 가 만든다.
 *
 * 2026-10-09 공식 getItemView 문서 확인:
 * https://openapi.domeggook.com/ko/articles/상품상세정보-933abc24
 * 고정: 주문당 fee. 차등: qty 이상일 때 주문당 fee.
 * 비례 50+2500|100+2000: 첫 50개까지 2,500원, 이후 100개마다 2,000원 추가.
 * 3개 이상 비례 구간 등 문서로 해석을 확정하지 못한 형식은 unknown.
 */
export interface ShippingRule {
  /** 원문 type(고정배송비·수량별비례·수량별차등 …). pay 가 무료면 "무료배송" */
  type: string;
  /** 누가 내나 — S 무료(공급사) · P 선결제(셀러가 주문 때) · C 구매자 선택(선불·착불). SupplyDetail.shippingBearer 와 같은 판정 */
  bearer: "S" | "P" | "C";
  /** 한 번 내는 배송비(원). 무료 0. 계산할 수 없으면(unknown) null */
  fee: number | null;
  /** 수량별비례 — 이 개수마다 fee 한 번. 고정·무료·unknown 은 null */
  perUnits: number | null;
  /** 원문 한 줄(pay + 칸 JSON) — 화면·사유에 그대로 싣는다 */
  raw: string;
  /** 수량별 배송비를 계산할 수 없는 사유. null 이면 shippingForUnits 가 값을 낸다 */
  unknown: string | null;
  /** 공식 tbl 구간. 차등=qty 이상 주문당 fee, 비례=첫 qty까지 fee 이후 두 번째 qty마다 fee 추가. */
  tiers?: { qty: number; fee: number }[];
}

/**
 * units 개를 한 번에 주문할 때 공급사에 내는 배송비(원). 규칙을 모르면 null(사유 = rule.unknown).
 * 🔴 0 으로 메우지 않는다 — 0 은 "무료"라는 주장이다.
 */
export function shippingForUnits(rule: ShippingRule, units: number): number | null {
  if (!rule || typeof rule !== "object") return null;
  if (rule.unknown != null || rule.fee == null) return null;
  if (!Number.isSafeInteger(rule.fee) || rule.fee < 0) return null;
  if (!Number.isInteger(units) || units < 1) return null;
  if (rule.tiers != null && (!Array.isArray(rule.tiers) || !rule.tiers.length || rule.tiers.some((t) => !t || !Number.isSafeInteger(t.qty) || t.qty <= 0 || !Number.isSafeInteger(t.fee) || t.fee < 0))) return null;
  if (rule.tiers?.length) {
    if (rule.type === "수량별차등") {
      const hit = rule.tiers.filter((t) => t.qty <= units).sort((a, b) => b.qty - a.qty)[0];
      return hit?.fee ?? null;
    }
    if (rule.type === "수량별비례") {
      const [first, next] = rule.tiers;
      if (units <= first.qty) return first.fee;
      return next ? first.fee + Math.ceil((units - first.qty) / next.qty) * next.fee : null;
    }
  }
  if (rule.perUnits != null) return Number.isSafeInteger(rule.perUnits) && rule.perUnits > 0 ? Math.ceil(units / rule.perUnits) * rule.fee : null;
  return rule.fee;
}

/** 무료배송 판매 1주문에 귀속되는 배송비. 공급 원문 규칙과 출고 설정을 분리한다. */
export function shippingCostForSale(
  d: { shippingFee: number; shippingBearer: string; domeMoq: number; shippingRule?: ShippingRule },
  market: Market,
  outboundShippingFee: number,
  units = 1,
): { ok: true; fee: number; bearer: "P" | "S"; note: string; inbound: number; outbound: number } | { ok: false; reason: string } {
  const unknown = (reason: string) => ({ ok: false as const, reason: `배송비 미확인 — ${reason}` });
  if (!Number.isInteger(units) || units < 1) return unknown("판매 개수는 1 이상 정수여야 합니다");
  if (market === "supply") {
    const fee = d.shippingBearer === "S" ? 0 : units === 1 ? d.shippingFee : d.shippingRule ? shippingForUnits(d.shippingRule, units) : null;
    if (fee == null || !Number.isFinite(fee) || fee < 0) return unknown("위탁 공급처 배송비 규칙을 확인하지 못했습니다");
    return { ok: true, fee, bearer: fee > 0 ? "P" : "S", inbound: 0, outbound: fee,
      note: `위탁 ${units}개 주문 공급처 배송비 ${fee.toLocaleString("ko-KR")}원 · 무료배송 판매자 부담${d.shippingBearer === "C" ? "(발주 시 선불 선택/셀러 정산 필요)" : ""}` };
  }
  if (!Number.isInteger(outboundShippingFee) || outboundShippingFee < 0) return unknown("고객 출고 택배비 설정이 올바르지 않습니다");
  if (!Number.isInteger(d.domeMoq) || d.domeMoq < 0) return unknown("사입 최소 주문 수량이 올바르지 않습니다");
  const buyQty = Math.max(1, d.domeMoq, units);
  const supplierFee = d.shippingBearer === "S" ? 0 : d.shippingRule ? shippingForUnits(d.shippingRule, buyQty) : null;
  if (supplierFee == null) return unknown(`사입 ${buyQty}개 입고 규칙 — ${d.shippingRule?.unknown ?? "시장별 배송 규칙 없음"}`);
  const inbound = Math.round(supplierFee * units / buyQty);
  const fee = inbound + outboundShippingFee;
  return { ok: true, fee, bearer: fee > 0 ? "P" : "S", inbound, outbound: outboundShippingFee,
    note: `사입 ${buyQty}개 입고비 ${supplierFee.toLocaleString("ko-KR")}원 중 ${units}개 몫 ${inbound.toLocaleString("ko-KR")}원 + 고객 출고비 설정 ${outboundShippingFee.toLocaleString("ko-KR")}원` };
}

/** 비교에 쓰는 상세 칸 — 같은 상품번호를 그 시장(market)으로 조회한 lib/domeggook.ts supplyDetail 결과 */
export type SupplySideDetail = Pick<
  SupplyDetail,
  "priceSupply" | "priceDome" | "priceSupplyTiers" | "priceDomeTiers" | "domeMoq" | "supplyUnit" | "domeUnit" | "inventory" | "shippingRule"
>;

/** 한 시장 조회 결과 — 실패면 사유 원문 */
export type SupplySideInput = { ok: true; detail: SupplySideDetail } | { ok: false; reason: string };

export interface SupplySide {
  market: Market;
  label: "위탁(도매매)" | "사입(도매꾹)";
  /** 매입처 상품 원문 주소(시장별로 다르다 — lib/sourcingLinks.ts supplyPageUrl). 못 사도 확인용으로 늘 싣는다 */
  url: string;
  /** 이 시장에서 살 수 있나 — 조회 실패·원가 미확인(가격 0·구매 단위)·재고 0 이면 false */
  available: boolean;
  /** available=false 인 이유. 살 수 있으면 null */
  reason: string | null;
  /** 개당 원가(lib/margin.ts purchaseCost — 최소 주문 수량 구간가). 원가를 모르면 null */
  unitPrice: number | null;
  /** 최소 주문 수량 — 위탁 1 · 사입 qty.domeMoq. 조회 실패면 null */
  moq: number | null;
  /** 이 시장의 수량별 계단가(비면 단일가) */
  tiers: PriceTier[];
  /** 이 시장 칸의 배송비 규칙. 조회 실패면 null */
  shippingRule: ShippingRule | null;
}

const SIDE_LABEL = { supply: "위탁(도매매)", dome: "사입(도매꾹)" } as const;

function sideOf(no: string, market: Market, got: SupplySideInput): SupplySide {
  const base = { market, label: SIDE_LABEL[market], url: supplyPageUrl(no, market) };
  if (!got.ok) return { ...base, available: false, reason: got.reason, unitPrice: null, moq: null, tiers: [], shippingRule: null };
  const d = got.detail;
  const tiers = market === "dome" ? d.priceDomeTiers : d.priceSupplyTiers;
  const moq = market === "dome" ? Math.max(1, d.domeMoq) : 1;
  const cost = purchaseCost(d, market);
  if (!cost.ok) return { ...base, available: false, reason: cost.reason, unitPrice: null, moq, tiers, shippingRule: d.shippingRule };
  const soldOut = d.inventory <= 0;
  return {
    ...base,
    available: !soldOut,
    reason: soldOut ? `도매꾹 상세 재고 ${d.inventory} — 품절` : null,
    unitPrice: cost.cost,
    moq,
    tiers,
    shippingRule: d.shippingRule,
  };
}

/** 같은 상품번호의 위탁(도매매)·사입(도매꾹) 두 칸 — 화면이 나란히 놓는다 */
export function supplySides(no: string, got: { supply: SupplySideInput; dome: SupplySideInput }): { supply: SupplySide; dome: SupplySide } {
  return { supply: sideOf(no, "supply", got.supply), dome: sideOf(no, "dome", got.dome) };
}

export interface BundleRow {
  /** 고객 한 주문에 보내는 개수 */
  units: number;
  /** 공급사에서 한 번에 사는 개수 — 위탁 = units · 사입 = max(최소 주문 수량, units) */
  buyQty: number;
  /** 상품값 = 개당가(buyQty 구간가) × units. 원가를 모르면 null */
  goodsCost: number | null;
  /**
   * 배송비 몫 — 위탁: 공급사가 고객에게 보내는 택배비(한 주문에 한 번, 셀러 부담일 때만) ·
   * 사입: 입고 배송비를 buyQty 로 나눈 units 몫 + 출고 택배비(설정값) 한 번. 계산 불가면 null
   */
  shipping: number | null;
  /** 총원가 = goodsCost + shipping. 계산 불가면 null */
  totalCost: number | null;
  /** 개당 원가 = totalCost ÷ units(반올림). 계산 불가면 null */
  perUnit: number | null;
  /** 이 묶음 하나를 최소마진율로 팔 판매가(lib/margin.ts minMarginPrice). 계산 불가·어떤 값으로도 못 맞추면 null */
  minMarginPrice: number | null;
  /** 계산 근거 또는 null 인 이유 */
  note: string;
}

export interface BundleInput {
  side: SupplySide;
  /** 묶음 개수들 — 기본 1·2·3·5 */
  units?: readonly number[];
  /** 사입 상품을 내가 고객에게 보내는 택배비(설정 outboundShippingFee) */
  outboundShippingFee: number;
  /** 최소마진율(lib/sourcingPolicy.ts minMarginRateFor — 위탁 10%·사입 15%) */
  minMarginRate: number;
  /** 카테고리 판매수수료율. 생략하면 상한(DEFAULT_CATEGORY_FEE) */
  categoryFeeRate?: number;
}

export const DEFAULT_BUNDLE_UNITS: readonly number[] = [1, 2, 3, 5];

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

/**
 * 묶음 N개마다 원가·최소마진가.
 *   위탁 = 개당가 × N + 공급사 배송비(shippingForUnits(규칙, N) — 공급사가 고객에게 직접, 한 주문에 한 번)
 *          · 무료배송 판매이므로 C도 셀러 부담이며, 공급처 무료(S)만 제외한다
 *   사입 = (개당가 × 매입수량 + 입고 배송비) ÷ 매입수량 × N + 출고 택배비(내가 고객에게 한 번)
 *          · 매입수량 = max(최소 주문 수량, N) · 입고 배송비 = shippingForUnits(규칙, 매입수량)
 *          · 입고는 받는 쪽이 나라서 착불(C)이어도 원가에 넣는다 — 무료(S)만 0
 * 🔴 최소마진가는 배송비를 이미 totalCost 에 넣었으므로 minMarginPrice(totalCost, 0, "C", …) 로 부른다 —
 *    배송비를 다시 넘기면(선불 P) calcMargin 이 한 번 더 빼서 이중 계산된다.
 */
export function bundleTable(input: BundleInput): BundleRow[] {
  const { side, outboundShippingFee, minMarginRate } = input;
  const units = input.units ?? DEFAULT_BUNDLE_UNITS;
  const feeRate = input.categoryFeeRate ?? DEFAULT_CATEGORY_FEE;
  return units.map((n) => {
    const buyQty = side.market === "dome" ? Math.max(side.moq ?? 1, n) : n;
    const blank = (note: string): BundleRow => ({ units: n, buyQty, goodsCost: null, shipping: null, totalCost: null, perUnit: null, minMarginPrice: null, note });
    if (!Number.isInteger(n) || n < 1) return blank(`묶음 개수 ${n} 은 1 이상 정수가 아닙니다`);
    if (side.unitPrice == null) return blank(side.reason ?? `${side.label} 원가 미확인`);
    const price = priceAtQty(side.tiers, side.unitPrice, buyQty);
    if (!Number.isFinite(price) || price <= 0) return blank(`${buyQty}개에 적용 가능한 공급가 구간이 없습니다`);
    const goodsCost = price * n;
    const rule = side.shippingRule;
    if (rule == null) return { ...blank(`${side.label} 배송비 규칙을 읽지 못했습니다`), goodsCost };
    // 공급사 배송비가 원가에 들어가는 경우만 규칙으로 센다 — 위탁도 P·C 모두 셀러 부담(S만 무료) ·
    // 사입 입고는 무료(S)가 아니면 늘. 원가에 안 들어가면 규칙을 몰라도 계산할 수 있다(0).
    const feeInCost = rule.bearer !== "S";
    const supplierFee = feeInCost ? shippingForUnits(rule, buyQty) : 0;
    if (supplierFee == null) return { ...blank(`${side.label} 배송비 계산 불가 — ${rule.unknown ?? "규칙 미확인"} (${rule.raw})`), goodsCost };

    let shipping: number;
    let note: string;
    if (side.market === "supply") {
      shipping = supplierFee;
      note =
        rule.bearer === "P"
          ? `개당 ${won(price)} × ${n} + 공급사 배송비 ${won(supplierFee)}(한 주문에 한 번 · 선결제)`
          : rule.bearer === "S"
            ? `개당 ${won(price)} × ${n} · 무료배송`
            : `개당 ${won(price)} × ${n} + 공급사 배송비 ${won(supplierFee)} · 무료배송 판매이므로 셀러가 선불 선택/정산`;
    } else {
      const inbound = (supplierFee * n) / buyQty;
      shipping = Math.round(inbound) + outboundShippingFee;
      note = `개당 ${won(price)} × ${n} + 입고 배송비 ${won(supplierFee)}(${buyQty}개 매입) 중 ${n}개 몫 ${won(inbound)} + 출고 택배비 ${won(outboundShippingFee)}`;
    }
    const totalCost = goodsCost + shipping;
    const floor = minMarginPrice(totalCost, 0, "C", minMarginRate, feeRate);
    return {
      units: n,
      buyQty,
      goodsCost,
      shipping,
      totalCost,
      perUnit: Math.round(totalCost / n),
      minMarginPrice: floor,
      note: floor == null ? `${note} · 수수료와 최소마진 ${Math.round(minMarginRate * 100)}%를 합치면 100%를 넘어 최소마진가를 맞출 수 없습니다` : note,
    };
  });
}
