import { productSearchQueries } from "./marketSearch.ts";
import { productSimilarity } from "./productMatch.ts";

/** 선택 상품용 공급 검색어: 정확한 제목 → 사용자가 발견한 키워드 → 제목 축약 순서. */
export function supplySearchQueries(title: string, contextKeyword = ""): string[] {
  return [...new Set(
    [title.trim(), contextKeyword.trim(), ...productSearchQueries(title)]
      .filter((value) => value.length >= 2),
  )];
}

/** 제목상 유사 후보가 하나라도 있으면 더 넓은 검색어 호출을 멈춰도 된다. */
export function hasPlausibleSupplyCandidate(targetTitle: string, candidateTitles: string[]): boolean {
  return candidateTitles.some((title) => productSimilarity(targetTitle, title) >= 0.5);
}
