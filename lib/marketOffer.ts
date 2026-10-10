/** 제목에 명시된 판매 조건만 읽는다. 조건 미표기를 신품·일반가 확인으로 해석하지 않는다. */
export interface OfferTerms {
  condition: "중고" | "리퍼" | "전시품" | null;
  price: "렌탈·분할 납부" | "회원·쿠폰 조건" | null;
}

// 한글에도 단어 경계를 적용한다. 커피드리퍼·슬리퍼·리퍼블릭·중고등학생은 상태 표기가 아니다.
const RENTAL = /(?<![a-z0-9가-힣])(?:렌탈(?:료|상품)?|렌트|대여(?:료|상품)?|rental|월\s*[\d,]+\s*원|월\s*납부)(?![a-z0-9가-힣])/i;
const CONDITIONAL = /(?<![a-z0-9가-힣])(?:회원(?:전용가?|할인가|가)|와우회원가|쿠폰(?:적용가|할인가|가)|카드(?:할인가|청구할인)|멤버십가)(?![a-z0-9가-힣])/i;
const USED = /(?<![a-z0-9가-힣])(?:보증\s*중고|중고(?:품|상품|제품)?|used|pre[- ]?owned)(?![a-z0-9가-힣])/i;
const REFURBISHED = /(?<![a-z0-9가-힣])(?:리퍼(?:브|비시|상품|제품)?|refurbished|renewed)(?![a-z0-9가-힣])/i;
const DISPLAY = /(?<![a-z0-9가-힣])(?:전시품|전시상품|전시제품)(?![a-z0-9가-힣])/i;

export function offerTerms(title: string): OfferTerms {
  const text = title.normalize("NFKC").replace(/<[^>]*>/g, " ");
  return {
    condition: USED.test(text) ? "중고" : REFURBISHED.test(text) ? "리퍼" : DISPLAY.test(text) ? "전시품" : null,
    price: RENTAL.test(text) ? "렌탈·분할 납부" : CONDITIONAL.test(text) ? "회원·쿠폰 조건" : null,
  };
}

/** 일반 구매가를 집계하는 키워드 통계용. 원본 상품 기록 자체를 삭제하는 규칙은 아니다. */
export function regularOfferIssue(title: string): string | null {
  const terms = offerTerms(title);
  return terms.price ? `${terms.price} 표기 — 일반 일시불 가격 확인 필요`
    : terms.condition ? `${terms.condition} 표기 — 일반 상품과 상태 조건이 다름` : null;
}

/** 동일품·유사품 모두 가격의 구매 조건이 맞아야 한다. 같은 중고/리퍼 상태의 대조는 유지한다. */
export function offerComparisonIssue(source: string, candidate: string): string | null {
  const a = offerTerms(source), b = offerTerms(candidate);
  if (a.price || b.price) return `${b.price ?? a.price} 표기 — 일반 일시불 가격 확인 필요`;
  if (a.condition !== b.condition) return `상품 상태 표기가 다릅니다 — 매입 ${a.condition ?? "미표기"}, 시장 ${b.condition ?? "미표기"}`;
  return null;
}
