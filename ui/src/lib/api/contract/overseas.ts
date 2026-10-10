/**
 * 해외 매입(CP-28 2단계) — 사입(overseas_stock)·구매대행(overseas_proxy) 초안·등록 계약. 대표님 결정 2026-10-10: 두 방식 모두 연다.
 *   POST /api/v2/sourcing/overseas/{platform}/{id}/draft?keyword=   운영자가 붙인 국내 동일상품 + 방식 → 초안(검수 큐로)
 *
 * 🔴 이 파일은 화면·서버(lib) 양쪽이 읽는다 — 값 import 금지(타입만), 순수 함수만.
 * 🔴 상품코드·등록 칸 값은 여기 한 곳 — 등록(app/api/products/create)·주문 발주 안내(app/api/v2/_lib/orders.ts OVS_SKU)·화면 표시가 같은 규칙을 본다.
 * 근거 꼬리표: 확인(문서·법령 원문 대조) · 가정(근거 수준을 같이 적음) · 미확인(쿠팡 실호출로 검증 전).
 */
import type { Res } from "./common.ts";

export type SourcingMode = "domestic" | "overseas_stock" | "overseas_proxy";
export type OverseasMode = Exclude<SourcingMode, "domestic">;

export const SOURCING_MODE_LABEL: Record<SourcingMode, string> = {
  domestic: "국내 도매",
  overseas_stock: "해외 사입",
  overseas_proxy: "해외 구매대행",
};

export function isOverseasMode(v: unknown): v is OverseasMode {
  return v === "overseas_stock" || v === "overseas_proxy";
}

/** 해외 매입처 — 소싱 화면이 수집하는 세 곳(app/api/v2/_lib/skuCompare.ts OVERSEAS_PLATFORMS) */
export const OVERSEAS_SOURCE_PLATFORMS = ["1688", "temu", "aliexpress"] as const;

/**
 * 판매자 상품코드(쿠팡 externalVendorSku) — "OVS-{P|S}-{플랫폼}-{상품ID}[@{묶음 개수}]". P = 구매대행 · S = 사입.
 * 주문 발주 안내(app/api/v2/_lib/orders.ts OVS_SKU)가 이 코드로 매입처·방식·발주 개수를 안다.
 * 🔴 옵션 키(-{옵션})는 아직 싣지 않는다 — 해외 상품 상세(옵션·SKU) 수집이 없다(2단계 범위 밖).
 * 🔴 쿠팡 문서(상품 생성 items[].externalVendorSku, 2026-10-10 조회)에 길이 한도가 적혀 있지 않다 — 미확인.
 *    도매 코드(최장 약 30자)보다 길어지지 않게 50자를 자체 상한으로 둔다(가정). 넘으면 등록하지 않는다.
 */
export const OVS_SKU_MAX = 50;
/** 상품 ID — 주문 쪽 정규식(OVS_SKU)이 '-'·'@' 로 칸을 가르므로 그 글자가 없어야 한다 */
export const OVERSEAS_ITEM_ID = /^[A-Za-z0-9_.]{1,40}$/;

export function overseasVendorSku(mode: OverseasMode, platform: string, itemId: string, bundleUnits?: number | null): { ok: true; sku: string } | { ok: false; reason: string } {
  const p = platform.toLowerCase();
  if (!/^[a-z0-9]{1,20}$/.test(p)) return { ok: false, reason: `플랫폼 이름 "${platform}" 은 상품코드에 쓸 수 없습니다` };
  if (!OVERSEAS_ITEM_ID.test(itemId)) return { ok: false, reason: `상품 ID "${itemId}" 에 상품코드에 쓸 수 없는 글자('-'·'@'·공백 등)가 있습니다` };
  const sku = `OVS-${mode === "overseas_proxy" ? "P" : "S"}-${p}-${itemId}${bundleUnits != null && bundleUnits > 1 ? `@${bundleUnits}` : ""}`;
  if (sku.length > OVS_SKU_MAX) return { ok: false, reason: `상품코드 ${sku.length}자 — 자체 상한 ${OVS_SKU_MAX}자를 넘습니다(쿠팡 한도 미확인)` };
  return { ok: true, sku };
}

