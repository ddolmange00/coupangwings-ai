/**
 * 수입 원가(landed cost) — 해외 후보를 **실제 매입원가**로 바꾸는 계산.
 *
 * 근거: docs/RESEARCH.md §3.5 (관세법·부가세법·관세청 고시 원문 대조, 2026-08-03 확정).
 * 수식 SSOT:
 *   과세가격(CIF) = (현지가 + 국제배송비 + 보험) × 환율
 *   관세         = CIF × 요율 (기본 8% · 섬유/침구/의류 13%)
 *   수입부가세    = (CIF + 관세) × 10%
 *   매입원가      = CIF + 관세                    ← 🔴 부가세는 여기 **안 들어간다**
 *
 * 🔴 수입부가세를 원가에 넣지 않는 이유: 일반과세 사업자는 매입세액으로 **공제**받는다
 *    (부가가치세법 §38①2). 원가에 넣으면 마진을 10%p 가깝게 과소평가한다.
 *    다만 통관 시점에 **선납**해야 하므로 운전자본으로 분리 표시한다.
 *
 * 해외 매입 두 방식(대표님 2026-10-10, CP-28) — landedCostFor(mode, input):
 *   overseas_stock(사입)   판매자가 수입자. 로트(MOQ 이상) 단위로 관세·수입부가세를 내고 들여와 국내 재고로 판다.
 *                          소액면세 없음(관세법 시행규칙 §45②1 은 자가사용 물품만).
 *   overseas_proxy(구매대행) 구매자가 수입자. 주문 1건 단위로 상품가(운임 제외) USD 150 이하면 관세·수입부가세 0.
 *                          넘으면 관·부가세를 **구매자가 통관 때 낸다**(기본) — 판매가에 포함하는 판매는 taxBearer "seller".
 * 모든 원가 줄에 근거 꼬리표(확인·가정·미확인)를 단다 — 화면이 그대로 보인다.
 */

/** 기본 관세율 — 소비재 잡화 대부분 8% [확정: 관세청 CLIP 관세율표 2026] */
export const DUTY_RATE_DEFAULT = 0.08;
/** 섬유·침구·의류(HS 61~63) 13% [확정: 관세청 CLIP] */
export const DUTY_RATE_TEXTILE = 0.13;
/** 수입부가세율 [확정: 부가세법 §29②] */
export const IMPORT_VAT_RATE = 0.1;

/**
 * 🔴 국제배송비 상수는 **두지 않는다.**
 * 알리·테무 모두 배송비를 공표하지 않는다는 것이 조사 결론이고, 유일한 확정 경로는
 * 실주문 1건 실측이다(RESEARCH §3.5 미확인 목록). placeholder 를 넣으면 그 숫자가
 * 원가로 굳는다 — 입력이 없으면 그 사실을 세워 화면이 라벨을 띄우게 한다.
 * (배대지·해운 요율·통관수수료·국내 입고 운송도 같은 원칙 — 운영자 입력만 쓰고, 없으면 미입력으로 표시한다.)
 */

/** 관세율표 한 행 — 이름 힌트로 고른다. 🔴 HS 코드 정밀 판정이 아니다. 행을 늘릴 때는 근거(HS 류·출처)를 label 에 적는다 */
export interface DutyRow {
  id: string;
  rate: number;
  /** HS 류(참고) */
  hsChapters: string;
  label: string;
  hints: readonly string[];
}

/** 위에서부터 먼저 걸리는 행을 쓴다. 어느 행에도 안 걸리면 DUTY_ROW_DEFAULT */
export const DUTY_TABLE: readonly DutyRow[] = [
  {
    id: "textile",
    rate: DUTY_RATE_TEXTILE,
    hsChapters: "61~63",
    label: "섬유·침구·의류 13% (상품명 기준 추정 — HS 코드 확인 필요)",
    hints: [
      "침구", "이불", "패드", "베개", "커버", "시트", "요",
      "의류", "티셔츠", "셔츠", "바지", "원피스", "잠옷", "속옷", "양말",
      "섬유", "타월", "수건", "커튼", "러그", "카페트", "카펫",
      "textile", "bedding", "duvet", "pillow", "apparel", "clothing", "shirt", "towel",
    ],
  },
];

