import { calcMargin } from "./margin.ts";
import { marketLink } from "./marketLinks.ts";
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
  /**
   * 가장 닮은 후보(marketName 의 그 상품)의 링크(광고·중계 주소 아님 — lib/marketLinks.ts)·판매처·배송비(0 = 무료)·리뷰 수.
   * 후보가 없거나 공급자가 안 줬으면 null(모름). product_match 에 그대로 남는다 — 리뷰 수가 판매 흔적 판정의 근거다.
   */
  marketLink: string | null;
  marketMall: string | null;
  marketShippingFee: number | null;
  marketReviewCount: number | null;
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
  // 🔴 수량이 다르면 유사도가 아무리 높아도 짝이 아니다 — 30캔 값과 1캔 값을 비교하게 된다.
  //    아래 quantityVerdict 주석에 실측 2건이 있다.
  if (quantityVerdict(source, candidate) === "different") {
    return { similarity, brandHit, confidence: null };
  }
  // 🔴 제목이 거의 같아도 **크기·규격 수치가 다르면 다른 상품**이다 — 같은 종류(comparable)로만 쓴다.
  //    벤치(2026-09-27, 정답지 400쌍): "같다"로 틀린 62건 중 52건이 유사도 0.7 이상이었다
  //    (튀김망 13.5x11.5cm vs 45.5x25.5cm · 스팸 3호 vs 6호 · 포스용지 50롤 vs 24롤). 기준값을 올려도 거의 안 줄었다.
  //    검증 표본(설계에 안 쓴 200쌍)에서 정확 83→85% · 정밀 73→76% · 재현 94% 그대로(잘못 막은 쌍 0).
  //    모델 번호·"미니/플러스" 같은 변형어까지 보면 색상 코드·설명 수식어를 잘못 막아 재현이 떨어져 넣지 않았다.
  const specDiff = specConflict(source, candidate);
  const raw =
    similarity >= SIMILARITY_SAME || (brandHit && similarity >= SIMILARITY_SAME_WITH_BRAND)
      ? "same"
      : similarity >= SIMILARITY_FLOOR
        ? "comparable"
        : null;
  // 🔴 제목이 짧고 **브랜드도 안 맞으면** "같은 상품"까지는 못 간다 — 근처 시세로만 쓴다(band).
  //    브랜드가 맞으면 짧아도 근거가 있다("모벵스턴 스텐레스 수저통" ↔ "모벵스턴 스텐 수저통 홀더").
  const confidence =
    raw === "same" && ((!brandHit && tooGenericToConfirm(source)) || specDiff !== null) ? "comparable" : raw;
  return { similarity, brandHit, confidence };
}

/** "13.5x11.5cm"·"260×160" — 가로x세로(첫 두 수치) */
const DIMS_RE = /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/g;
/** 규격 수치 — 길이·호수·롤·단·구·전력·전압·배터리. 용량(g·ml)·개수는 quantityVerdict 가 본다 */
const SPEC_UNIT_RE = /(\d+(?:\.\d+)?)\s*(cm|mm|인치|inch|호|롤|단|구|w|v|mah|kw)(?![a-z가-힣])/g;

/**
 * 두 제목의 **크기·규격 수치가 서로 어긋나는가** — 양쪽에 같은 종류 수치가 있는데 겹치는 값이 하나도 없으면 그 차이를 돌려준다.
 * 한쪽에만 수치가 있으면 어긋남이 아니다(표기 생략일 수 있다). 어긋나지 않으면 null.
 */
