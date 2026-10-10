import type { SupplyDetail } from "./domeggook.ts";
import { purchaseCost } from "./margin.ts";
import { outboundDays, vacationStop } from "./shippingLead.ts";
import { shippingCostForSale } from "./supplyCompare.ts";
import type { ProductDraft } from "./productDraft.ts";
import type { SupplyOptions } from "../ui/src/lib/api/contract/drafts.ts";
import type { OverseasDraftSource, SourcingMode } from "../ui/src/lib/api/contract/overseas.ts";

/**
 * 공급원 스냅샷(CP-28 2단계) — 등록 준비·등록(app/api/products/prepare · create · app/api/v2/register/prepare)이 매입처에서 읽는 값을 한 모양으로.
 * 🔴 라우트를 방식마다 복제하지 않는다 — 국내(도매꾹 상세)와 해외(초안에 굳힌 해외 매입 원문)가 이 모양만 채우면 아래 관문(재고·이미지 사용권·
 *    최소 재판매가·법무 입력·배송비·반품비·출고 소요일·원가 장부)을 같이 탄다.
 * 국내 어댑터는 지금 계산(purchaseCost·shippingCostForSale·outboundDays·vacationStop)을 그대로 감싼다 — 숫자가 바뀌지 않는다.
 */
export interface SupplySnapshot {
  mode: SourcingMode;
  /** 매입처 원문 상품명 — 법무 판정·상품명 제안 입력 */
  title: string;
  categoryPath: string[];
  /** 원산지(법무 판정 origin). 모르면 null */
  countryName: string | null;
  /** 판매 가능 수량 — 국내 도매 재고 · 사입 입고 수량 · 구매대행 상한(실재고 보증 아님) */
  inventory: number;
  /** 매입처가 이미지의 외부 마켓 사용을 허용했는가(도매꾹 license.usable). 해외는 판정 근거가 없어 false */
  imageReusable: boolean;
  /** 이미지 사용권을 사람이 확인해야 등록되는가(해외) — false 면 imageReusable 로 막는다 */
  imageAckRequired: boolean;
  /** 공급사 최소 재판매가(미설정 null) */
  resaleMinimum: number | null;
  /** 대표이미지 원본(초안이 고른 것이 없을 때) */
  heroImage: string;
  /** 위탁 고지 수탁자(공급사 사업자명) — 해외는 null(방식별 고지는 초안에서 그린다) */
  supplier: string | null;
  vacation: { block: boolean; reason: string } | null;
  outbound: { days: number; basis: string; warning: string | null };
  /** 개당 원가(원가 장부·감시 기준가). 못 정하면 사유 */
  cost: { ok: true; cost: number; basis: string } | { ok: false; reason: string };
  /** 기본 판매 한 건 개수 — 국내·사입 1 · 구매대행은 초안의 주문 1건 개수(원가·소액면세 계산 단위) */
  baseUnits: number;
  /** 판매 한 건(units 개)에 판매자가 내는 배송비 · 반품 때 고객이 내는 첫 배송비(outbound) */
  shipping(units: number): { ok: true; fee: number; note: string; outbound: number } | { ok: false; reason: string };
  /** 반품 배송비(편도) — 0 이면 첫 배송비를 쓴다 */
  returnFee: number;
  /** 공급처 배송비 부담 표기(C = 착불 — 발주 시 선불 선택 필요 안내) */
  shippingBearer: string;
  options: SupplyOptions | null;
  optionsError: string | null;
}

/** 국내 — 도매꾹 상세(lib/domeggook.ts supplyDetail) 그대로 */
export function domesticSnapshot(d: SupplyDetail, market: "supply" | "dome", outboundShippingFee: number): SupplySnapshot {
  const bought = purchaseCost(d, market);
  return {
    mode: "domestic",
    title: d.title,
    categoryPath: d.categoryPath,
    countryName: d.countryName,
    inventory: d.inventory,
    imageReusable: d.imageReusable,
    imageAckRequired: false,
    resaleMinimum: d.resaleMinimum > 0 ? d.resaleMinimum : null,
    heroImage: d.thumbOriginal,
    supplier: d.supplierCompany?.name ?? null,
    vacation: vacationStop(d.vacation),
    outbound: outboundDays(d.shipSpeed),
    cost: bought.ok ? { ok: true, cost: bought.cost, basis: bought.basis } : { ok: false, reason: bought.reason },
    baseUnits: 1,
    shipping: (units) => shippingCostForSale(d, market, outboundShippingFee, units),
    returnFee: d.returnShippingFee,
    shippingBearer: d.shippingBearer,
    options: d.options,
    optionsError: d.optionsError,
  };
}

/** 구매대행 판매 가능 수량 상한 — 해외 판매처 재고를 실시간으로 못 본다(가정 · 실재고 보증 아님). 품절은 발주 때 사람이 확인한다 */
export const PROXY_SELLABLE_CAP = 100;

