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
 */

const TEXTILE_HINTS = [
  "침구", "이불", "패드", "베개", "커버", "시트", "요",
  "의류", "티셔츠", "셔츠", "바지", "원피스", "잠옷", "속옷", "양말",
  "섬유", "타월", "수건", "커튼", "러그", "카페트", "카펫",
  "textile", "bedding", "duvet", "pillow", "apparel", "clothing", "shirt", "towel",
];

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
  const textile = TEXTILE_HINTS.some((k) => h.includes(k.toLowerCase()));
  return textile
    ? {
        rate: DUTY_RATE_TEXTILE,
        textile: true,
        label: "섬유·침구·의류 13% (상품명 기준 추정 — HS 코드 확인 필요)",
      }
    : { rate: DUTY_RATE_DEFAULT, textile: false, label: "소비재 기본 8%" };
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
 * 총 수입원가.
 *
 * 배송비를 모르면 **상품가만으로** 계산하되 `shippingMissing` 을 세워 화면이
 * "배송비 미입력 — 실주문 실측 필요"를 함께 띄우게 한다. 배송비 0 을 가정한 원가를
 * 확정값처럼 보여주지 않기 위해서다.
 */
export function landedCost(input: LandedInput): LandedResult {
  if (!Number.isFinite(input.priceKrw) || input.priceKrw <= 0) {
    return { ok: false, reason: "상품가 환산값이 없어 원가를 계산할 수 없습니다" };
  }

  const pick = input.dutyRate
    ? {
        rate: input.dutyRate,
        textile: false,
        label: `관세 ${(input.dutyRate * 100).toFixed(1)}% 지정`,
      }
    : pickDutyRate(input.hint);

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