/**
 * 방식별 쿠팡 등록 칸(상품 생성 API 문서 2026-10-10 조회 — 확인):
 *   deliveryMethod AGENT_BUY = 구매대행 · overseasPurchased OVERSEAS_PURCHASED = 구매대행 · pccNeeded 구매대행이면 반드시 "true"(고객이 개인통관고유부호를 넣는다).
 *   사입은 일반 국내 판매다(판매자가 수입자 — 국내 재고에서 출고) → 국내와 같은 값.
 * 🔴 pccNeeded 타입: 문서는 string("true"/"false"), 지금 국내 등록은 boolean false 를 보내 왔다(실등록됨). 구매대행 값은 문서대로 글자 "true" — 쿠팡 수용 여부는 미확인(임시저장 실호출 전).
 */
export interface CoupangModeFields {
  deliveryMethod: "SEQUENCIAL" | "AGENT_BUY";
  overseasPurchased: "OVERSEAS_PURCHASED" | "NOT_OVERSEAS_PURCHASED";
  pccNeeded: boolean | "true";
}

export function coupangModeFields(mode: SourcingMode): CoupangModeFields {
  return mode === "overseas_proxy"
    ? { deliveryMethod: "AGENT_BUY", overseasPurchased: "OVERSEAS_PURCHASED", pccNeeded: "true" }
    : { deliveryMethod: "SEQUENCIAL", overseasPurchased: "NOT_OVERSEAS_PURCHASED", pccNeeded: false };
}

/**
 * 출고 소요일 기본값 — 🔴 가정. 쿠팡 문서(outboundShippingTimeDay)는 정수(일)만 적고 상한이 없다. 구매대행 "1~20일" 상한은 출처 불명 2차 자료라 쓰지 않는다.
 *   구매대행 10일 = 해외 발주 1~3일 + 현지 배송 2~5일 + 배대지 처리·항공 2~5일(설계 메모 §2.4 블로그 요약 — 가정). 늦게 출고하면 판매자 점수가 깎이므로 길게 잡는다.
 *   사입 2일 = 국내 재고에서 포장·출고(가정).
 * 초안을 만들 때 운영자가 바꿀 수 있고 그 값이 초안에 남는다(등록 준비·등록이 같은 값을 쓴다).
 */
export const DEFAULT_OUTBOUND_DAYS: Record<OverseasMode, number> = { overseas_proxy: 10, overseas_stock: 2 };
export const OUTBOUND_DAYS_MAX = 60;

/** 원가 한 줄 — lib/importCost.ts CostLine 과 같은 모양 */
export interface OverseasCostLineView {
  key: string;
  label: string;
  amountKrw: number;
  tag: "확인" | "가정" | "미확인";
  note: string;
  inCost: boolean;
}

/** 운영자가 붙인 국내 동일상품(판매가 근거) — lib/overseasOpportunity.ts DomesticSameEvidence */
export interface OverseasSameInput {
  url: string;
  price: number;
  reviewCount: number | null;
  shippingFee: number | null;
  title: string | null;
}