/** 원가 줄 중 판매 1건 배송비(판매처 배송비 + 배대지) — 구매대행 반품 때 고객이 내는 첫 배송비 근거 */
export function proxyFreightKrw(o: OverseasDraftSource): number {
  return o.cost.lines.filter((l) => l.inCost && (l.key === "platformShipping" || l.key === "forwarder")).reduce((s, l) => s + l.amountKrw, 0);
}

/**
 * 해외 — 초안에 굳힌 해외 매입 원문(overseas_json)과 운영자 입력. 외부 조회 0(해외 상품 상세 크롤은 아직 없다).
 * @param outboundShippingFee 설정의 고객 출고 택배비 — 구매대행 배송비 입력이 0 일 때 반품 첫 배송비 하한
 */
export function overseasSnapshot(draft: Pick<ProductDraft, "sourcingMode" | "overseas" | "title">, outboundShippingFee: number): { ok: true; snap: SupplySnapshot } | { ok: false; reason: string } {
  const o = draft.overseas;
  const mode = draft.sourcingMode ?? "domestic";
  if (mode === "domestic") return { ok: false, reason: "국내 초안입니다 — 도매꾹 상세로 읽습니다" };
  if (!o || o.mode !== mode) return { ok: false, reason: "해외 매입 원문(overseas_json)이 없거나 방식이 다릅니다 — SKU 화면에서 초안을 다시 만드십시오" };
  const proxy = mode === "overseas_proxy";
  const units = Math.max(1, o.inputs.unitsPerOrder);
  const missing = o.cost.lines.filter((l) => l.inCost && l.tag === "미확인").map((l) => l.label);
  const perUnit = proxy ? Math.round(o.cost.perSaleKrw / units) : Math.round(o.cost.perSaleKrw);
  const freight = proxyFreightKrw(o);
  const initialFee = proxy ? (freight > 0 ? freight : outboundShippingFee) : Math.round(o.cost.shipBorneKrw);
  const stockShip = o.inputs.outboundShipKrw;
  const days = o.inputs.outboundDays;
  return {
    ok: true,
    snap: {
      mode,
      title: o.title,
      categoryPath: [],
      // 원산지 — 해외 판매처는 원산지를 주지 않는다. 출발국(대개 CN)은 원산지가 아니다 → 모름(사람이 사양 원산지 칸에 넣는다)
      countryName: null,
      inventory: proxy ? PROXY_SELLABLE_CAP : Math.max(0, Math.floor(o.inputs.stockQty ?? 0)),
      imageReusable: false,
      imageAckRequired: true,
      resaleMinimum: null,
      heroImage: o.image ?? "",
      supplier: null,
      vacation: null,
      outbound: {
        days,
        basis: `해외 ${proxy ? "구매대행" : "사입"} 초안 입력 ${days}일(기본 ${proxy ? "구매대행 10일" : "사입 2일"} — 가정 · 쿠팡 문서에 상한 없음, 실측 전)`,
        warning: proxy ? "구매대행 출고 소요일은 해외 발주·현지 배송·배대지 처리를 합친 추정입니다 — 늦게 출고하면 판매자 점수가 깎입니다" : null,
      },
      cost: missing.length
        ? { ok: false, reason: `원가 미입력 항목(${missing.join(" · ")}) — 0 으로 계산한 하한이라 원가 장부에 쓰지 않습니다. SKU 화면에서 입력하고 초안을 다시 만드십시오` }
        : { ok: true, cost: perUnit, basis: `해외 ${proxy ? "구매대행 주문 1건" : "사입 개당"} 원가(초안 ${o.collectedAt.slice(0, 10)} · 환율 ${o.fx.asOf ?? "시점 미상"})` },
      baseUnits: proxy ? units : 1,
      shipping: (n) => {
        if (proxy) {
          if (n !== units) return { ok: false, reason: `구매대행 초안은 주문 1건 ${units}개로 원가·소액면세를 계산했습니다 — ${n}개 구성은 초안을 그 개수로 다시 만드십시오` };
          return { ok: true, fee: 0, outbound: initialFee, note: `구매대행 — 판매처 배송비·배대지 요금은 원가에 포함(주문 1건 ${freight.toLocaleString("ko-KR")}원)${freight > 0 ? "" : ` · 입력이 없어 반품 첫 배송비는 설정 출고비 ${outboundShippingFee.toLocaleString("ko-KR")}원`}` };
        }
        if (stockShip == null) return { ok: false, reason: "배송비 미확인 — 사입 국내 출고 택배비를 입력하지 않았습니다(SKU 화면에서 입력 후 초안 다시 만들기)" };
        return { ok: true, fee: Math.round(stockShip), outbound: Math.round(stockShip), note: `사입 국내 출고 택배비 ${Math.round(stockShip).toLocaleString("ko-KR")}원(운영자 입력 — 묶음도 한 상자로 봄)` };
      },
      returnFee: initialFee,
      shippingBearer: "P",
      options: null,
      optionsError: null,
    },
  };
}
