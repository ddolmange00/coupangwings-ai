/**
 * 목표 역산 — 월매출 1,000만원(CLAUDE.md §1).
 *
 * 여기 있는 것은 전부 **산수**다. 전환율·상품당 판매량 같은 미확인 값을
 * 지어내지 않는다. 모르는 것은 화면에서 `미확인`으로 두고, 아는 것(수수료·원가)만
 * 계산에 넣는다.
 */
import {
  DEFAULT_CATEGORY_FEE,
  PAYMENT_FEE_RATE,
  VAT_RATE,
  MONTHLY_SERVICE_FEE,
  SERVICE_FEE_THRESHOLD,
} from "./margin.ts";

/**
 * 월매출 목표의 **기본값**(원).
 * 🔴 실제 목표는 `lib/settings.ts` 의 `readSettings().monthlyTarget` 이다 —
 *    대표님이 화면에서 바꾸므로 화면·계산은 그 값을 받아 써야 한다.
 *    이 상수는 아직 목표를 정하지 않았을 때의 출발점일 뿐이다.
 */
export const MONTHLY_TARGET = 10_000_000;

/** "1,000만" 처럼 사람이 읽는 금액 */
export function manwon(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(n % 100_000_000 === 0 ? 0 : 1)}억`;
  return `${Math.round(n / 10_000).toLocaleString("ko-KR")}만`;
}

/** 실효 수수료율 — 판매수수료 + 결제수수료에 부가세 */
export const EFFECTIVE_FEE = (DEFAULT_CATEGORY_FEE + PAYMENT_FEE_RATE) * (1 + VAT_RATE);

/**
 * 월 서비스 이용료 — 값과 임계는 margin.ts 가 SSOT 다.
 * 여기서 55_000·1_000_000 을 다시 적으면 한쪽만 고쳐지는 이원화가 생긴다(적대 검수 B-20).
 */
export const SERVICE_FEE = MONTHLY_SERVICE_FEE;

/** 객단가로 필요 주문 건수를 역산한다. 노동량이 여기서 나온다. */
export function ordersNeeded(aov: number, target = MONTHLY_TARGET) {
  const monthly = target / aov;
  return { monthly, daily: monthly / 30 };
}

/**
 * 매입원가율로 순이익을 역산한다.
 * ⚠️ 현재 화면 참조 0건 — 대시보드의 고정 원가율표를 걷어내며 소비처가 사라졌다(2026-08-03).
 *    산수 자체는 맞고 AI 전략·소싱 판정에서 쓸 여지가 있어 남겨두되, 다음 정리 때
 *    끝내 안 쓰이면 지운다.
 */
export function profitAt(costRatio: number, revenue = MONTHLY_TARGET) {
  const netRate = 1 - costRatio - EFFECTIVE_FEE;
  return {
    netRate,
    profit:
      Math.round(revenue * netRate) - (revenue > SERVICE_FEE_THRESHOLD ? SERVICE_FEE : 0),
  };
}

/**
 * 이 상품을 몇 개 팔아야 목표에 닿는가.
 *
 * ⚠️ "팔린다"를 가정하지 않는다. 이건 "만약 팔린다면 몇 개"라는 산수이지 예측이 아니다.
 */
export function contribution(sellPrice: number, margin: number, target = MONTHLY_TARGET) {
  if (sellPrice <= 0) return null;
  const unitsForRevenue = Math.ceil(target / sellPrice);
  return {
    unitsForRevenue,
    dailyUnits: unitsForRevenue / 30,
    profitIfHit: margin * unitsForRevenue,
  };
}

/**
 * 🔴 시장가와 매입가가 **같은 물건인지** 판정한다.
 *
 * 키워드가 같아도 도매 시장과 소매 시장이 파는 물건이 다를 수 있다(실측 2026-08-03):
 *   전기자전거  매입 8,605원 / 시장 923,500원 = **107배** → 도매는 부품, 소매는 완성차
 *   침대        매입 12,400원 / 시장 541,830원 = 44배   → 도매는 부속, 소매는 침대
 *   KT          매입 1,950원 / 시장 109,220원 = 56배    → 애초에 상품 키워드가 아님
 * 이걸 그대로 빼면 "마진 84%" 같은 숫자가 나오고, 그 숫자로 소싱하면 망한다.
 *
 * 반대로 배수가 낮으면 같은 급이다:
 *   냉감패드 1.3배 · 나이키운동화 0.9배 · 네일 4.0배
 *
 * 현실적인 위탁 원가율 40~70% → 배수 1.4~2.5. 아주 좋은 조건(원가율 25%)이어도 4배.
 * 그래서 **5배 초과는 다른 물건으로 본다.**
 *
 * 🔴 SOURCING §2.7.2 — 상품단위 대조가 붙은 키워드부터 이 휴리스틱을 대체한다 (2026-08-03).
 *    `product_match` 에 verdict='matched' 행이 있으면 도매 상품과 시장 상품이
 *    **같은 물건임을 이미 대조로 확인한 것**이므로 배수 게이트를 적용하지 않는다
 *    (게이트는 "키워드가 같다"만 알던 시절의 대리 판정이었다).
 *    매칭이 아직 없는 키워드에만 기존 배수 게이트가 남는다 — 매칭 커버리지가
 *    100% 가 되면 이 함수 전체를 지운다.
 */
export const MAX_PLAUSIBLE_RATIO = 5;

export type PriceBasis = "product_match" | "ratio_gate";

export function priceComparable(
  cost: number,
  market: number,
  opts?: { productMatched?: boolean },
): { ok: boolean; ratio: number; reason: string; basis: PriceBasis } {
  const ratio = cost && market ? market / cost : 0;

  // 상품단위 대조가 있으면 배수를 보지 않는다 — 같은 상품임이 이미 확인됐다.
  if (opts?.productMatched) {
    return { ok: true, ratio, reason: "", basis: "product_match" };
  }
  if (!cost || !market) return { ok: false, reason: "값 없음", ratio: 0, basis: "ratio_gate" };
  if (ratio > MAX_PLAUSIBLE_RATIO)
    return {
      ok: false,
      ratio,
      reason: `시장가가 매입가의 ${ratio.toFixed(0)}배 — 도매와 소매가 다른 물건입니다`,
      basis: "ratio_gate",
    };
  return { ok: true, ratio, reason: "", basis: "ratio_gate" };
}

/**
 * 객단가 등급 — 노동량 관점. 싼 물건은 목표를 채우기에 노동이 과하다.
 * ⚠️ 목표는 대표님이 정한 값(settings.json)이어야 한다 — 고정 1,000만원을 박지 않는다.
 */
export function aovGrade(
  price: number,
  target = MONTHLY_TARGET,
): { label: string; tone: "good" | "warn" | "bad"; note: string } {
  const { daily } = ordersNeeded(price, target);
  if (daily <= 7) return { label: "여유", tone: "good", note: `하루 ${daily.toFixed(1)}건이면 됨` };
  if (daily <= 17) return { label: "빡셈", tone: "warn", note: `하루 ${daily.toFixed(0)}건 처리 필요` };
  return { label: "무리", tone: "bad", note: `하루 ${daily.toFixed(0)}건 — 본업 병행 불가` };
}
