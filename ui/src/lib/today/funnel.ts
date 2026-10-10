import type { FunnelStage } from "../api/contract/funnel";

/**
 * 홈 판매 퍼널 표기 — 순수 함수(시험 대상: ui/tests/funnel.test.ts).
 */

/** 불러오는 동안 자리 — 계약의 단계 순서·이름과 같다 */
export const STAGE_SKELETON = ["추천 키워드", "후보 상품 있는 키워드", "초안", "등록 준비 완료", "쿠팡 등록", "판매"] as const;

/** 넘어온 비율 — 10% 미만은 소수 한 자리(0.4%), 0 은 "0%", 그 위는 정수 */
export function pctText(pct: number): string {
  if (!Number.isFinite(pct)) return "—";
  if (pct === 0) return "0%";
  if (pct < 10) return `${(Math.round(pct * 10) / 10).toLocaleString("ko-KR")}%`;
  return `${Math.round(pct).toLocaleString("ko-KR")}%`;
}

/** 화면 낭독용 한 줄 — 이름 · 수(모르면 사유) · 넘어온 비율 · 첫 막힘 */
export function stageAria(s: FunnelStage, worst: boolean): string {
  const n = s.count === null ? `모름(${s.reason ?? "사유 없음"})` : `${s.countLabel} ${s.count.toLocaleString("ko-KR")}${s.unit}`;
  const conv = s.conversion ? ` · ${s.conversion.label} · ${pctText(s.conversion.pct)}` : "";
  const block = s.blockers[0] ? ` · 막힘 ${s.blockers[0].label} ${s.blockers[0].count === null ? "모름" : s.blockers[0].count.toLocaleString("ko-KR")}` : "";
  return `${s.label}: ${n}${conv}${block}${worst ? " · 가장 많이 빠지는 단계" : ""}`;
}
