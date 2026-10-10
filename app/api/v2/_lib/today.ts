import type { TodayGoal, TodayRow, TodayRowId } from "@/ui/src/lib/api/contract/today";

/**
 * S1 #7 모양 — 순수 함수(시험 대상). I/O(쿠팡·DB)는 라우트가 하고 결과를 여기 넘긴다.
 * 🔴 실패는 count null + 사유. 0 으로 채우지 않는다. 429 는 대응(잠시 뒤 새로고침)을 붙인다(TodayCards.tsx 계승).
 */

/** 조회 결과 하나 — 건수와 가장 오래된 시각, 또는 실패 사유 */
export type Tally = { count: number; oldestAt: string | null; note?: string } | { error: string };

export function hint429(reason: string): string {
  return reason.includes("429") ? `${reason.trim()} — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오` : reason.trim();
}

/** 시각 목록에서 가장 이른 것(ISO 로 바꿔 돌려준다). 못 읽는 값은 건너뛴다 */
export function oldest(values: readonly (string | null | undefined)[]): string | null {
  let best: number | null = null;
  for (const v of values) {
    if (!v) continue;
    const t = Date.parse(v);
    if (Number.isNaN(t)) continue;
    if (best === null || t < best) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}

const ROWS: readonly { id: TodayRowId; label: string; href: string; spa: boolean; note: string; coupang: boolean }[] = [
  { id: "review", label: "검수 대기 초안", href: "/review", spa: true, note: "사람이 볼 차례", coupang: false },
  { id: "paid", label: "결제완료 주문", href: "/orders?tab=approve", spa: true, note: "최근 7일 · 발주 확인 대기", coupang: true },
  { id: "invoice", label: "송장 입력 대기", href: "/orders?tab=invoice", spa: true, note: "최근 7일 · 상품준비중", coupang: true },
  { id: "inquiry", label: "미답변 문의", href: "/orders?tab=inquiry", spa: true, note: "최근 7일 · 24시간 안 답변 = 판매자 점수", coupang: true },
  { id: "return", label: "반품 처리 대기", href: "/orders?tab=return", spa: true, note: "최근 7일 · 완료 전", coupang: true },
  { id: "blocked", label: "노출제한 상품", href: "/products?filter=blocked", spa: true, note: "지금 판매 노출이 막힌 상품", coupang: true },
  { id: "supplier", label: "공급사 경보 미해소", href: "/products?filter=alert", spa: true, note: "품절·가격변동·상품 사라짐", coupang: false },
  { id: "floor", label: "손익분기 미달 상품", href: "/products?filter=belowFloor", spa: true, note: "판매가 < 원가 장부 손익분기가", coupang: true },
  // 저장된 마지막 점검(listing_check · lib/listingCheckStore.ts storedListingTallies) — 오늘 화면은 쿠팡을 더 부르지 않는다
  { id: "rejected", label: "반려된 상품", href: "/products?filter=rejected", spa: true, note: "쿠팡 승인 반려 · 사유 보고 Wing 에서 고치기", coupang: true },
  { id: "priceCheck", label: "가격 조정 제안", href: "/products?filter=priceCheck", spa: true, note: "최소마진 미달 · 같은 상품 시세와 10% 넘게 차이", coupang: true },
];

export function isCoupangRow(id: TodayRowId): boolean {
  return ROWS.find((r) => r.id === id)?.coupang ?? false;
}

/** 10행(주문·응대 8행 + 등록 상태·가격 점검 2행) — 순서 고정. 쿠팡 업체코드가 없으면 쿠팡 행은 싣지 않는다(화면이 "업체코드 미설정" 1줄을 대신 그린다) */
export function buildRows(tallies: Partial<Record<TodayRowId, Tally>>, vendorSet: boolean): TodayRow[] {
  const out: TodayRow[] = [];
  for (const def of ROWS) {
    if (def.coupang && !vendorSet) continue;
    const t = tallies[def.id] ?? { error: "조회하지 않았습니다" };
    const base = { id: def.id, label: def.label, href: def.href, spa: def.spa };
    if ("error" in t) out.push({ ...base, count: null, oldestAt: null, reason: hint429(t.error), note: def.note });
    else out.push({ ...base, count: t.count, oldestAt: t.oldestAt, reason: null, note: t.note ? `${def.note} · ${t.note}` : def.note });
  }
  return out;
}

/** 이번 달 남은 날(오늘 포함) */
export function daysLeftInMonth(now: Date): number {
  return Math.max(1, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1);
}

export function buildGoal(target: number, isSet: boolean, sales: number | null, error: string | null, now: Date): TodayGoal {
  return {
    target,
    isSet,
    sales: error ? null : sales,
    gap: error || sales === null ? null : Math.max(0, target - sales),
    daysLeft: daysLeftInMonth(now),
    source: "쿠팡 정산 API · 최근 30일",
    reason: error ? hint429(error) : null,
  };
}