/** 운영자 입력(원가 재료·등록 값) — 모르면 null(0 으로 채우지 않는다) */
export interface OverseasDraftInputs {
  /** 판매처 게시 배송비(현지 통화) — 스냅샷에 없으면 사람이 넣는다(무료면 0). null = 스냅샷 값 */
  platformShipping: number | null;
  /** 구매대행: 배대지 요금(원, 주문 1건 — 현지 창고 → 한국 → 고객) */
  forwarderKrw: number | null;
  /** 구매대행: 배대지(배송대행업체) 이름 — 상세페이지 개인정보 처리 위탁 고지의 수탁자 */
  forwarderName: string | null;
  /** 참고 무게(kg) — 배대지 요금 근거로 남긴다(계산에는 쓰지 않는다) */
  weightKg: number | null;
  /** 구매대행: 고객 주문 1건에 사는 개수 */
  unitsPerOrder: number;
  taxBearer: "customer" | "seller";
  vatBasis: "full_sale" | "agency_fee";
  /** 사입: 발주 수량(MOQ 미만이면 MOQ) */
  orderQty: number | null;
  freightKrw: number | null;
  customsFeeKrw: number | null;
  inboundKrw: number | null;
  /** 사입: 국내 출고 택배비(개당) */
  outboundShipKrw: number | null;
  /** 사입: 국내 창고에 들어와 있는 수량 — 쿠팡 판매 가능 수량. 0·null 이면 등록하지 않는다(미입고 상태 등록 금지) */
  stockQty: number | null;
  /** 쿠팡 출고 소요일(일) — 기본 DEFAULT_OUTBOUND_DAYS(가정) */
  outboundDays: number;
  /** 구매대행: 제품·포장에 KC 표시가 있는가(시행규칙 §57① 도안·번호 고지) */
  kcMarked: boolean;
  /** 구매대행: 사람이 확인한 전기용품 구분(별표13 에 없는 전기 적중일 때) */
  kcClass: { kind: "supplier_conformity" | "not_covered"; reason: string } | null;
}

export interface OverseasLegalView {
  status: "allowed" | "notice" | "gate" | "blocked";
  steps: { hitId: string; status: "allowed" | "notice" | "gate" | "blocked"; text: string }[];
  /** 구매대행 §36 고지 문구(상세페이지 게시) — 안전관리대상이 아니면 null */
  notice: string[] | null;
  exemptRows: { id: string; row: string }[];
  classificationNeeded: boolean;
  requiresCertNumber: boolean;
  listClearanceExcluded: boolean;
}

/**
 * 해외 초안의 매입 원문 — product_draft.overseas_json(lib/sourcingSchema.ts). 초안을 만들 때 굳히고 등록 준비·등록이 이 값으로 다시 계산·판정한다.
 * 🔴 재검증 재료: 환율 출처·시점, 운영자 입력, 원가 분해(줄마다 확인·가정·미확인), 법무 경로를 함께 남긴다.
 */
export interface OverseasDraftSource {
  mode: OverseasMode;
  /** 소문자 — 상품코드 칸과 같다 */
  platform: string;
  platformLabel: string;
  itemId: string;
  url: string | null;
  /** 판매처 원문 상품명 */
  title: string;
  image: string | null;
  currency: string;
  unitPrice: number;
  /** 스냅샷의 판매처 배송비(현지 통화) — null = 게시 없음 */
  platformShippingSnapshot: number | null;
  moq: number | null;
  seller: string;
  /** 출발국(ISO2) — 지금 세 곳 모두 중국 출발로 본다(가정) */
  shipFrom: string;
  fx: { rate: number; usdKrw: number | null; source: string; asOf: string | null };
  same: OverseasSameInput;
  inputs: OverseasDraftInputs;
  cost: {
    /** 판매 1건 원가(판정에 넣은 값). 사입은 개당 원가(국내 출고 택배 제외 — 그 값은 배송비 칸) */
    perSaleKrw: number;
    /** 고객 무료배송으로 판매자가 내는 배송비(판매 1건) — 구매대행 0(배대지 요금이 원가에 있다) · 사입 국내 출고 택배 */
    shipBorneKrw: number;
    shippingMissing: boolean;
    lines: OverseasCostLineView[];
    warnings: string[];
    deMinimis?: { status: "exempt" | "taxable" | "unknown"; limitUsd: number; goodsUsd: number | null; maxUnitsWithinLimit: number | null; basis: string };
    customerPaysTax?: boolean;
    lot?: { qty: number; moq: number; workingCapitalKrw: number; vatPrepayKrw: number };
  };
  legal: OverseasLegalView;
  collectedAt: string;
}