export const DUTY_ROW_DEFAULT: DutyRow = { id: "default", rate: DUTY_RATE_DEFAULT, hsChapters: "—", label: "소비재 기본 8%", hints: [] };

export interface DutyPick {
  rate: number;
  textile: boolean;
  /** 화면에 그대로 띄울 근거 문구 */
  label: string;
}

/**
 * 품목 힌트(상품명·카테고리 경로)로 관세율을 고른다.
 * 🔴 HS 코드 정밀 판정이 아니라 **이름 기반 휴리스틱**이다 — 화면에 그 사실을 밝힌다.
 */
export function pickDutyRate(hint: string | null | undefined): DutyPick {
  const h = (hint ?? "").toLowerCase();
  const row = DUTY_TABLE.find((r) => r.hints.some((k) => h.includes(k.toLowerCase()))) ?? DUTY_ROW_DEFAULT;
  return { rate: row.rate, textile: row.id === "textile", label: row.label };
}

function dutyPickOf(dutyRate: number | undefined, hint: string | null | undefined): DutyPick {
  return dutyRate
    ? { rate: dutyRate, textile: false, label: `관세 ${(dutyRate * 100).toFixed(1)}% 지정` }
    : pickDutyRate(hint);
}

export interface LandedInput {
  /** 현지가를 환산한 원화 상품가 */
  priceKrw: number;
  /** 국제 배송비(원). **모르면 null** — 0 으로 채우지 않는다 */
  shippingKrw: number | null;
  /** 품목 힌트(상품명 등) — 관세율 자동 선택에 쓴다 */
  hint?: string | null;
  /** 직접 지정할 때만 */
  dutyRate?: number;
}

export interface LandedOk {
  ok: true;
  /** 🔴 사업자 매입원가 = CIF + 관세 (부가세 제외) */
  cost: number;
  cif: number;
  duty: number;
  dutyRate: number;
  dutyLabel: string;
  textile: boolean;
  /** 통관 시 선납하는 수입부가세 — 원가가 아니라 운전자본(매입세액 공제로 회수) */
  vatPrepay: number;
  /** 배송비를 모르는 채 계산했는가 */
  shippingMissing: boolean;
  note: string;
}

export type LandedResult = LandedOk | { ok: false; reason: string };

/**
 * 총 수입원가(판매자가 수입자 — 사입 경로의 하위 계산).
 *
 * 배송비를 모르면 **상품가만으로** 계산하되 `shippingMissing` 을 세워 화면이
 * "배송비 미입력 — 실주문 실측 필요"를 함께 띄우게 한다. 배송비 0 을 가정한 원가를
 * 확정값처럼 보여주지 않기 위해서다.
 */
export function landedCost(input: LandedInput): LandedResult {
  if (!Number.isFinite(input.priceKrw) || input.priceKrw <= 0) {
    return { ok: false, reason: "상품가 환산값이 없어 원가를 계산할 수 없습니다" };
  }

  const pick = dutyPickOf(input.dutyRate, input.hint);

  const shippingMissing = input.shippingKrw === null;
  const shipping = input.shippingKrw ?? 0;

  // 보험료는 소액 특송에서 통상 미부과 — 확인 전까지 0 으로 두고 note 에 남긴다
  const cif = Math.round(input.priceKrw + shipping);
  const duty = Math.round(cif * pick.rate);
  const vatPrepay = Math.round((cif + duty) * IMPORT_VAT_RATE);

  return {
    ok: true,
    cost: cif + duty,
    cif,
    duty,
    dutyRate: pick.rate,
    dutyLabel: pick.label,
    textile: pick.textile,
    vatPrepay,
    shippingMissing,
    note: shippingMissing
      ? "배송비 미입력 — 실주문 실측 필요 (알리·테무 모두 배송비 미공표, RESEARCH §3.5)"
      : "국내 통관·운송비는 별도(미확인)",
  };
}

/** 요율 확정 여부 — 2026-08-03 관세청·법령 1차 출처로 전부 확정됐다(RESEARCH §3.5) */
export function importRatesReady(): boolean {
  return true;
}

// --- 해외 매입 방식별 원가(CP-28) -------------------------------------------------

