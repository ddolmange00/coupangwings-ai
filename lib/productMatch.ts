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

/**
 * 브랜드가 아닌 머리 토큰 — 도매 제목은 재질·형태를 앞에 두는 관행이 있다.
 * 이 목록에 걸리면 브랜드로 치지 않는다(실측: "스테인리스 칼블럭 칼꽂이"의 머리는 재질이다).
 */
const NOT_BRAND =
  /^(스텐|스테인|스테인리스|스테인레스|실리콘|플라스틱|원목|나무|우드|대나무|가죽|면|극세사|알루미늄|유리|세라믹|고급|프리미엄|대용량|미니|초소형|대형|소형|중형|신상|인기|정품|국산|수입|무료배송|당일발송|모던|심플|북유럽|빈티지|클래식|다용도|만능|휴대용|접이식|자동|수동|일회용|업소용|가정용|주방|욕실|거실|차량용|캠핑|무선|유선)$/;

/**
 * 제목 맨 앞의 **브랜드로 보이는 토큰**. 없으면 null.
 *
 * 실측(2026-09-02)에서 이것이 무료로 얻을 수 있는 가장 강한 신호였다:
 * 도매 "모벵스턴 스텐레스 수저통…" ↔ 시장 "모벵스턴 스텐 수저통…" 은 제목 유사도가
 * 0.63 밖에 안 나오는데(수식어가 서로 달라서) 브랜드가 같으면 사실상 같은 제품군이다.
 * 반대로 "스테인리스 칼블럭 칼꽂이"는 머리가 재질이라 브랜드 신호가 없고,
 * 실제로 시장 후보 3건이 0.67 로 동점이었다 — 제목만으로는 특정 불가능한 부류다.
 */
export function leadBrand(title: string, anchor?: string): string | null {
  const head = normalized(title).split(/\s+/)[0] ?? "";
  if (head.length < 2 || head.length > 12) return null;
  if (/^\d/.test(head)) return null;
  if (NOT_BRAND.test(head)) return null;
  // 머리 토큰이 찾고 있는 상품 이름을 품고 있으면 그건 브랜드가 아니라 상품 명사다.
  // 실측: "칼꽂이" 검색의 "싱크대칼블럭 …"·"칼블럭 스테인레스칼꽂이 …" 는 머리가 상품이다.
  const keep = anchor?.replace(/\s+/g, "");
  if (keep && keep.length >= 2 && head.includes(keep)) return null;
  return head;
}

/**
 * 머리 토큰이 **후보 대부분에 나오면 브랜드가 아니라 그 바닥의 상품 이름**이다.
 *
 * 목록으로 막는 데는 한계가 있다(실측: "칼블럭"은 재질도 형용사도 아니라 NOT_BRAND 에
 * 걸리지 않지만 브랜드도 아니다). 브랜드는 드물고 상품 명사는 흔하다는 성질을 쓴다.
 * 후보의 이 비율을 넘게 나오면 브랜드로 치지 않는다.
 */
export const GENERIC_HEAD_SHARE = 0.4;

/** 후보 제목들 중 이 토큰을 품은 비율 — 흔할수록 브랜드가 아니다. */
export function headIsGeneric(head: string, candidates: string[]): boolean {
  if (candidates.length < 4) return false;
  const hits = candidates.filter((c) => normalized(c).replace(/\s+/g, "").includes(head)).length;
  return hits / candidates.length > GENERIC_HEAD_SHARE;
}

export interface MatchSignal {
  similarity: number;
  /** 두 제목의 머리 브랜드가 같은가 */
  brandHit: boolean;
  /** same = 같은 상품으로 본다 · comparable = 같은 종류의 다른 상품 · null = 짝 아님 */
  confidence: "same" | "comparable" | null;
}

/** 짝으로 인정하는 최소 유사도. 이 아래는 짝이 아니다. */
export const SIMILARITY_FLOOR = 0.45;
/** 브랜드 신호 없이 같은 상품으로 보려면 필요한 유사도. */
export const SIMILARITY_SAME = 0.7;
/** 브랜드가 같으면 이 정도만 닮아도 같은 제품군으로 본다. */
export const SIMILARITY_SAME_WITH_BRAND = 0.5;

/**
 * "칼 5종 세트" 처럼 **알맹이가 함께 들어 있는 상품**인가.
 *
 * 🔴 왜 필요한가: 시세 밴드가 이것 때문에 통째로 부풀어 있었다(실측 2026-09-03).
 *    도매 11,600원짜리 **빈 칼꽂이**의 밴드에 "조셉조셉 듀오 칼블럭 나이프 5종 56,910원",
 *    "로얄티라인 스위스 8종 칼블럭 세트 93,900원"이 들어가 중앙값이 29,850원(2.6배)이 됐다.
 *    꽂이와 칼이 든 세트는 다른 물건이고, 그 값에 올리면 안 팔린다.
 *
 * 🔴 도매 상품 자체가 세트면 세트끼리 비교해야 하므로 이 함수로 거르지 않는다 —
 *    호출부가 양쪽을 비교해서 **다를 때만** 뺀다.
 */
const BUNDLE =
  /(\d+\s*(종|pcs?|p)\s*(세트|set)?|세트|셋트|SET|패키지|풀세트|기획전|\d+개\s*세트|\d+종)/i;
export function isBundle(title: string): boolean {
  // "2개입"·"3개 묶음" 은 같은 물건을 여러 개 파는 것이라 세트와 다르다 — 수량은 여기서 안 본다.
  return BUNDLE.test(title.replace(/\d+\s*(개입|개\s*묶음)/g, " "));
}

/**
 * 제목 유사도 하나로 판정하지 않는다 — 브랜드 일치를 별도 축으로 본다.
 * 확정(=이미지 대조)은 아직 없다: 다나와가 상품 이미지를 자리표시자(noImg)로 주고
 * market_item 은 image 컬럼조차 없다(실측 2026-09-02). 그래서 최고 등급이 "same"이지
 * "확정"이 아니다.
 */
export function matchSignal(
  source: string,
  candidate: string,
  anchor?: string,
  /** 같은 검색으로 나온 후보 전체 — 머리 토큰이 흔한 말인지 판정하는 데 쓴다. */
  corpus?: string[],
): MatchSignal {
  const similarity = productSimilarity(source, candidate);
  const a = leadBrand(source, anchor);
  const b = leadBrand(candidate, anchor);
  const generic = a != null && corpus != null && headIsGeneric(a, corpus);
  const brandHit = !generic && a != null && b != null && a === b;
  const confidence =
    similarity >= SIMILARITY_SAME || (brandHit && similarity >= SIMILARITY_SAME_WITH_BRAND)
      ? "same"
      : similarity >= SIMILARITY_FLOOR
        ? "comparable"
        : null;
  return { similarity, brandHit, confidence };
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