export function specConflict(a: string, b: string): string | null {
  const A = a.toLowerCase();
  const B = b.toLowerCase();
  const dims = (s: string) => new Set([...s.matchAll(DIMS_RE)].map((m) => `${Number(m[1])}x${Number(m[2])}`));
  const da = dims(A);
  const db = dims(B);
  if (da.size > 0 && db.size > 0 && ![...da].some((d) => db.has(d))) return `크기 ${[...da][0]} vs ${[...db][0]}`;
  const units = (s: string) => {
    const byUnit = new Map<string, Set<number>>();
    for (const m of s.matchAll(SPEC_UNIT_RE)) {
      const unit = m[2] === "inch" ? "인치" : m[2];
      const set = byUnit.get(unit) ?? new Set<number>();
      set.add(Number(m[1]));
      byUnit.set(unit, set);
    }
    return byUnit;
  };
  const ua = units(A);
  const ub = units(B);
  for (const [unit, va] of ua) {
    const vb = ub.get(unit);
    if (vb && ![...va].some((v) => vb.has(v))) return `${unit} ${[...va][0]} vs ${[...vb][0]}`;
  }
  return null;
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
      marketLink: null,
      marketMall: null,
      marketShippingFee: null,
      marketReviewCount: null,
    };
  }

  const similarity = Math.round(best.similarity * 1000) / 1000;
  // 🔴 matched 문턱 0.58→0.75 상향(대표님 2026-08-26): 67% 유사도가 "같은 상품"으로
  //    통과해 아반떼 키워드에 쏘나타 쿠션 마진이 붙었다. 같은 상품 주장은 강한 근거에서만.
  //
  // 🔴 유사도보다 먼저 보는 것이 두 가지 있다 — 수량과 제목 길이. 유사도는 이 둘을 못 본다.
  //    "175ml x 30캔" 이 "175ml" 와 0.95 로 붙고, "남자 헬스장 신발" 이 브랜드 운동화와
  //    1.0 으로 붙었다(실측, product_match). 둘 다 marketPrice 를 그대로 마진에 넣었다.
  const quantityOff = quantityVerdict(sourceName, best.item.title) === "different";
  // 머리 브랜드가 서로 같으면 짧은 제목도 근거가 된다 — 다르면 유사도만 남는데 그걸론 부족하다.
  const lead = leadBrand(sourceName);
  const brandHit = lead != null && lead === leadBrand(best.item.title);
  const tooShort = !brandHit && tooGenericToConfirm(sourceName);
  const verdict: MatchVerdict = quantityOff
    ? "no_match"
    : similarity >= 0.75 && !tooShort
      ? "matched"
      : similarity >= 0.5
        ? "ambiguous"
        : "no_match";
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
    marketLink: marketLink(best.item.link, best.item.title)?.url ?? null,
    marketMall: best.item.mallName || null,
    marketShippingFee: best.item.shippingFee ?? null,
    marketReviewCount: best.item.reviewCount ?? null,
    similarity,
    margin: margin?.margin ?? null,
    marginRate: margin?.marginRate ?? null,
    breakeven: margin?.breakEvenPrice ?? null,
    note: quantityOff
      ? `수량·용량이 다릅니다 — 내 상품 ${packSpec(sourceName).count}개, 후보 ${packSpec(best.item.title).count}개. 같은 값으로 비교할 수 없습니다`
      : verdict === "matched"
        ? "상품명 유사도가 기준을 통과했습니다 — 최종 동일 상품 여부는 링크·규격을 확인하십시오"
        : verdict === "ambiguous"
          ? tooShort
            ? "상품명이 일반명사뿐이라 유사도만으로는 같은 상품이라 할 수 없습니다 — 규격 확인이 필요합니다"
            : "유사 후보는 있으나 동일 상품 확정 전 규격 확인이 필요합니다"
          : "검색 결과 중 동일 상품으로 볼 만한 후보가 없습니다",
  };
}

/**
 * **수량·용량이 같은 것끼리만 값을 비교한다.**
 *
 * 🔴 이것이 없어서 가짜 흑자가 나왔다. 실측(product_match, 2026-09-03):
 *    도매 "일화 프레주 스위트 복숭아 175ml **x 30캔**" 8,100원을
 *    시장 "일화 프레주 스위트 복숭아 175ml"(수량 표기 없음) 26,750원에 짝지어
 *    유사도 0.95·verdict=matched·마진율 **43.3%** 로 기록했다. 30캔 값과 1캔 값을 비교한 것이다.
 *    "이레 복숭아 아이스티 100입" ↔ "이레 복숭아 아이스 티 **100T x8봉**" 도 같은 병이다(마진율 66.5%).
 *
 * 🔴 **수량 표기가 없으면 1개로 본다.** "말 안 했으니 모른다"로 두면 위 두 건이 그대로 통과한다.
 *    반대 방향의 손해(진짜 같은 상품인데 짝이 아니게 되는 것)는 밴드로 떨어질 뿐이라 값이 죽지 않는다.
 *    가짜 흑자를 사람 앞에 올리는 비용이 훨씬 크다.
 */