export type SourcingMode = "domestic" | "overseas_stock" | "overseas_proxy";
export type OverseasMode = Exclude<SourcingMode, "domestic">;

/** 원가 줄의 근거 — 확인(법령·게시가·환율 출처 있음) · 가정(운영자 입력·추정 요율) · 미확인(값이 없어 0 으로 계산 — 하한) */
export type CostTag = "확인" | "가정" | "미확인";

export interface CostLine {
  key: string;
  label: string;
  amountKrw: number;
  tag: CostTag;
  note: string;
  /**
   * 판매 1건 원가에 들어가는 줄인가. false = 참고(구매자가 내는 세금 · 운전자본으로 회수되는 수입부가세 · 판정 기준값).
   * 사입은 로트 합계 줄이므로 단가 원가 = 원가 줄 합 ÷ 수량.
   */
  inCost: boolean;
}

/** 환율 출처 라벨 — lib/fx.ts(open.er-api.com) */
export const FX_SOURCE_LABEL = "open.er-api.com 참고 환율(일 1회 갱신) — 관세청 과세환율(주간 고시)과 다를 수 있음";

/** 환율 근거 — 상품 통화 → 원, 소액면세 판정용 USD → 원 */
export interface FxBasis {
  /** 상품 통화(ISO) */
  currency: string;
  /** 상품 통화 1단위 = 원 */
  rate: number;
  /** USD 1달러 = 원. 소액면세 판정(USD 기준)에 필요 — 모르면 null(판정 미확인). 상품 통화가 USD 면 rate 를 쓴다 */
  usdKrw: number | null;
  /** 출처(기본 FX_SOURCE_LABEL) */
  source?: string;
  /** 환율 시점(조회·수집 시각) */
  asOf?: string | null;
}

/** 소액면세 한도 — 관세법 시행규칙 §45②1(재정경제부령 제42호, 2026-07-31 시행): 물품가격(운임·보험 제외) USD 150 이하 자가사용 */
export const DE_MINIMIS_USD = 150;
/** 한미 FTA 특송 특례 — 미국 출발 목록통관 물품 USD 200(특송고시 제2026-56호 §9①). 목록통관 배제(별표1) 품목은 해당 없음 */
export const DE_MINIMIS_USD_US = 200;

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const cents = (n: number) => Math.round(n * 100) / 100;
const positive = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && n > 0;
const nonNegative = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && n >= 0;

function fxLine(fx: FxBasis): CostLine {
  return {
    key: "fx",
    label: `환율 1 ${fx.currency} = ${fx.rate.toLocaleString("ko-KR", { maximumFractionDigits: 4 })}원`,
    amountKrw: 0,
    tag: "확인",
    note: `${fx.source ?? FX_SOURCE_LABEL}${fx.asOf ? ` · 기준 ${fx.asOf}` : ""}`,
    inCost: false,
  };
}

function usdOf(krwAmount: number, localAmount: number, fx: FxBasis): number | null {
  if (fx.currency.toUpperCase() === "USD") return cents(localAmount);
  return positive(fx.usdKrw) ? cents(krwAmount / fx.usdKrw) : null;
}

export interface ProxyCostInput {
  /** 상품 단가(현지 통화) */
  unitPrice: number;
  /** 고객 주문 1건에 사는 개수(묶음 판매면 묶음 개수). 기본 1 */
  unitsPerOrder?: number;
  fx: FxBasis;
  /** 판매처가 게시한 배송비(현지 통화, 주문 1건). null = 게시 없음·모름 */
  platformShipping: number | null;
  /** 배대지(현지 창고 → 한국 → 고객) 요금(원, 주문 1건) — 운영자 입력. null = 미입력 */
  forwarderKrw: number | null;
  /** 배대지를 거쳐야 하는가(1688·타오바오). 알리·테무 한국 직배송이면 false — 가정 */
  forwarderNeeded: boolean;
  /** 출발국(ISO2). "US" 이고 목록통관 배제 품목이 아니면 USD 200 한도 */
  shipFrom?: string | null;
  /** 목록통관 배제(특송고시 별표1: 의약품·건기식·식품·특정 화장품·일부 전파기기) 품목 */
  listClearanceExcluded?: boolean;
  hint?: string | null;
  dutyRate?: number;
  /**
   * 한도 초과 주문의 관·부가세 부담 — customer(기본: 구매자가 수입자라 통관 때 구매자가 낸다 → 판매자 원가 아님, 판정은 비추천)
   * · seller(관부가세 포함 판매: 판매자가 대신 부담 → 원가에 넣는다)
   */
  taxBearer?: "customer" | "seller";
  /**
   * 매출 부가세 과세표준 — full_sale(기본, 보수: 대행수수료 과세 미인정 → 판매가 전체 과세·해외 매입분 매입세액 공제 없음)
   * · agency_fee(국세청 해석대로 대행수수료만 과세 — 세무 확인 후 전환)
   */
  vatBasis?: "full_sale" | "agency_fee";
}