/** POST …/overseas/{platform}/{id}/draft 본문 */
export interface OverseasDraftReq {
  mode: OverseasMode;
  same: OverseasSameInput;
  inputs?: Partial<OverseasDraftInputs>;
}

export type OverseasDraftRes = Res<{ draftId: string; existing: boolean; note: string }>;

export function defaultOverseasInputs(mode: OverseasMode): OverseasDraftInputs {
  return {
    platformShipping: null,
    forwarderKrw: null,
    forwarderName: null,
    weightKg: null,
    unitsPerOrder: 1,
    taxBearer: "customer",
    vatBasis: "full_sale",
    orderQty: null,
    freightKrw: null,
    customsFeeKrw: null,
    inboundKrw: null,
    outboundShipKrw: null,
    stockQty: null,
    outboundDays: DEFAULT_OUTBOUND_DAYS[mode],
    kcMarked: false,
    kcClass: null,
  };
}

const num = (v: unknown, max: number): number | null | "bad" => {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : "bad";
};

/** 본문 모양 검사 — 값의 옳고 그름(법무·원가)은 서버 판정이 본다 */
export function parseOverseasDraftReq(body: unknown): { ok: true; req: { mode: OverseasMode; same: OverseasSameInput; inputs: OverseasDraftInputs } } | { ok: false; reason: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "JSON 객체 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  if (!isOverseasMode(b.mode)) return { ok: false, reason: "mode 는 overseas_stock(사입) 또는 overseas_proxy(구매대행)입니다" };
  const mode = b.mode;
  const s = (b.same ?? null) as Record<string, unknown> | null;
  if (!s || typeof s !== "object") return { ok: false, reason: "국내 동일상품(same: 주소·가격·리뷰 수)이 필요합니다 — 판매가 근거입니다" };
  const url = typeof s.url === "string" ? s.url.trim() : "";
  if (!/^https?:\/\//i.test(url) || url.length > 1000) return { ok: false, reason: "국내 동일상품 주소는 http(s) 주소여야 합니다" };
  const price = num(s.price, 100_000_000);
  if (price === "bad" || price === null || price <= 0) return { ok: false, reason: "국내 동일상품 판매가(원)가 필요합니다" };
  const reviewCount = num(s.reviewCount, 100_000_000);
  if (reviewCount === "bad") return { ok: false, reason: "리뷰 수는 0 이상 숫자여야 합니다(모르면 비웁니다)" };
  const shippingFee = num(s.shippingFee, 1_000_000);
  if (shippingFee === "bad") return { ok: false, reason: "국내 동일상품 배송비는 0 이상 숫자여야 합니다(무료 0 · 모르면 비웁니다)" };
  const same: OverseasSameInput = {
    url,
    price: Math.round(price),
    reviewCount: reviewCount === null ? null : Math.floor(reviewCount),
    shippingFee: shippingFee === null ? null : Math.round(shippingFee),
    title: typeof s.title === "string" && s.title.trim() ? s.title.trim().slice(0, 200) : null,
  };
  const inputs = defaultOverseasInputs(mode);
  const raw = (b.inputs ?? {}) as Record<string, unknown>;
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "inputs 는 객체여야 합니다" };
  const money: [keyof OverseasDraftInputs, number][] = [
    ["platformShipping", 10_000_000],
    ["forwarderKrw", 10_000_000],
    ["weightKg", 1_000],
    ["orderQty", 1_000_000],
    ["freightKrw", 1_000_000_000],
    ["customsFeeKrw", 100_000_000],
    ["inboundKrw", 100_000_000],
    ["outboundShipKrw", 1_000_000],
    ["stockQty", 99_999],
  ];
  for (const [k, max] of money) {
    const v = num(raw[k], max);
    if (v === "bad") return { ok: false, reason: `inputs.${k} 는 0~${max.toLocaleString("ko-KR")} 숫자여야 합니다(모르면 비웁니다)` };
    (inputs as unknown as Record<string, number | null>)[k] = v;
  }
  if (inputs.orderQty != null) inputs.orderQty = Math.ceil(inputs.orderQty);
  if (inputs.stockQty != null) inputs.stockQty = Math.floor(inputs.stockQty);
  const units = num(raw.unitsPerOrder, 100);
  if (units === "bad" || (units !== null && units < 1)) return { ok: false, reason: "inputs.unitsPerOrder 는 1~100 개입니다" };
  if (units !== null) inputs.unitsPerOrder = Math.floor(units);
  const days = num(raw.outboundDays, OUTBOUND_DAYS_MAX);
  if (days === "bad" || (days !== null && days < 1)) return { ok: false, reason: `inputs.outboundDays(출고 소요일)는 1~${OUTBOUND_DAYS_MAX}일입니다` };
  if (days !== null) inputs.outboundDays = Math.floor(days);
  if (raw.taxBearer === "seller") inputs.taxBearer = "seller";
  if (raw.vatBasis === "agency_fee") inputs.vatBasis = "agency_fee";
  if (typeof raw.forwarderName === "string" && raw.forwarderName.trim()) inputs.forwarderName = raw.forwarderName.trim().slice(0, 60);
  inputs.kcMarked = raw.kcMarked === true;
  const kc = raw.kcClass as Record<string, unknown> | null | undefined;
  if (kc && typeof kc === "object") {
    if ((kc.kind !== "supplier_conformity" && kc.kind !== "not_covered") || typeof kc.reason !== "string") {
      return { ok: false, reason: "inputs.kcClass 는 { kind: supplier_conformity | not_covered, reason } 입니다" };
    }
    if (kc.reason.trim().length >= 10) inputs.kcClass = { kind: kc.kind, reason: kc.reason.trim().slice(0, 300) };
  }
  return { ok: true, req: { mode, same, inputs } };
}

