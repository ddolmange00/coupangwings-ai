/** S13 문구·주소 — 순수 함수(시험 대상) */

/** 제안 질문 — 목표 대비 지금 할 일 3가지(GoalEditor.tsx:137-142 StrategyButton 질문문을 <데이터> 기준으로) */
export function goalQuestion(now: Date): string {
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(1, last - now.getDate() + 1);
  return (
    `이번달 ${daysLeft}일 남았습니다. <데이터>의 이번달 목표·최근 30일 매출·목표까지 차이와 소싱 후보·연결 상태를 근거로, ` +
    `목표에 닿기 위해 지금 당장 해야 할 일을 우선순위대로 3가지만 구체적으로 제시하십시오. 데이터에 없는 것은 없다고 말하고 지어내지 마십시오.`
  );
}

export const SUGGESTIONS: readonly { label: string; question: (now: Date) => string }[] = [
  { label: "목표 대비 지금 할 일 3가지", question: goalQuestion },
  { label: "소싱 후보 중 먼저 볼 것", question: () => "<데이터>의 상위 소싱 후보 가운데 먼저 검토할 키워드 3개와 그 이유를 수치와 함께 말하십시오. 수치가 없으면 미확인이라고 쓰십시오." },
  { label: "다음 로드맵 단계에서 막힌 것", question: () => "<데이터>의 성장 로드맵 완료 목록을 보고, 지금 단계에서 아직 안 한 것 중 가장 먼저 해야 할 것과 이유를 말하십시오." },
];

/**
 * 로드맵 항목의 옛 주소 → 새 화면. 동업자에게 설정(주인 전용)은 링크를 주지 않는다(null).
 * spa=false 는 옛 화면(전체 이동).
 */
export function roadmapLink(href: string | null, owner: boolean): { href: string; spa: boolean } | null {
  if (!href) return null;
  const MAP: Readonly<Record<string, string>> = {
    "/sourcing": "/sourcing",
    "/products": "/products",
    "/orders": "/orders",
    "/cs": "/orders?tab=inquiry",
    "/profit": "/results?tab=settlement",
    "/tax": "/results?tab=tax",
    "/ops": "/results",
    "/settings": "/settings",
    // 상품 등록은 검수 흐름으로(SKU → 초안 → 검수 → 등록)
    "/products/new": "/review",
  };
  if (href === "/settings" && !owner) return null;
  const to = MAP[href];
  return to ? { href: to, spa: true } : { href, spa: false };
}