export interface ProxyCostOk {
  ok: true;
  mode: "overseas_proxy";
  /** 🔴 주문 1건 원가(판정에 넣는 값) — 상품가 + 판매처 배송비 + 배대지 + (판매자 부담 관·부가세) + 매입세액 공제 불가분 */
  cost: number;
  unitsPerOrder: number;
  goodsKrw: number;
  freightKrw: number;
  deMinimis: {
    status: "exempt" | "taxable" | "unknown";
    limitUsd: number;
    /** 주문 1건 상품가(운임 제외) USD — 센트 반올림. USD 환율을 모르면 null */
    goodsUsd: number | null;
    /** 한 주문에 한도 안으로 살 수 있는 최대 개수(쿠팡 최대 구매 수량 설정 근거). USD 환율을 모르면 null */
    maxUnitsWithinLimit: number | null;
    basis: string;
  };
  /** 한도 초과 시 통관 세금(과세가격 = 상품가 + 운임 전체). 면세·미확인이면 null */
  importTax: { cif: number; duty: number; vat: number; dutyRate: number; dutyLabel: string } | null;
  taxBearer: "customer" | "seller";
  /** 한도 초과 + 구매자 부담 — 구매자가 통관 때 세금을 따로 낸다(판정 비추천 사유) */
  customerPaysTax: boolean;
  vatBasis: "full_sale" | "agency_fee";
  /** 매출 부가세 차이(국내 대비) — full_sale 이면 해외 매입분 ÷ 11, agency_fee 면 0 */
  inputVatGap: number;
  shippingMissing: boolean;
  lines: CostLine[];
  warnings: string[];
}

export type ProxyCostResult = ProxyCostOk | { ok: false; mode: "overseas_proxy"; reason: string };

/**
 * 구매대행 주문 1건 원가.
 * 🔴 소액면세 판정은 **상품가(운임 제외)** 로(시행규칙 §45②1), 한도를 넘으면 과세가격은 **상품가+운임 전체**(CIF).
 *    USD 는 센트 단위로 반올림해 비교한다(CNY→원→USD 환산의 부동소수 오차로 150.00 이 150.0000001 이 되지 않게).
 */