/**
 * 구매대행 1인 구매 한도(쿠팡 maximumBuyForPerson · 기간 1일) — 소액면세 한도 안 개수 ÷ 한 건 개수.
 * 같은 날 같은 구매자의 합산 과세(수입통관고시 §68 — 세부 기준 미확인)를 이 상품 안에서는 넘지 않게 한다. 다른 상품·다른 판매자 구매와의 합산은 막을 수 없다.
 * 사입·관부가세 포함 판매(taxBearer seller)는 한도 0(제한 없음 — 쿠팡 문서: 제한이 없으면 0).
 */
export function proxyBuyLimit(o: Pick<OverseasDraftSource, "mode" | "inputs" | "cost">, perSale: number): { ok: true; limit: number; note: string | null } | { ok: false; reason: string } {
  if (o.mode !== "overseas_proxy" || o.inputs.taxBearer === "seller") return { ok: true, limit: 0, note: null };
  const maxUnits = o.cost.deMinimis?.maxUnitsWithinLimit ?? null;
  if (maxUnits == null) return { ok: false, reason: "USD 환율이 없어 소액면세 한도 안 개수를 모릅니다 — 1인 구매 한도를 정할 수 없어 구매대행으로 등록하지 않습니다(SKU 화면에서 초안을 다시 만드십시오)" };
  const limit = Math.floor(maxUnits / Math.max(1, perSale));
  if (limit < 1) return { ok: false, reason: `한 건 ${perSale}개가 소액면세 한도 안 개수 ${maxUnits}개를 넘습니다 — 구매자가 관·부가세를 따로 냅니다` };
  return { ok: true, limit, note: `1인 1일 구매 한도 ${limit}건 — 소액면세 한도(USD ${o.cost.deMinimis?.limitUsd}) 안 ${maxUnits}개 ÷ 한 건 ${perSale}개` };
}
