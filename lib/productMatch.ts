import { calcMargin } from "./margin.ts";
import type { ShopItem } from "./marketSearch.ts";

export type MatchVerdict = "matched" | "ambiguous" | "no_match";

export interface ProductMatchEvaluation {
  verdict: MatchVerdict;
  marketName: string | null;
  marketPrice: number | null;
  similarity: number;
  margin: number | null;
  marginRate: number | null;
  breakeven: number | null;
  note: string;
}

function normalized(value: string): string {
  return value
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/\[[^\]]*]|\([^)]*\)/g, " ")
    .replace(/[^0-9a-z가-힣]+/g, " ")
    .trim();
}

function bigrams(value: string): Set<string> {
  const compact = normalized(value).replace(/\s+/g, "");
  const out = new Set<string>();
  for (let index = 0; index < compact.length - 1; index += 1) {
    out.add(compact.slice(index, index + 2));
  }
  return out;
}

/** 상품명 토큰 포함률과 문자 2-gram Dice 중 더 강한 근거를 쓴다. */
export function productSimilarity(source: string, candidate: string): number {
  const a = normalized(source);
  const b = normalized(candidate);
  if (!a || !b) return 0;
  const compactA = a.replace(/\s+/g, "");
  const compactB = b.replace(/\s+/g, "");
  if (compactA.length >= 4 && (compactA.includes(compactB) || compactB.includes(compactA))) {
    return 0.95;
  }
  const tokens = [...new Set(a.split(/\s+/).filter((token) => token.length >= 2))];
  const coverage = tokens.length
    ? tokens.filter((token) => compactB.includes(token)).length / tokens.length
    : 0;
  const left = bigrams(a);
  const right = bigrams(b);
  let overlap = 0;
  for (const pair of left) if (right.has(pair)) overlap += 1;
  const dice = left.size + right.size ? (2 * overlap) / (left.size + right.size) : 0;
  return Math.min(1, Math.max(coverage, dice));
}

export function evaluateProductMatch(
  sourceName: string,
  items: ShopItem[],
  input: { cost: number; shippingFee: number; shippingBearer: string },
): ProductMatchEvaluation {
  let best: { item: ShopItem; similarity: number } | null = null;
  for (const item of items) {
    const similarity = productSimilarity(sourceName, item.title);
    if (!best || similarity > best.similarity) best = { item, similarity };
  }
  if (!best) {
    return {
      verdict: "no_match",
      marketName: null,
      marketPrice: null,
      similarity: 0,
      margin: null,
      marginRate: null,
      breakeven: null,
      note: "시장가 검색 결과에 가격이 있는 상품이 없습니다",
    };
  }

  const similarity = Math.round(best.similarity * 1000) / 1000;
  // 🔴 matched 문턱 0.58→0.75 상향(대표님 2026-08-26): 67% 유사도가 "같은 상품"으로
  //    통과해 아반떼 키워드에 쏘나타 쿠션 마진이 붙었다. 같은 상품 주장은 강한 근거에서만.
  const verdict: MatchVerdict =
    similarity >= 0.75 ? "matched" : similarity >= 0.5 ? "ambiguous" : "no_match";
  const margin =
    verdict === "matched" && Number.isFinite(input.cost) && input.cost > 0
      ? calcMargin({
          sellPrice: best.item.lowestPrice,
          costPrice: input.cost,
          shippingFee: input.shippingFee,
          shippingBearer: input.shippingBearer === "P" ? "P" : "C",
        })
      : null;

  return {
    verdict,
    marketName: best.item.title,
    marketPrice: best.item.lowestPrice,
    similarity,
    margin: margin?.margin ?? null,
    marginRate: margin?.marginRate ?? null,
    breakeven: margin?.breakEvenPrice ?? null,
    note:
      verdict === "matched"
        ? "상품명 유사도가 기준을 통과했습니다 — 최종 동일 상품 여부는 링크·규격을 확인하십시오"
        : verdict === "ambiguous"
          ? "유사 후보는 있으나 동일 상품 확정 전 규격 확인이 필요합니다"
          : "검색 결과 중 동일 상품으로 볼 만한 후보가 없습니다",
  };
}