export function proxyLandedCost(input: ProxyCostInput): ProxyCostResult {
  const units = Math.max(1, Math.floor(input.unitsPerOrder ?? 1));
  if (!positive(input.unitPrice)) return { ok: false, mode: "overseas_proxy", reason: "현지 상품가가 없어 원가를 계산할 수 없습니다" };
  if (!positive(input.fx.rate)) return { ok: false, mode: "overseas_proxy", reason: `${input.fx.currency} 환율이 없어 원가를 계산할 수 없습니다` };
  const fx = input.fx;
  const goodsLocal = input.unitPrice * units;
  const goodsKrw = Math.round(goodsLocal * fx.rate);
  const platformShipKrw = nonNegative(input.platformShipping) ? Math.round(input.platformShipping * fx.rate) : null;
  const forwarder = input.forwarderNeeded ? (nonNegative(input.forwarderKrw) ? Math.round(input.forwarderKrw) : null) : 0;
  const shippingMissing = platformShipKrw === null || forwarder === null;
  const freightKrw = (platformShipKrw ?? 0) + (forwarder ?? 0);

  const usOrigin = (input.shipFrom ?? "").toUpperCase() === "US";
  const limitUsd = usOrigin && !input.listClearanceExcluded ? DE_MINIMIS_USD_US : DE_MINIMIS_USD;
  const goodsUsd = usdOf(goodsLocal * fx.rate, goodsLocal, fx);
  const unitUsd = usdOf(input.unitPrice * fx.rate, input.unitPrice, fx);
  const status: ProxyCostOk["deMinimis"]["status"] = goodsUsd == null ? "unknown" : goodsUsd <= limitUsd ? "exempt" : "taxable";
  const maxUnitsWithinLimit = unitUsd != null && unitUsd > 0 ? Math.floor(cents(limitUsd / unitUsd) + 1e-9) : null;
  const basis =
    limitUsd === DE_MINIMIS_USD_US
      ? "한미 FTA 특송 특례 USD 200(특송고시 제2026-56호 §9①) — 미국 출발 목록통관 물품"
      : `관세법 시행규칙 §45②1 — 상품가(운임·보험 제외) USD 150 이하 자가사용 면세${input.listClearanceExcluded ? " · 목록통관 배제 품목이라 일반 수입신고(150 한도 적용은 가정)" : ""}`;

  const pick = dutyPickOf(input.dutyRate, input.hint);
  const taxBearer = input.taxBearer ?? "customer";
  const vatBasis = input.vatBasis ?? "full_sale";
  // 면세가 아니거나 판정 못 하면(USD 환율 없음) 과세 시 세금을 계산해 둔다 — 미확인은 과세로 보고 숫자를 보인다
  const importTax =
    status === "exempt"
      ? null
      : (() => {
          const cif = goodsKrw + freightKrw;
          const duty = Math.round(cif * pick.rate);
          const vat = Math.round((cif + duty) * IMPORT_VAT_RATE);
          return { cif, duty, vat, dutyRate: pick.rate, dutyLabel: pick.label };
        })();
  const sellerTax = taxBearer === "seller" && importTax ? importTax.duty + importTax.vat : 0;
  const overseasPaid = goodsKrw + freightKrw;
  const inputVatGap = vatBasis === "full_sale" ? Math.round(overseasPaid / 11) : 0;
  const cost = overseasPaid + sellerTax + inputVatGap;

  const lines: CostLine[] = [
    fxLine(fx),
    {
      key: "goods",
      label: `상품가 ${input.unitPrice.toLocaleString("ko-KR")} ${fx.currency}${units > 1 ? ` × ${units}개` : ""}`,
      amountKrw: goodsKrw,
      tag: "확인",
      note: "판매처 게시가 × 환율",
      inCost: true,
    },
    platformShipKrw === null
      ? { key: "platformShipping", label: "판매처 배송비", amountKrw: 0, tag: "미확인", note: "게시 배송비 없음 — 0 으로 계산(원가 하한)", inCost: true }
      : { key: "platformShipping", label: "판매처 배송비", amountKrw: platformShipKrw, tag: "확인", note: "판매처 게시 배송비 × 환율", inCost: true },
    !input.forwarderNeeded
      ? { key: "forwarder", label: "배대지", amountKrw: 0, tag: "가정", note: "판매처 한국 직배송으로 보고 배대지 비용 없음", inCost: true }
      : forwarder === null
        ? { key: "forwarder", label: "배대지(국제 운송·국내 배송)", amountKrw: 0, tag: "미확인", note: "배대지 요금 미입력 — 0 으로 계산(원가 하한). 무게 × 요율로 입력하십시오", inCost: true }
        : { key: "forwarder", label: "배대지(국제 운송·국내 배송)", amountKrw: forwarder, tag: "가정", note: "운영자 입력 요금 — 실주문 실측 전", inCost: true },
    {
      key: "deMinimis",
      label:
        status === "unknown"
          ? `소액면세 판정 불가 — USD 환율 없음(한도 USD ${limitUsd})`
          : `주문 1건 상품가 USD ${goodsUsd!.toFixed(2)} ${status === "exempt" ? "≤" : ">"} 한도 USD ${limitUsd} → ${status === "exempt" ? "관·부가세 면제" : "과세"}`,
      amountKrw: 0,
      tag: status === "unknown" ? "미확인" : "확인",
      note: basis,
      inCost: false,
    },
  ];
  if (importTax) {
    const who = taxBearer === "seller" ? "판매자 부담(관부가세 포함 판매)" : "구매자가 통관 때 납부 — 판매자 원가 아님";
    lines.push(
      { key: "duty", label: `관세 ${(pick.rate * 100).toFixed(0)}% (과세가격 ${won(importTax.cif)} = 상품가 + 운임)`, amountKrw: importTax.duty, tag: "가정", note: `${pick.label} · ${who}`, inCost: taxBearer === "seller" },
      { key: "importVat", label: "수입부가세 10%", amountKrw: importTax.vat, tag: "확인", note: `부가세법 §29② · ${who}`, inCost: taxBearer === "seller" },
    );
  }
  lines.push(
    vatBasis === "full_sale"
      ? {
          key: "inputVatGap",
          label: "매출 부가세 차이(해외 매입분 매입세액 공제 없음)",
          amountKrw: inputVatGap,
          tag: "가정",
          note: "대행수수료 과세가 인정되지 않으면 판매가 전체에 부가세가 붙고 해외 매입분은 공제가 없다 — 국내 매입(공제 가능) 대비 차이 = 해외 매입액 ÷ 11. 세무 확인 전 보수 기준",
          inCost: true,
        }
      : {
          key: "inputVatGap",
          label: "매출 부가세 차이 없음(대행수수료만 과세)",
          amountKrw: 0,
          tag: "가정",
          note: "국세청 해석(단순 구매대행은 수수료가 공급가액) 적용 — 인보이스·배송 증빙으로 소명 필요",
          inCost: true,
        },
  );

  const warnings: string[] = [];
  if (status === "taxable" && taxBearer === "customer") {
    warnings.push(`주문 1건 상품가가 USD ${limitUsd}를 넘어 구매자가 통관 때 관·부가세 ${won(importTax!.duty + importTax!.vat)}을 따로 냅니다 — 판매 부적합(관부가세 포함 판매로 바꾸면 원가 ${won(cost + importTax!.duty + importTax!.vat)})`);
  }
  if (status === "unknown") warnings.push("USD 환율이 없어 소액면세 여부를 판정하지 못했습니다 — 과세로 보고 세금을 표시합니다");
  if (maxUnitsWithinLimit != null && maxUnitsWithinLimit >= 1) {
    warnings.push(`한 주문 ${maxUnitsWithinLimit}개까지 한도 안 — 쿠팡 최대 구매 수량을 이 값 이하로 두십시오`);
  }
  warnings.push("같은 날 같은 국가에서 같은 구매자가 여러 건 들여오면 합산해 한도를 판정합니다(수입통관고시 §68 — 세부 기준 미확인)");
  if (shippingMissing) warnings.push("배송비 일부가 미입력이라 원가는 하한입니다");

  return {
    ok: true,
    mode: "overseas_proxy",
    cost,
    unitsPerOrder: units,
    goodsKrw,
    freightKrw,
    deMinimis: { status, limitUsd, goodsUsd, maxUnitsWithinLimit, basis },
    importTax,
    taxBearer,
    customerPaysTax: status === "taxable" && taxBearer === "customer",
    vatBasis,
    inputVatGap,
    shippingMissing,
    lines,
    warnings,
  };
}