export interface PackSpec {
  /** 몇 개 묶음인가. 표기가 없으면 1. */
  count: number;
  /** 용량 — 단위를 g·ml 로 통일한 값. 표기가 없으면 null. */
  amount: { value: number; unit: "g" | "ml" } | null;
}

/** "x 30캔"·"100입"·"8봉"·"24개입" 처럼 **묶음 개수**로 읽히는 표기. */
const COUNT_RE = /(\d{1,4})\s*(?:개입|개|입|캔|봉|팩|매|장|병|포|정|pcs|t|p)(?![a-z가-힣])/gi;
/** "900g"·"2500ml"·"1.5l"·"2kg" */
const AMOUNT_RE = /(\d+(?:\.\d+)?)\s*(kg|g|ml|l|리터)(?![a-z가-힣])/gi;

export function packSpec(title: string): PackSpec {
  const text = title.toLowerCase();
  let count = 1;
  for (const m of text.matchAll(COUNT_RE)) {
    const n = Number(m[1]);
    // 🔴 "100T x8봉" 은 100 과 8 을 **곱해야** 실제 개수가 된다. 큰 쪽만 보면 8봉을 놓친다.
    if (Number.isFinite(n) && n > 0 && n <= 5000) count *= n;
  }
  let amount: PackSpec["amount"] = null;
  for (const m of text.matchAll(AMOUNT_RE)) {
    const raw = Number(m[1]);
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const unit = m[2].toLowerCase();
    const value = unit === "kg" ? raw * 1000 : unit === "l" || unit === "리터" ? raw * 1000 : raw;
    const kind: "g" | "ml" = unit === "kg" || unit === "g" ? "g" : "ml";
    // 첫 표기만 쓴다 — 뒤따르는 숫자는 대개 부속·옵션이다.
    if (!amount) amount = { value, unit: kind };
  }
  return { count, amount };
}

/**
 * 두 제목이 **같은 양을 파는가**. different 면 같은 값으로 비교하면 안 된다.
 *
 * 용량은 5% 오차까지 같다고 본다(반올림·표기 차이). 한쪽만 용량을 말하면 용량은 안 따진다 —
 * 개수는 위 규칙대로 표기 없음을 1로 보므로 항상 비교된다.
 */
export function quantityVerdict(a: string, b: string): "same" | "different" {
  const x = packSpec(a);
  const y = packSpec(b);
  if (x.count !== y.count) return "different";
  if (x.amount && y.amount) {
    if (x.amount.unit !== y.amount.unit) return "different";
    const ratio = x.amount.value / y.amount.value;
    if (ratio < 0.95 || ratio > 1.05) return "different";
  }
  return "same";
}

/**
 * 제목이 **일반명사 몇 개뿐**이면 "같은 상품"의 근거로 쓰지 않는다.
 *
 * 🔴 실측(product_match): 도매 "남자 헬스장 신발"(9,000원)이 시장
 *    "라일리 Rly 남자 운동화 헬스장 신발 조깅화 가벼운 트레이닝화 S9662143"(25,760원)과
 *    **유사도 1.0** 으로 붙어 마진율 38.2% 가 나왔다. 토큰 3개가 전부 상대 제목에 들어 있어
 *    포함률이 1.0 이 된 것이지, 같은 신발이라는 근거는 어디에도 없었다.
 *    제목이 짧을수록 포함률은 쉽게 1.0 이 된다 — 그래서 개수를 하한으로 건다.
 */
export const MIN_TOKENS_TO_CONFIRM = 4;
export function tooGenericToConfirm(title: string): boolean {
  const tokens = normalized(title)
    .split(/\s+/)
    .filter((token) => token.length >= 2);
  return new Set(tokens).size < MIN_TOKENS_TO_CONFIRM;
}
