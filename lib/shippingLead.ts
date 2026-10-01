import type { SupplyDetail } from "./domeggook.ts";

/**
 * 쿠팡 **출고 소요일**(outboundShippingTimeDay) — 공급사 실제 발송 속도로 정한다(예전에는 모든 상품 2일 고정).
 *
 * 근거:
 *  - 쿠팡: "출고소요일은 판매자가 주문을 확인한 후 실제로 상품을 출고하기까지 걸리는 시간 · 고객 도착예정일의 출발점 ·
 *    실제와 다르면 출고·배송 지연, 판매자점수 하락"(쿠팡 마켓플레이스 출고·배송 개념). 택배사 탓 지연도 판매자 점수가 깎이고,
 *    판매자 귀책 지연 반품은 쿠팡 직권 환불 + 배송비 판매자 부담(보도).
 *  - 도매꾹 getItemView: periodDeli = 상품준비기간(0 즉시 · 1 내일) · sendAvg = 결제 후 송장 입력까지 실측 평균 일수.
 *
 * 식: 공급사 발송일 = max(준비기간, 평균 발송일 올림) · 쿠팡 출고 소요일 = 공급사 발송일 + 위탁 발주 하루(BUFFER).
 *   위탁은 쿠팡 주문을 보고 사람이 도매매에 발주해야 공급사가 안다 — 밤 주문은 다음 날 발주된다.
 *   🔴 [가정] 발주 하루 — 발주 자동화(도매꾹 Private API setOrder, 권한 승인 전)가 붙으면 줄일 수 있다.
 * 모르면(두 값 다 없음) 보수적으로 DEFAULT 를 쓰고 사유를 남긴다.
 */
export const ORDER_BUFFER_DAYS = 1;
export const DEFAULT_OUTBOUND_DAYS = 3;
/** 이보다 길면 위탁으로 팔기에 느리다 — 경고(도착예정일이 경쟁 상품보다 늦게 보인다) */
export const SLOW_OUTBOUND_DAYS = 4;

export interface OutboundPlan {
  days: number;
  /** 사람이 읽는 근거 */
  basis: string;
  warning: string | null;
}

export function outboundDays(speed: SupplyDetail["shipSpeed"] | null | undefined): OutboundPlan {
  const prep = speed?.prepDays ?? null;
  const avg = speed?.sendAvgDays ?? null;
  if (prep == null && avg == null) {
    return {
      days: DEFAULT_OUTBOUND_DAYS,
      basis: `공급사 발송 속도 모름 — 보수적으로 ${DEFAULT_OUTBOUND_DAYS}일`,
      warning: "공급사 준비기간·평균 발송일을 받지 못했습니다 — 도매매 상품 페이지에서 발송 기간을 확인하십시오",
    };
  }
  const supplierDays = Math.max(prep ?? 0, Math.ceil(avg ?? 0));
  const days = Math.max(1, supplierDays + ORDER_BUFFER_DAYS);
  const parts = [
    prep != null ? `준비기간 ${prep === 0 ? "즉시" : `${prep}일`}` : null,
    avg != null ? `평균 발송 ${avg}일` : null,
    speed?.waiting ? `"${speed.waiting}"` : null,
  ].filter(Boolean);
  return {
    days,
    basis: `공급사 ${parts.join(" · ")} → 발송 ${supplierDays}일 + 위탁 발주 ${ORDER_BUFFER_DAYS}일 = ${days}일`,
    warning: days > SLOW_OUTBOUND_DAYS ? `출고 소요일 ${days}일 — 도착예정일이 늦게 보여 잘 안 팔리고, 늦으면 판매자 점수가 깎입니다` : null,
  };
}

/**
 * 공급사 휴가 중이면 출고가 안 된다 — 등록·판매를 막을 사유. 날짜를 못 읽으면 막지 않고 경고만(없는 사유를 만들지 않는다).
 * @returns null = 휴가 아님(또는 이미 끝남)
 */
export function vacationStop(
  vacation: SupplyDetail["vacation"] | null | undefined,
  now: Date = new Date(),
): { block: boolean; reason: string } | null {
  if (!vacation) return null;
  const parse = (s: string) => {
    const t = Date.parse(s.replace(" ", "T"));
    return Number.isFinite(t) ? t : null;
  };
  const start = parse(vacation.start);
  const end = parse(vacation.end);
  const label = `${vacation.start || "?"} ~ ${vacation.end || "?"}`;
  if (start == null || end == null) return { block: false, reason: `공급사 휴가 표시가 있습니다(${label}) — 날짜를 읽지 못했습니다. 도매매에서 확인하십시오` };
  // 끝나는 날은 하루 끝까지 휴가로 본다
  if (now.getTime() > end + 24 * 3600_000) return null;
  if (now.getTime() < start - 7 * 24 * 3600_000) return null;
  return now.getTime() >= start
    ? { block: true, reason: `공급사 휴가 중(${label}) — 이 기간 주문은 출고되지 않습니다` }
    : { block: false, reason: `공급사 휴가 예정(${label}) — 그 사이 들어온 주문은 늦게 나갑니다` };
}