export interface StockCostInput {
  /** 상품 단가(현지 통화) */
  unitPrice: number;
  fx: FxBasis;
  /** 최소 주문 수량. null = 모름(1 로 본다) */
  moq: number | null;
  /** 발주 수량. 없거나 MOQ 보다 작으면 MOQ */
  orderQty?: number | null;
  /** 판매처 게시 배송비(현지 통화, 로트 1회 — 현지 창고까지). null = 모름 */
  platformShipping?: number | null;
  /** 국제 운임(원, 로트 합계 — 해운 LCL·항공 견적). 운영자 입력. null = 미입력 */
  freightKrw: number | null;
  /** 적하보험(원, 로트 합계). 없으면 0(소액 화물 통상 미부보 — 가정) */
  insuranceKrw?: number | null;
  /** 통관수수료(관세사·창고, 원, 로트 합계). null = 미입력 */
  customsFeeKrw: number | null;
  /** 국내 입고 운송(원, 로트 합계). null = 미입력 */
  inboundKrw: number | null;
  hint?: string | null;
  dutyRate?: number;
}

export interface StockCostOk {
  ok: true;
  mode: "overseas_stock";
  /** 🔴 판매 1개 원가 = (CIF + 관세 + 통관수수료 + 입고 운송) ÷ 수량. 수입부가세는 빠진다(매입세액 공제) */
  cost: number;
  qty: number;
  moq: number;
  /** 수량을 MOQ 로 올렸는가 */
  raisedToMoq: boolean;
  goodsKrw: number;
  cif: number;
  duty: number;
  dutyRate: number;
  dutyLabel: string;
  /** 통관 때 선납하는 수입부가세(로트 합계) — 운전자본 */
  vatPrepay: number;
  /** 로트를 들여와 팔기 전까지 묶이는 돈 = CIF + 관세 + 수입부가세 + 통관수수료 + 입고 운송 */
  workingCapital: number;
  /** 미입력이라 0 으로 계산한 항목(원가 하한 사유) */
  missing: string[];
  shippingMissing: boolean;
  lines: CostLine[];
  warnings: string[];
}

