import type { OrdersTab } from "../api/contract/orders";

/** S11 표기·입력 검사 — 순수 함수(시험 대상) */

export const TABS: readonly { id: OrdersTab; label: string; empty: string }[] = [
  { id: "approve", label: "결제완료 승인", empty: "최근 7일 결제완료 주문 없음" },
  { id: "invoice", label: "송장 입력", empty: "송장을 기다리는 상품준비중 주문 없음" },
  { id: "shipping", label: "배송중", empty: "최근 60일 배송지시·배송중 주문 없음" },
  { id: "cancel", label: "취소 요청", empty: "최근 7일 고객 취소 요청 없음" },
  { id: "inquiry", label: "미답변 문의", empty: "최근 7일 미답변 문의 없음" },
  { id: "callcenter", label: "고객센터 문의", empty: "최근 7일 쿠팡 고객센터가 넘긴 문의 없음" },
  { id: "return", label: "반품", empty: "최근 7일 처리할 반품 없음" },
  { id: "exchange", label: "교환", empty: "최근 7일 처리할 교환 없음" },
];

export function tabFrom(raw: string | null): OrdersTab {
  return TABS.find((t) => t.id === raw)?.id ?? "approve";
}

/** 송장번호 — 공백·하이픈을 빼고 숫자만 10~13자리(택배사별 자릿수는 서버가 다시 본다) */
export function checkInvoice(raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const v = raw.replace(/[\s-]/g, "");
  if (!v) return { ok: false, reason: "송장번호를 넣으십시오" };
  if (!/^\d+$/.test(v)) return { ok: false, reason: "송장번호는 숫자만 됩니다" };
  if (v.length < 8 || v.length > 16) return { ok: false, reason: `송장번호 자릿수가 이상합니다 — ${v.length}자리(택배사 표 8~16자리)` };
  return { ok: true, value: v };
}

export const REPLY_MAX = 2000;

export function checkReply(text: string): { ok: true } | { ok: false; reason: string } {
  const t = text.trim();
  if (!t) return { ok: false, reason: "답변이 비었습니다" };
  if (t.length > REPLY_MAX) return { ok: false, reason: `답변은 ${REPLY_MAX.toLocaleString("ko-KR")}자 이하여야 합니다 — 지금 ${t.length}자` };
  return { ok: true };
}