export type StockCostResult = StockCostOk | { ok: false; mode: "overseas_stock"; reason: string };

/**
 * 사입 로트 원가 — 판매자가 수입자. 🔴 소액면세 분기 없음(§45②1 은 자가사용만 — 판매용 수입은 과세).
 * 과세가격·관세·수입부가세는 기존 landedCost(사업자 매입원가 규칙)를 그대로 쓴다.
 */
export function stockLandedCost(input: StockCostInput): StockCostResult {
  if (!positive(input.unitPrice)) return { ok: false, mode: "overseas_stock", reason: "현지 상품가가 없어 원가를 계산할 수 없습니다" };
  if (!positive(input.fx.rate)) return { ok: false, mode: "overseas_stock", reason: `${input.fx.currency} 환율이 없어 원가를 계산할 수 없습니다` };
  const fx = input.fx;
  const moq = positive(input.moq) ? Math.ceil(input.moq) : 1;
  const wanted = positive(input.orderQty) ? Math.ceil(input.orderQty) : moq;
  const qty = Math.max(moq, wanted);
  const raisedToMoq = positive(input.orderQty) && Math.ceil(input.orderQty) < moq;

  const goodsKrw = Math.round(input.unitPrice * qty * fx.rate);
  const platformShipKrw = nonNegative(input.platformShipping) ? Math.round(input.platformShipping * fx.rate) : null;
  const freight = nonNegative(input.freightKrw) ? Math.round(input.freightKrw) : null;
  const insurance = nonNegative(input.insuranceKrw) ? Math.round(input.insuranceKrw) : 0;
  const customsFee = nonNegative(input.customsFeeKrw) ? Math.round(input.customsFeeKrw) : null;
  const inbound = nonNegative(input.inboundKrw) ? Math.round(input.inboundKrw) : null;
  const missing = [
    ...(platformShipKrw === null ? ["판매처 배송비"] : []),
    ...(freight === null ? ["국제 운임"] : []),
    ...(customsFee === null ? ["통관수수료"] : []),
    ...(inbound === null ? ["국내 입고 운송"] : []),
  ];
  const shippingMissing = platformShipKrw === null || freight === null;

  const landed = landedCost({
    priceKrw: goodsKrw,
    shippingKrw: shippingMissing && platformShipKrw === null && freight === null ? null : (platformShipKrw ?? 0) + (freight ?? 0) + insurance,
    hint: input.hint,
    dutyRate: input.dutyRate,
  });
  if (!landed.ok) return { ok: false, mode: "overseas_stock", reason: landed.reason };
  // landedCost 는 운임을 모두 모르면 null 로 받는다 — 그때도 보험료는 과세가격에 넣는다
  const cif = landed.shippingMissing ? landed.cif + insurance : landed.cif;
  const duty = landed.shippingMissing ? Math.round(cif * landed.dutyRate) : landed.duty;
  const vatPrepay = landed.shippingMissing ? Math.round((cif + duty) * IMPORT_VAT_RATE) : landed.vatPrepay;
  const lotCost = cif + duty + (customsFee ?? 0) + (inbound ?? 0);
  const cost = Math.round(lotCost / qty);
  const workingCapital = lotCost + vatPrepay;

  const lines: CostLine[] = [
    fxLine(fx),
    { key: "goods", label: `상품가 ${input.unitPrice.toLocaleString("ko-KR")} ${fx.currency} × ${qty.toLocaleString("ko-KR")}개`, amountKrw: goodsKrw, tag: "확인", note: "판매처 게시가 × 환율", inCost: true },
    platformShipKrw === null
      ? { key: "platformShipping", label: "판매처 배송비(현지)", amountKrw: 0, tag: "미확인", note: "게시 배송비 없음 — 0 으로 계산(원가 하한)", inCost: true }
      : { key: "platformShipping", label: "판매처 배송비(현지)", amountKrw: platformShipKrw, tag: "확인", note: "판매처 게시 배송비 × 환율(로트 1회로 봄 — 가정)", inCost: true },
    freight === null
      ? { key: "freight", label: "국제 운임", amountKrw: 0, tag: "미확인", note: "해운·항공 견적 미입력 — 0 으로 계산(원가 하한)", inCost: true }
      : { key: "freight", label: "국제 운임", amountKrw: freight, tag: "가정", note: "운영자 입력 견적", inCost: true },
    ...(insurance > 0 ? [{ key: "insurance", label: "적하보험", amountKrw: insurance, tag: "가정" as const, note: "운영자 입력", inCost: true }] : []),
    { key: "duty", label: `관세 ${(landed.dutyRate * 100).toFixed(0)}% (과세가격 ${won(cif)})`, amountKrw: duty, tag: "가정", note: `${landed.dutyLabel} · 판매용 수입이라 소액면세 없음(§45②1 은 자가사용만)`, inCost: true },
    customsFee === null
      ? { key: "customsFee", label: "통관수수료", amountKrw: 0, tag: "미확인", note: "관세사·창고 견적 미입력 — 0 으로 계산(원가 하한)", inCost: true }
      : { key: "customsFee", label: "통관수수료", amountKrw: customsFee, tag: "가정", note: "운영자 입력 견적", inCost: true },
    inbound === null
      ? { key: "inbound", label: "국내 입고 운송", amountKrw: 0, tag: "미확인", note: "입고 운송 견적 미입력 — 0 으로 계산(원가 하한)", inCost: true }
      : { key: "inbound", label: "국내 입고 운송", amountKrw: inbound, tag: "가정", note: "운영자 입력 견적", inCost: true },
    { key: "importVat", label: "수입부가세 10%(선납 — 매입세액 공제로 회수)", amountKrw: vatPrepay, tag: "확인", note: "부가세법 §29②·§38①2 — 원가가 아니라 운전자본", inCost: false },
  ];
  const warnings: string[] = [];
  if (raisedToMoq) warnings.push(`발주 수량 ${Math.ceil(input.orderQty!)}개가 최소 주문 수량보다 적어 ${moq}개로 계산했습니다`);
  if (missing.length) warnings.push(`미입력(0 으로 계산 — 원가 하한): ${missing.join(" · ")}`);
  warnings.push(`로트 ${qty.toLocaleString("ko-KR")}개를 팔기 전까지 운전자본 ${won(workingCapital)}이 묶입니다(수입부가세 ${won(vatPrepay)} 포함 — 신고 후 환급)`);

  return {
    ok: true,
    mode: "overseas_stock",
    cost,
    qty,
    moq,
    raisedToMoq,
    goodsKrw,
    cif,
    duty,
    dutyRate: landed.dutyRate,
    dutyLabel: landed.dutyLabel,
    vatPrepay,
    workingCapital,
    missing,
    shippingMissing,
    lines,
    warnings,
  };
}

/** 방식별 원가 — 같은 진입점에서 모드로 가른다 */
export function landedCostFor(mode: "overseas_proxy", input: ProxyCostInput): ProxyCostResult;
export function landedCostFor(mode: "overseas_stock", input: StockCostInput): StockCostResult;
export function landedCostFor(mode: OverseasMode, input: ProxyCostInput | StockCostInput): ProxyCostResult | StockCostResult {
  return mode === "overseas_proxy" ? proxyLandedCost(input as ProxyCostInput) : stockLandedCost(input as StockCostInput);
}
