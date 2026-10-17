import { shippingCostForSale, type ShippingRule } from "./supplyCompare.ts";
import type { DatabaseSync } from "node:sqlite";
import {
  calcMargin,
  DEFAULT_CATEGORY_FEE,
  judgeSale,
  lowestSame,
  minMarginPrice,
  priceEvidenceOf,
  purchaseCost,
  shippedTotalMedian,
  type FeeChoice,
  type PriceEvidence,
  type SaleDecision,
} from "./margin.ts";
import { keywordCategoryFee } from "./fees.ts";
import { readKeywordAdBid, recommendPrice, type PriceRecommendation } from "./pricing.ts";
import { marketLink, type MarketLinkKind } from "./marketLinks.ts";
import { offerComparisonIssue } from "./marketOffer.ts";
import { NEW_LISTING_POLICY, PRODUCT_MARGIN_POLICY, newListingViability } from "./sourcingPolicy.ts";
import { isBundle, matchSignal, quantityVerdict, specConflict } from "./productMatch.ts";
import {
  compareSupply,
  domesticOption,
  overseasOption,
  type SupplyComparison,
} from "./supplyOptions.ts";
import { supplyPageUrl } from "./sourcingLinks.ts";
import {
  DEFAULT_CUTOFFS,
  GRADE_ACTION,
  gradeByPercentile,
  gradeByReference,
  gradeProduct,
  OUT_OF_STOCK_BLOCKER,
  STOCK_AMPLE_UNITS,
  type Grade,
  type Scored,
} from "./grade.ts";

/**
 * 상품 공급 함수 — 키워드 하나를 받아 **등록 후보 상품**을 낸다.
 *
 * lib/keywordResolve.ts 와 같은 자리다: 화면이 여럿이어도 계약은 하나다.
 * 상품 화면 6개(MultiSourceSourcing 435줄 · ProductAnalysisWorkspace 551줄 ·
 * ItemPanel 599줄 · SupplyPanel 424줄 · GlobalSourcing 248줄 · SourcingRow 107줄)가
 * 각자 /api/supply·/api/item·/api/global-sourcing·/api/multi-source 를 따로 부르며
 * 서로 다른 어휘(exact|similar|different vs matched|ambiguous|no_match)를 쓰던 것을
 * 여기로 모은다.
 *
 * 🔴 판매가는 **짝지어진 실제 시장 상품의 가격**이다. 두 가지를 명시적으로 거부한다:
 *   1) 카테고리 평균·중앙값 — 대표님 지침: "그 상품 위의 쇼파 카테고리 전체 가격 평균은
 *      중요하지가 않아... 어림짐작으로는 마진계산이 전혀 메리트가 없다"
 *   2) 도매꾹 최소재판매가 — 공급사가 정한 하한이지 시장가가 아니다. 실측(2026-09-02)에서
 *      supply_daily 의 resale_min 은 6,084행 전부 NULL 이었고(결측률 100%), 값이 있던
 *      product_match 29건은 matched 인데도 평균 마진율 -43.5% 였다. 하한을 판매가로
 *      쓰면 마진이 구조적으로 음수가 된다.
 * 짝을 못 찾으면 마진은 null 이다. 추정하지 않는다.
 */

export type ProductOrigin = "supply" | "dome" | "overseas";

/** 도매·시장 어디에 있는가 — 대표님이 말한 네 갈래를 그대로 판정한다. */
/**
 * 상품이 놓인 네 자리. 화면은 이 값에 따라 **다른 것을 보여준다**.
 *
 * 대표님 지시: "도매매에 있고 네이버/쿠팡에도 있는거, 네이버/쿠팡에 있고 도매매 없고,
 * 해외에 있는거, 해외에 있는데 좋은 상품들" — 그 네 갈래를 그대로 판정한다.
 */
export type Quadrant =
  /** ① 도매에 있고 **같은 상품이 시장에서 확인됨** → 마진이 확정된다. 유일하게 숫자를 믿을 수 있는 자리. */
  | "confirmed"
  /** ② 도매에 있고 같은 상품은 없지만 **비슷한 상품들이 팔린다** → 시세 밴드로 판매가를 정한다. */
  | "band"
  /** ③ 도매에 있는데 시장에서 비슷한 것조차 못 찾음 → 아무도 안 파는 물건. 선점이거나 수요가 없거나. */
  | "unknown"
  /** ④ 해외에 싸게 있음 → 국내에서 얼마에 팔리는지 역으로 확인해야 기회인지 안다. */
  | "overseas";

export interface ProductCandidate {
  /** {origin}:{no} — 화면 라우팅 키 */
  id: string;
  title: string;
  origin: ProductOrigin;
  quadrant: Quadrant;
  /** 매입 — 어디서 얼마에 */
  supply: {
    no: string;
    price: number;
    moq: number | null;
    shipFee: number | null;
    shipBearer: string | null;
    url: string;
  } | null;
  /**
   * 판매 — **같은 상품이라고 판정된** 시장 상품. 확정 짝만 여기 들어온다.
   *
   * 🔴 유사도가 어중간한(0.45~0.7) 후보는 여기 넣지 않는다. 실사고(2026-09-02):
   *    매입 3,500원짜리 도매 상품에 16,700원짜리 시장 상품(유사도 0.46)이 붙어
   *    "마진 48.9%"로 표시됐다. 4.8배 차이는 같은 상품일 수 없다 —
   *    그건 짝이 아니라 **그 근처에서 팔리는 다른 물건**이고, band 로 간다.
   */
  sale: {
    source: string;
    title: string;
    price: number;
    url: string | null;
    similarity: number;
    /** image = 대표이미지 대조로 확인(1급) · title = 제목 유사도(보조) */
    basis: "image" | "title";
    /**
     * 대표이미지 대조 결과. 못 비교했으면 reason 이 채워진다.
     * 🔴 실측(2026-09-02)에서 이것만이 **같은 브랜드의 다른 제품**을 갈랐다:
     *    로에드 스테인레스 ↔ 로에드 스테인레스 거리 1(same) ·
     *    로에드 스테인레스 ↔ 로에드 원목 거리 25 · ↔ 로에드 서랍형 거리 27(different).
     *    제목으로는 셋 다 "로에드 칼블럭"이라 구별이 불가능하다.
     */
    imageMatch: { distance: number; verdict: "same" | "unclear" | "different"; reason: string | null } | null;
    /**
     * 이 짝이 얼마나 믿을 만한가. 화면은 이 값에 따라 마진의 **이름을 바꿔야 한다**.
     * - same       : 같은 상품으로 본다 → "예상 마진"
     * - comparable : 같은 종류의 다른 상품이다 → "동종 시세 기준 참고 마진"
     * 실측(2026-09-02): 유사도 0.50 짝은 "로에드 원목 칼블럭" ↔ "제우스원목 칼 블럭"처럼
     * 같은 카테고리의 다른 제품이었다. 이걸 확정 마진으로 내면 어림짐작이 된다.
     * 확정은 대표이미지 해시 대조 몫이고, 그건 아직 없다(basis 가 항상 "title").
     */
    confidence: "same" | "comparable";
    /** 이 짝을 어디서 찾았나 — live = 이 상품 제목으로 직접 검색 · pool = 키워드 표본 안 */
    via: "live" | "pool";
    /** 시장가 ÷ 매입가. 같은 상품이면 유통 구조 안에 있어야 한다 — 밖이면 화면이 경고한다. */
    ratio: number;
    /**
     * 이 시장 상품의 별점·리뷰 수. **null 은 나쁨이 아니라 모름**이다.
     *
     * 🔴 이게 있으면 "이 값에 실제로 팔리고 있다"는 증거가 된다 — 리뷰 9,112건짜리 가격은
     *    실측된 시장가이고, 리뷰 0건짜리는 아직 아무도 안 산 희망가다.
     *    다나와는 안 주고 네이버 공급자(SerpApi·Bright Data)만 준다(실측 2026-09-03).
     */
    rating: number | null;
    reviewCount: number | null;
    /** 판매처(몰) 이름. 모르면 null */
    mall: string | null;
    /** 그 시장 상품의 배송비. 0 = 무료 · null = 모름 */
    shippingFee: number | null;
    /** url 의 종류 — product = 판매몰 상품 페이지 · search = 네이버에서 상품명으로 찾기(lib/marketLinks.ts). url 이 없으면 null */
    linkKind: MarketLinkKind | null;
    /**
     * 이 가격이 **실제로 팔린 값인가**.
     *   sold   = 리뷰가 있다 → 누군가 그 값에 샀다. 진짜 시장가다.
     *   listed = 리뷰가 0이다 → **올라와 있을 뿐 아무도 안 샀다.** 그 셀러도 추측한 값이다.
     *   unknown = 리뷰 수를 못 받았다(다나와 등).
     *
     * 🔴 실측(2026-09-03, 3키워드 18건): 네이버로 확정 짝이 2/18 → **18/18** 로 뛰었는데
     *    그중 **리뷰가 붙은 것은 1건뿐**이었다. 도매 상품 제목 그대로 검색하면
     *    **같은 도매 상품을 올린 다른 위탁셀러**가 잡히고, 그들도 안 팔린다.
     *    배수도 0.4배(역마진)부터 7.8배(아무도 안 사는 값)까지 흩어졌다.
     *    "짝을 찾았다"와 "그 값에 팔린다"는 다른 말이다 — 섞으면 없는 이익이 만들어진다.
     */
    priceEvidence: PriceEvidence;
  } | null;

  /**
   * 같은 상품은 못 찾았지만 **비슷한 상품들이 이 값에 팔리고 있다**는 실측 밴드.
   *
   * 하나를 골라 "이게 그 상품이다"라고 하지 않는다 — 여러 건을 그대로 보여주고
   * 그 분포에서 판매가를 정한다. 대표님 지시: "비슷한 상품중에서 골라서 확실한거",
   * "정확한 매칭이 없으면 없는대로 최적의 가격을 세팅".
   */
  band: {
    samples: {
      title: string;
      price: number;
      similarity: number;
      link: string | null;
      /** 별점·리뷰. null 은 모름 — 네이버 공급자만 준다. */
      rating?: number | null;
      reviewCount?: number | null;
      /** 판매처·배송비(0 = 무료, null = 모름)·링크 종류(lib/marketLinks.ts). 2026-09-26 이전에 만든 밴드에는 없다 */
      mall?: string | null;
      shippingFee?: number | null;
      linkKind?: MarketLinkKind | null;
    }[];
    /** 계산 재현/저장용 전체 오퍼. 화면 samples는 최대 8건으로만 제한한다. */
    allSamples?: NonNullable<ProductCandidate["band"]>["samples"];
    /** 통계 계산에 실제 사용한 전체 표본 수. samples 는 화면용 상위 8건이라 더 작을 수 있다. */
    sampleN?: number;
    /** 통계에 쓴 전 표본 가격(오름차순) — 추천가도 이것으로 낸다(화면 8건과 숫자가 어긋나지 않게). */
    prices?: number[];
    low: number;
    p25?: number;
    median: number;
    p75?: number;
    high: number;
    /** 매입가 대비 배수의 중앙값 — 이 상품군의 통상 유통 배수 */
    ratioMedian: number;
    /**
     * 표본 중 **실제로 팔린 흔적(리뷰>0)이 있는 것**의 수.
     * 🔴 0 이면 이 밴드는 "아무도 안 산 값들의 평균"이다 — 시세라고 부르면 안 된다.
     */
    soldSamples: number;
    /** 화면 8건 제한 전, 가격·배송비를 함께 확인한 모든 비교 표본의 통계. */
    shipped?: { n: number; median: number } | null;
    /** 제외 이유별 건수. 중복/수량·규격 불일치가 표본 부족으로 되살아나지 않는다. */
    excluded?: { invalid: number; duplicate: number; unrelated: number; quantity: number; specification: number; bundle: number; terms: number; outlier: number; noReview: number };
  } | null;
  /**
   * 짝지은 상품을 **누가 얼마에 파는지**. 경쟁 상황이자 마진의 판매가 근거다.
   * 🔴 마진의 판매가는 여기 쿠팡 실판매가를 1순위로 쓴다 — 우리가 파는 곳이기 때문이다.
   */
  competition: {
    sellerCount: number;
    lowestTotal: number | null;
    coupangLowest: number | null;
    coupangListings: number;
    offers: { mall: string; price: number; shippingFee: number | null; title: string | null }[];
    /**
     * 짝지은 시장 상품의 대표 사진.
     * 🔴 이게 화면의 최종 판별 장치다 — 제목 유사도 0.46 이 같은 물건인지 숫자로는 못 가르지만
     *    도매 사진과 나란히 놓으면 사람이 1초에 안다. 자동 이미지 대조는 아직 없다.
     */
    image: string | null;
    /** 마진의 판매가로 실제 쓴 값과 그 출처 */
    priceUsed: number;
    /** 선택한 바로 그 판매처의 배송비. priceUsed는 상품가, 합계는 판정에서 한 번만 더한다. */
    priceShippingFee?: number | null;
    priceSource: "쿠팡 게시가" | "전 판매처 최저가" | "검색 대표가";
  } | null;
  /**
   * 짝을 못 찾았을 때 대신 내는 **추천 판매가**. 판매 흔적 있는 짝(sale.priceEvidence sold)이 있으면 null.
   * 판매 흔적 없는(미확인) 짝이 있으면 판정(saleDecision)을 따른다 — 같은 종류 예측이면 그 예측가, 판매가 미상이면
   * 짝 없는 행과 같이 최소마진가 임시 기입(saleBasis unknown · viability floor_only).
   * 마진 확정값이 아니라 제안이다 — 같은 상품이 시장에 없기 때문이다.
   */
  suggested: {
    /** 권장 진입가 — 이 값 하나로 걸어도 된다. 밴드 중앙값에 맞춘다. */
    price: number;
    /** 걸 수 있는 폭. 대표님 지침: "비슷한 상품군이 2000원이면 1900~2100원 사이로 잡고 판다" */
    low: number;
    high: number;
    /** 이 아래로는 최소 마진이 안 나온다. low 가 이보다 낮으면 low 를 여기로 올린다. */
    floor: number;
    basis: string;
    withinMarket: boolean;
    /** 동일상품이 없을 때 가격을 만든 시장 근거. */
    marketEvidence?: {
      source: "band" | "keyword" | "none";
      sampleN: number;
      soldSamples: number;
      low: number | null;
      p25: number | null;
      median: number | null;
      p75: number | null;
      high: number | null;
    };
    /** 신규등록 가격의 사업성. 확정마진이 아니라 유사시장 기준 예상이다. */
    viability?: "strong" | "viable" | "watch" | "uncompetitive" | "floor_only";
    /**
     * predicted = 같은 종류·용도 상품군(시세 밴드) 중앙값이 price 다.
     * unknown   = 판매가 미상 — price 는 최소마진가를 **임시로 적은 값**이지 판매가 근거가 아니다(판정 = 판단 보류).
     */
    saleBasis: "predicted" | "unknown";
    margin: number;
    marginRate: number;
  } | null;
  /**
   * 해외 매입 대안 — 국내 도매에 없거나 더 싸게 살 수 있는 경우.
   * 관세·부가세를 얹은 원가(landed)까지 계산해 둔다.
   */
  overseas: {
    title: string;
    site: string;
    url: string;
    priceKrw: number | null;
    landedKrw: number | null;
    shippingMissing: boolean;
    note: string;
    /**
     * 이 물건이 **국내에서 얼마에 팔리는지**. 해외 원가만 보면 싸다는 것밖에 모른다 —
     * 국내 시세를 붙여야 기회인지가 나온다(대표님 지시).
     * 🔴 상품명이 아니라 키워드로 잡은 값이라 "이 상품군의 국내 시세"이지 동일 상품가가 아니다.
     */
    domestic: {
      entryPrice: number;
      sampleN: number;
      low: number;
      high: number;
      marginRate: number;
      margin: number;
      /** 국내 시세 ÷ 해외 원가 */
      ratio: number;
      /** 배수가 비현실적이라 같은 물건인지 의심스러운가 */
      implausible: boolean;
      /** 최소 마진을 넘기고 배수도 현실적인가 — 둘 다여야 해외 매입이 답이다. */
      worth: boolean;
    } | null;
  }[];
  /**
   * sale 이 있을 때만 계산한다. 없으면 null — 짐작으로 채우지 않는다.
   * sale.confidence 가 comparable 이면 이 숫자도 참고값이다(화면이 그렇게 불러야 한다).
   */
  margin: {
    rate: number;
    amount: number;
    breakEven: number;
    effectiveFeeRate: number;
  } | null;
  /**
   * 판매가 근거와 판정 — lib/margin.ts judgeSale(국내·해외 공통 단일 규칙).
   * 🔴 원가가 상세로 확인되지 않은 목록 단계는 판단 보류다(목록가는 원가가 아니다).
   */
  saleDecision: SaleDecision;
  /**
   * 추천 판매가·정가·기대 이익·최소 수익가·시장 위치·광고 시나리오(lib/pricing.ts recommendPrice — CP-35).
   * 원가가 상세로 확인된 경우에만 만든다(목록 단계는 null). 판매가 근거가 없으면 salePrice 가 null 이다.
   */
  pricing?: PriceRecommendation | null;
  score: number;
  /** 마진을 모르면 등급도 없다 — null 은 "나쁨"이 아니라 "모름"이다. */
  grade: Grade | null;
  action: string | null;
  scored: Scored;
  /** 못 채운 항목과 이유. 조용히 비우지 않는다. */
  missing: { field: string; reason: string }[];
}

type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

export interface ResolveProductsInput {
  keyword: string;
  /** 위탁(도매매) — 이 아래로는 팔지 않는다는 사업 조건. 등급의 0점 기준이 된다. */
  minMarginRate?: number;
  /**
   * 사입(도매꾹) 최소마진. 생략하면 minMarginRate 와 같다(기존 호출 호환 — 예: 0 으로 전부 보기).
   * 둘 다 생략하면 정책 기본값(위탁 10% · 사입 15%)이다.
   */
  minMarginRateDome?: number;
  /** 추천 판매가를 시장 분포 어디에 둘 것인가. 조건이 정한다(기본 하위 25%). */
  sellPricePercentile?: number;
  limit?: number;
}

export interface ResolveProductsDeps {
  /** 도매매(위탁)·도매꾹(사입) 매물 */
  searchSupply: (
    keyword: string,
    market: "supply" | "dome",
    size: number,
  ) => Promise<Result<{ totalCount: number; items: SupplyRaw[] }>>;
  /**
   * **이 상품 제목으로** 시장을 직접 검색한다. 키워드 단위 표본에서 고르는 것과 다르다.
   *
   * 실측(2026-09-02, 칼꽂이 6건): 키워드 표본 40건에서는 2건만 짝이 잡혔고 그중 하나는
   * 오답이었다("로에드 스테인레스 칼블럭" ↔ "제우스원목 칼 블럭" 22,410원 → 마진 58.5%
   * 라는 없는 이익). 제목으로 직접 검색하니 "로에드 스테인레스 칼 블럭"(7,760원)이 잡혔다.
   * 표본이 병목이지 알고리즘이 아니었다.
   */
  /**
   * **키워드로** 시장을 검색한다 — "이 상품군이 얼마에 팔리나"를 보는 자리다.
   *
   * 🔴 searchMarket(제목 검색)과 **다른 질문**이라 따로 둔다. 제목으로 검색하면 같은 도매
   *    상품을 올린 다른 위탁셀러가 잡히고 그들은 안 팔린다(실측 2026-09-03: 확정 짝 18건 중
   *    리뷰가 붙은 것 1건). 키워드로 검색해야 리뷰 수천 건짜리 **실제로 팔리는 상품**이 나온다.
   *    결과는 키워드 단위라 상품마다 다시 부를 필요가 없다 — 호출부가 캐시한다.
   *    없으면(undefined) 제목 검색 결과로 밴드를 만든다(이전 동작).
   */
  searchMarketByKeyword?: (
    keyword: string,
  ) => Promise<
    Result<{
      source: string;
      items: {
        title: string;
        price: number;
        link: string | null;
        productId?: string | null;
        rating?: number | null;
        reviewCount?: number | null;
        /** 판매처·배송비(0 = 무료 · null = 모름) */
        mallName?: string | null;
        shippingFee?: number | null;
      }[];
    }>
  >;
  searchMarket: (
    title: string,
    anchor: string,
  ) => Promise<
    Result<{
      source: string;
      items: {
        title: string;
        price: number;
        link: string | null;
        productId?: string | null;
        /** 공급자가 줄 때만. null 은 모름이다 — 별점 0점·리뷰 0건과 구별한다. */
        rating?: number | null;
        reviewCount?: number | null;
        /** 판매처·배송비(0 = 무료 · null = 모름) */
        mallName?: string | null;
        shippingFee?: number | null;
      }[];
    }>
  >;
  /**
   * 짝지은 시장 상품의 **판매처 목록**. 대표님 표현으로 "구글 쇼핑탭에 판매하는 사이트랑
   * 가격이 다 나오는" 그 자리다. 검색은 상품당 대표가 하나뿐이라 누가 얼마에 파는지 모른다.
   * 여기서 쿠팡 실판매가(= 우리가 파는 곳의 기준가)와 경쟁 판매처 수가 나온다.
   */
  fetchOffers: (
    productId: string,
  ) => Promise<
    Result<{
      offers: { mall: string; price: number; shippingFee: number | null; title: string | null }[];
      lowestTotal: number | null;
      sellerCount: number;
      coupang: { lowest: number; listings: number } | null;
      image: string | null;
    }>
  >;
  /**
   * 해외 매입 후보 — 국내에 없거나 더 싼 길이 있는지.
   *
   * 🔴 반드시 **실제로 쓴 검색어**를 함께 돌려준다. 해외 검색은 한국어를 영어로 번역해
   *    질의하는데 그 번역이 틀리면 아래 전부가 다른 상품이 된다.
   *    실측(2026-09-02): "칼꽂이" → "knife sharpener"(칼갈이) 로 오역돼 칼갈이 목록이
   *    칼꽂이 시세와 비교되며 "마진 76.7% 해볼 만함"으로 표시됐다.
   *    검색어를 화면에 내면 사람이 그 자리에서 알아본다.
   */
  searchOverseas: (
    keyword: string,
  ) => Promise<
    Result<{
      query: string;
      translated: boolean;
      translateNote: string | null;
      items: {
        title: string;
        site: string;
        url: string;
        priceKrw: number | null;
        landedKrw: number | null;
        shippingMissing: boolean;
        /** 별점·리뷰. 없으면 null — 0 으로 두면 "나쁨"과 "모름"이 구별되지 않는다. */
        rating?: number | null;
        reviewCount?: number | null;
        /** 최소 주문 수량(페이지 표기에서 읽은 수). 없으면 null */
        moq?: number | null;
      }[];
    }>
  >;
  now: () => Date;
}

export interface SupplyRaw {
  no: string;
  title: string;
  price: number | null;
  moq?: number | null;
  shipFee?: number | null;
  shipBearer?: string | null;
  url?: string | null;
}

/** 기본 최소 마진율 — 이 아래로는 팔지 않는다. */
export const DEFAULT_MIN_MARGIN = PRODUCT_MARGIN_POLICY.minimum;

/**
 * 입력의 판매 방식별 최소마진을 확정한다 — 목록·상세가 같은 규칙을 쓰게 한 곳에 둔다.
 * 사입을 생략하면 위탁 값을 따르고(minMarginRate=0 으로 전부 보기 호환), 둘 다 생략하면 정책 기본값이다.
 */
function marginFloors(input: { minMarginRate?: number; minMarginRateDome?: number }): Record<"supply" | "dome", number> {
  return {
    supply: input.minMarginRate ?? DEFAULT_MIN_MARGIN,
    // 🔴 위탁 값으로 사입을 판정하지 않는다. minMarginRate=0(전부 보기)일 때만 사입도 0 이다.
    dome: input.minMarginRateDome ?? (input.minMarginRate === 0 ? 0 : PRODUCT_MARGIN_POLICY.minimumDome),
  };
}
/** 추천 판매가를 시장 분포의 어디에 둘 것인가 — 하위 25%면 진입은 되되 최저가 싸움은 피한다. */
export const SUGGESTED_PRICE_PERCENTILE = 0.25;

export interface MarketRow {
  name: string;
  price: number;
  source: string;
  link: string | null;
  /** 다나와 pcode — 이게 있어야 판매처 목록을 부를 수 있다. */
  productId?: string | null;
  /**
   * 별점·리뷰 수. 공급자가 줄 때만 채운다 — **null 은 "나쁨"이 아니라 "모름"**이다.
   *
   * 🔴 대표님 지시(2026-09-03): "무조건 싸다고 좋은게 아니라 후기나 품질도 봐야해.
   *    싸다고 샀다가 상품이 개판이면 걍 무조건 반품이잖아."
   *    다나와·Exa 는 이 값을 안 준다(실측 2026-09-03: 다나와 상품페이지에 별점 마크업 없음 ·
   *    Exa 칼꽂이 11건 중 0건). 네이버 공급자(SerpApi·Bright Data)만 준다.
   */
  rating?: number | null;
  reviewCount?: number | null;
  /** 판매처(몰) 이름. 모르면 null */
  mallName?: string | null;
  /** 배송비. 0 = 무료 · null = 모름(0 과 구별) */
  shippingFee?: number | null;
  /** 대표이미지 주소(쿠팡 실시간 검색만 준다 — 사진 대조용) */
  image?: string | null;
}

/** 이 키워드로 수집해 둔 **실제 시장 상품**들. 마진의 판매가는 여기서만 나온다. */
export function readMarketItems(db: DatabaseSync, keyword: string): MarketRow[] {
  // 배송비 열은 2026-09-26 가산 — 아직 없는 DB 는 NULL(모름)로 읽는다
  const hasShipping = (db.prepare("PRAGMA table_info(market_item)").all() as { name: string }[]).some((c) => c.name === "shipping_fee");
  const rows = db
    .prepare(
      `SELECT name, price, source, link,
              product_id AS productId,
              rating,
              review_count AS reviewCount,
              mall_name AS mallName,
              ${hasShipping ? "shipping_fee" : "NULL"} AS shippingFee
       FROM market_item
       WHERE keyword = ? AND snapshot_date = (
         SELECT MAX(snapshot_date) FROM market_item WHERE keyword = ?
       ) AND price > 0
       ORDER BY price ASC`,
    )
    .all(keyword, keyword) as unknown as MarketRow[];
  // 🔴 옛 행의 광고·중계 링크(ader·cr3)는 읽을 때 같은 규칙으로 바꾼다(lib/marketLinks.ts) — 열리지 않는 링크를 내보내지 않는다
  return rows.map((row) => ({ ...row, mallName: row.mallName || null, link: marketLink(row.link, row.name)?.url ?? null }));
}

/**
 * 도매 상품 하나를 시장 상품들과 대조해 **가장 닮은 하나**를 고른다.
 *
 * 최고 유사도 하나만 보지 않고 2등과의 격차도 본다 — 40건 중 여럿이 고만고만하게
 * 닮았으면 그건 "이 상품"을 찾은 게 아니라 카테고리를 찾은 것이다.
 */
/**
 * 후보 목록에서 이 상품의 짝을 고른다.
 *
 * 🔴 후보 목록이 **그 상품을 검색해서 얻은 것**일 때만 신뢰할 수 있다.
 *    키워드 단위로 미리 모아 둔 표본에 이걸 쓰면 "가장 닮은 남"이 1등으로 올라온다
 *    (실측 2026-09-02: 로에드 스테인레스 ↔ 제우스원목, 유사도 0.50, 가격 3.8배).
 *    그래서 resolveProducts 는 직접검색 결과에만 이 함수를 쓴다.
 */
export function pairWithMarket(
  supplyTitle: string,
  market: MarketRow[],
  anchor?: string,
): { row: MarketRow; similarity: number; confidence: "same" | "comparable" } | null {
  const { confirmed } = classifyMarket(supplyTitle, market, 0, anchor);
  return confirmed ? { row: confirmed.row, similarity: confirmed.similarity, confidence: "same" } : null;
}

/**
 * 검색 결과를 **확정 짝 하나**와 **시세 밴드**로 가른다.
 *
 * 🔴 어중간하게 닮은 것을 "그 상품"이라고 부르지 않는다. 실사고(2026-09-02):
 *    매입 3,500원 상품에 16,700원(유사도 0.46)이 붙어 마진 48.9% 로 표시됐다.
 *    4.8배는 같은 물건의 유통 배수가 아니다 — 그건 근처에서 팔리는 다른 물건이다.
 *    그런 후보는 하나만 골라 정답인 척하지 말고 **전부 모아 시세 밴드**로 쓴다.
 *
 * 확정(confirmed)의 조건은 두 가지 중 하나다:
 *   ① 브랜드가 같고 유사도 0.5 이상  ② 유사도 0.7 이상
 * 둘 다 matchSignal 이 판정하며, 여기서는 그 결과를 자리에 나눠 담기만 한다.
 */
export function classifyMarket(
  supplyTitle: string,
  market: MarketRow[],
  cost: number,
  anchor?: string,
): {
  confirmed: { row: MarketRow; similarity: number } | null;
  band: NonNullable<ProductCandidate["band"]> | null;
} {
  if (!market.length) return { confirmed: null, band: null };
  const corpus = market.map((row) => row.name);
  const scored = market.filter((row) => Number.isFinite(row.price) && row.price > 0)
    .map((row) => ({ row, m: matchSignal(supplyTitle, row.name, anchor, corpus) }));

  const sames = scored
    .filter((x) => x.m.confidence === "same")
    // 브랜드가 같으면 유사도가 조금 낮아도 그쪽이 진짜다(실측: 로에드 0.95 vs 제우스원목 0.50).
    .sort((a, b) => Number(b.m.brandHit) - Number(a.m.brandHit) || b.m.similarity - a.m.similarity);
  const confirmed = sames[0] ? { row: sames[0].row, similarity: sames[0].m.similarity } : null;

  return { confirmed, band: priceBand(supplyTitle, market, cost, anchor, sames[0]?.row) };
}

/**
 * **얼마에 팔리나** — 시세 밴드를 만든다. 확정 짝(무엇과 같은가)과 다른 질문이다.
 *
 * 🔴 **리뷰가 있는 표본을 우선한다.** 실측(2026-09-03, 네이버 배선 후 18건):
 *    확정 짝은 18/18 인데 **리뷰가 붙은 것은 1건뿐**이었다. 도매 상품 제목으로 검색하면
 *    같은 도매 상품을 그대로 올린 **다른 위탁셀러**가 잡히고 그들도 안 판다 —
 *    그 값은 시장가가 아니라 그 셀러의 추측이다. 같은 응답에서 **키워드로** 검색한 상품들은
 *    리뷰가 669·1299·1840·5368건씩 붙어 있었다. 팔린 값과 안 팔린 값을 섞으면 시세가 아니다.
 *
 * 🔴 다만 **리뷰 표본이 마르면 있는 대로 쓴다.** 시세를 못 내면 하한(floor)으로 떨어지는데,
 *    그건 시장을 아예 못 본 상태라 약한 시세보다도 나쁘다.
 */
export function priceBand(
  supplyTitle: string,
  market: MarketRow[],
  cost: number,
  anchor?: string,
  /** 확정 짝으로 이미 쓰인 행. 밴드에서 뺀다(같은 것을 두 번 세지 않는다). */
  exclude?: MarketRow,
): NonNullable<ProductCandidate["band"]> | null {
  if (!market.length) return null;
  const corpus = market.map((row) => row.name);
  const excluded = { invalid: 0, duplicate: 0, unrelated: 0, quantity: 0, specification: 0, bundle: 0, terms: 0, outlier: 0, noReview: 0 };
  // 같은 오퍼의 중복 노출이 중앙값/최소 표본수를 부풀리지 않게 한다.
  // 상품명 검색 URL은 상품 식별자가 아니다. 그런 행은 출처·판매처·제목·가격으로 구별한다.
  const identity = (row: MarketRow): string => {
    if (row.productId) return `${row.source}:id:${row.productId}`;
    const link = marketLink(row.link, row.name);
    if (link?.linkKind === "product") {
      const url = new URL(link.url);
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) if (/^(utm_|ref$|tracking)/i.test(key)) url.searchParams.delete(key);
      url.searchParams.sort();
      return `url:${url.href}`;
    }
    return `${row.source}:${row.mallName ?? ""}:${row.name.replace(/\s+/g, " ").trim()}:${row.price}`;
  };
  const seen = new Set(exclude ? [identity(exclude)] : []);
  const formKept: { row: MarketRow; m: ReturnType<typeof matchSignal> }[] = [];
  for (const row of market) {
    if (row === exclude) continue;
    if (!Number.isFinite(row.price) || row.price <= 0) { excluded.invalid++; continue; }
    const key = identity(row);
    if (seen.has(key)) { excluded.duplicate++; continue; }
    seen.add(key);
    const m = matchSignal(supplyTitle, row.name, anchor, corpus);
    if (m.similarity < BAND_FLOOR) { excluded.unrelated++; continue; }
    if (offerComparisonIssue(supplyTitle, row.name)) { excluded.terms++; continue; }
    if (quantityVerdict(supplyTitle, row.name) !== "same") { excluded.quantity++; continue; }
    if (specConflict(supplyTitle, row.name) != null) { excluded.specification++; continue; }
    if (isBundle(supplyTitle) !== isBundle(row.name)) { excluded.bundle++; continue; }
    formKept.push({ row, m });
  }

  // 팔린 흔적이 있는 것만으로 표본이 서면 그것만 쓴다. 아니면 있는 대로 쓴다.
  const sold = formKept.filter((x) => (x.row.reviewCount ?? 0) > 0);
  const kept = sold.length >= MIN_BAND_SAMPLES ? sold : formKept;
  excluded.noReview = formKept.length - kept.length;

  const mid = median(kept.map((x) => x.row.price));
  const others = kept.filter(
    (x) => x.row.price >= mid / OUTLIER_FACTOR && x.row.price <= mid * OUTLIER_FACTOR,
  );
  excluded.outlier = kept.length - others.length;
  if (others.length < MIN_BAND_SAMPLES) return null;

  const prices = others.map((x) => x.row.price).sort((a, b) => a - b);
  const ratios = cost > 0 ? prices.map((p) => p / cost).sort((a, b) => a - b) : [];
  const allSamples = others
      .sort((a, b) => b.m.similarity - a.m.similarity)
      .map((x) => {
        const link = marketLink(x.row.link, x.row.name);
        return {
          title: x.row.name,
          price: x.row.price,
          similarity: x.m.similarity,
          link: link?.url ?? null,
          // 🔴 표본마다 "이 값이 실제로 팔린 값인가"를 남긴다. null 은 모름(다나와는 안 준다).
          rating: x.row.rating ?? null,
          reviewCount: x.row.reviewCount ?? null,
          mall: x.row.mallName ?? null,
          shippingFee: x.row.shippingFee ?? null,
          linkKind: link?.linkKind ?? null,
        };
      });
  return {
    samples: allSamples.slice(0, 8),
    allSamples,
    sampleN: others.length,
    /** 통계·추천가가 같은 표본을 보도록 전 표본 가격(오름차순). samples 는 화면용 상위 8건이라 더 작다. */
    prices,
    low: prices[0],
    p25: prices[Math.floor((prices.length - 1) * 0.25)],
    median: median(prices),
    p75: prices[Math.floor((prices.length - 1) * 0.75)],
    high: prices[prices.length - 1],
    ratioMedian: ratios.length ? median(ratios) : 0,
    // 이 밴드가 얼마나 믿을 만한가 — 화면·검수가 이 값으로 말을 바꾼다.
    soldSamples: others.filter((x) => (x.row.reviewCount ?? 0) > 0).length,
    shipped: shippedTotalMedian(others.map((x) => x.row)),
    excluded,
  };
}

/** 밴드로 인정하는 최소 표본 수. 1~2건은 분포가 아니라 우연이다. */
export const MIN_BAND_SAMPLES = NEW_LISTING_POLICY.bandMinSamples;
/** 시세 밴드에 넣을 최소 유사도 — 검색이 이미 주제를 좁혔으므로 오답만 걸러낸다. */
export const BAND_FLOOR = 0.25;
/**
 * 중앙값에서 몇 배까지 밴드에 남기나. 4배를 넘으면 같은 물건의 가격 분포가 아니다.
 * 🔴 좁히면 정상 분포까지 잘린다 — 주방용품 실측에서 정상 밴드가 최저:최고 3배까지 벌어졌다.
 */
export const OUTLIER_FACTOR = 4;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/**
 * 아무도 안 파는(=짝이 없는) 상품에 매길 **추천 판매가**.
 *
 * 대표님 지침: "판매상품없으면 추천 판매 가격". 짝이 없다고 화면을 비우지 않는다.
 * 🔴 다만 이것은 마진 계산의 근거가 아니라 **제안**이다 — 같은 상품이 시장에 없으므로
 *    실제로 그 값에 팔릴지는 미지수다. 화면은 "예상 마진"이 아니라 "추천가 기준"이라 불러야 한다.
 * 근거는 두 가지를 모두 만족시키는 값이다: ① 최소 마진율을 넘길 것 ② 시장 하위 25% 안에 들 것.
 */
/** 권장가 폭 — 중앙값 기준 ±5%. 대표님 지침("2000원이면 1900~2100")을 그대로 옮긴 것이다. */
export const PRICE_SPREAD = 0.05;

/**
 * 동일상품이 없는 상품에 매길 **판매가** — 🔴 최소마진가(대표님 2026-10-18 재확정).
 *
 * "동일상품 진짜 없으면 비슷한 상품의 시세 가운데로 정하는 게 아니라, 비슷한 시세 평균을 보긴 하는데
 *  그보다 최소마진가로만 세팅" — 같은 종류 상품군 평균은 **확인용**이다. 최소마진가가 평균보다 비싸면
 *  이길 수 없으니 판정이 비추천(등록하지 않음)이 된다(lib/margin.ts judgeSale · lib/pricing.ts recommendPrice).
 * 폐기한 규칙: 2026-09-03 "비슷한 상품군 중앙값 ±5%에 건다" — 같은 물건이 더 싸게 걸려 있어도 시세 가운데에 걸려 주문 0건(2026-10-18).
 */
export function suggestedPrice(
  cost: number,
  shipFee: number,
  shipBearer: string,
  /** 같은 종류·용도 상품군(시세 밴드) 표본. 🔴 키워드 전체 표본을 넣지 않는다 — 다른 물건의 평균은 판매가 예측이 아니다 */
  market: MarketRow[],
  minMarginRate: number,
  spread: number = PRICE_SPREAD,
  /**
   * 공급사가 정한 최소 재판매가(도매꾹 상세). null = 없음(목록 단계는 모른다).
   * 🔴 이 아래로 등록하면 공급사 규정 위반이다 — 시세가 아니라 **하한**으로만 쓴다(판매가로 쓰지 않는 이유는 파일 머리 주석).
   */
  resaleMinimum: number | null = null,
  /** 판매가 미상일 때 근거 문장의 "왜 모르나" 부분 — 짝 없는 행은 기본값, 판매 흔적 없는 짝이 있는 행은 호출자가 그 사유를 준다 */
  unknownWhy: string = "같은 종류 상품군 시세가 없어",
  /** 카테고리 판매수수료율(VAT 별도). 생략하면 상한 10.9% — 판정(judgeSale)과 같은 요율을 넘겨야 문턱이 같다 */
  feeRate: number = DEFAULT_CATEGORY_FEE,
): { price: number; low: number; high: number; floor: number; basis: string; withinMarket: boolean; saleBasis: "predicted" | "unknown" } | null {
  if (cost <= 0) return null;
  const round = (n: number) => Math.ceil(n / 100) * 100;
  // 최소마진가 = lib/margin.ts minMarginPrice(판정 문턱 단일 산식). 못 맞추는 수수료 구조면 옛 분모 하한(0.05)으로 둔다.
  // 🔴 하한을 100원으로 올리지 않는다 — judgeSale 과 같은 문턱이어야 "비추천" 문구와 판정이 같은 숫자를 말한다.
  const borne = shipBearer === "S" ? 0 : shipFee;
  const marginFloor = minMarginPrice(cost, shipFee, shipBearer, minMarginRate, feeRate) ?? round((cost + borne) / 0.05);
  // 하한 = max(최소마진가, 공급사 최소 재판매가). 어느 쪽이 묶었는지 근거 문장에 남긴다.
  const resaleFloor = resaleMinimum != null && resaleMinimum > 0 ? resaleMinimum : null;
  const resaleBinds = resaleFloor != null && resaleFloor > marginFloor;
  const floor = resaleBinds ? resaleFloor : marginFloor;
  const floorWord = resaleBinds
    ? `공급사 최소 재판매가 ${resaleMinimum!.toLocaleString()}원`
    : `최소마진가 ${floor.toLocaleString()}원(최소마진 ${(minMarginRate * 100).toFixed(0)}%)`;

  // 🔴 판매가 미상 — 같은 종류 상품군이 없다. 최소마진가를 **임시로** 적되 판매가 근거가 아님을 밝힌다(판정 = 판단 보류).
  if (market.length < MIN_BAND_SAMPLES) {
    return {
      price: floor,
      low: floor,
      high: round(floor * (1 + spread * 2)),
      floor,
      basis: `판매가 미상 — ${unknownWhy} ${floorWord}을 임시로 적었습니다(판매가 근거 아님 · 판단 보류)`,
      withinMarket: false,
      saleBasis: "unknown",
    };
  }

  // 🔴 판매가 = 최소마진가(100원 올림). 같은 종류 시세 평균은 넘지 않는지만 본다(대표님 2026-10-18).
  const sorted = [...market].map((m) => m.price).sort((a, b) => a - b);
  const mean = Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length);
  const sell = round(floor);
  return {
    price: sell,
    low: sell,
    high: sell,
    floor,
    basis:
      `최소마진가 ${sell.toLocaleString()}원 — 동일상품 없음 · 같은 종류 상품 ${market.length}건(${sorted[0].toLocaleString()}~${sorted[sorted.length - 1].toLocaleString()}원) 평균 ${mean.toLocaleString()}원` +
      (sell > mean ? ` · 평균보다 비싸 비추천(등록 안 함)` : " 아래"),
    withinMarket: sell <= mean,
    saleBasis: "predicted",
  };
}

/**
 * 동일상품이 없을 때 쓰는 유사상품 가격 분포. 평균보다 중앙값/사분위가 이상치에 덜 흔들린다.
 * 가격이 싼 몇 건·비싼 몇 건 때문에 신규등록가가 튀지 않게 한다.
 */
export function marketPriceEvidence(market: MarketRow[]): {
  sampleN: number;
  low: number | null;
  p25: number | null;
  median: number | null;
  p75: number | null;
  high: number | null;
} {
  const sorted = market.map((row) => row.price).filter((price) => price > 0).sort((a, b) => a - b);
  if (!sorted.length) return { sampleN: 0, low: null, p25: null, median: null, p75: null, high: null };
  const at = (q: number) => sorted[Math.floor((sorted.length - 1) * q)];
  return {
    sampleN: sorted.length,
    low: sorted[0],
    p25: at(0.25),
    median: median(sorted),
    p75: at(0.75),
    high: sorted[sorted.length - 1],
  };
}

/** 시장 표본 안에서 이 가격이 어디쯤인지 — 0=최저가, 1=최고가 */
export function pricePosition(price: number, market: MarketRow[]): number | null {
  if (market.length < 4) return null;
  const below = market.filter((row) => row.price < price).length;
  return below / market.length;
}

export async function resolveProducts(
  db: DatabaseSync,
  input: ResolveProductsInput,
  deps: ResolveProductsDeps,
): Promise<Result<ProductCandidate[]>> {
  const keyword = input.keyword.trim();
  if (!keyword) return { ok: false, reason: "키워드가 비어 있습니다" };
  const floors = marginFloors(input);
  const percentile = input.sellPricePercentile ?? SUGGESTED_PRICE_PERCENTILE;
  const limit = input.limit ?? 40;

  const market = readMarketItems(db, keyword);
  // 판매수수료 — 키워드의 쿠팡 카테고리 추천 경로(목록 단계에는 상품 분류가 없다). 없으면 상한
  const fee = keywordCategoryFee(db, keyword);
  // 🔴 해외 조회는 목록에서 하지 않는다. 키워드당 한 번이라 60행이 같은 값을 공유하는데,
  //    실측(2026-09-02) 목록 22.3초 중 대부분이 이 호출이었다. 상세에서만 부른다.
  const [consign, purchase] = await Promise.all([
    deps.searchSupply(keyword, "supply", limit),
    deps.searchSupply(keyword, "dome", limit),
  ]);

  const raws: { origin: ProductOrigin; raw: SupplyRaw }[] = [];
  const seen = new Set<string>();
  for (const [origin, result] of [
    ["supply", consign],
    ["dome", purchase],
  ] as const) {
    if (!result.ok) continue;
    for (const raw of result.data.items) {
      const id = `${origin}:${raw.no}`;
      if (seen.has(id) || raw.price == null || raw.price <= 0) continue;
      seen.add(id);
      raws.push({ origin, raw });
    }
  }

  if (!raws.length) {
    const reason =
      !consign.ok && !purchase.ok
        ? (consign.ok ? "" : consign.reason) || (purchase.ok ? "" : purchase.reason)
        : "이 키워드로 도매 매물을 찾지 못했습니다";
    if (market.length) {
      return { ok: false, reason: `${reason} — 시장에는 ${market.length}건이 팔리고 있어 해외 매입을 볼 자리입니다` };
    }
    return { ok: false, reason };
  }

  // 🔴 목록에서는 시장을 조회하지 않는다.
  //    다나와는 요청 간 10초를 지켜야 해서 매물 60건을 미리 조회하면 10분이 걸린다.
  //    사람은 어차피 한 번에 한 상품만 클릭한다 — 정밀 조회는 resolveProductDetail 로 미룬다.
  //    목록은 매입가·추천 판매가·운영 부담만으로 "볼 만한지"를 가른다.
  //    재고·반품·최소 재판매가도 상세에만 있다 — 모름(null)으로 넘긴다.
  const built = raws.map(({ origin, raw }) =>
    buildCandidate(origin, raw, market, origin === "dome" ? floors.dome : floors.supply, percentile, {
      live: null,
      band: null,
      searched: false,
      searchFailure: null,
      competition: null,
      imageMatch: null,
      overseas: [],
      overseasReason: null,
      supplyFacts: null,
      fee,
    }),
  );

  // 🔴 점수만으로 정렬하면 안 된다. 채점 성분이 적을수록 점수가 쉽게 높아져서
  //    (관측된 성분만 평균 내므로) 마진을 모르는 행이 100점으로 맨 위에 온다 —
  //    실측(2026-09-02): 추천가만 있는 8건이 전부 100점으로 상단을 차지했다.
  //    판단 가능한 것(등급 있음)을 먼저, 그 안에서 점수순으로 낸다.
  const ranked = applyProductGrades(built).sort((a, b) => {
    const ga = a.grade == null ? 1 : 0;
    const gb = b.grade == null ? 1 : 0;
    if (ga !== gb) return ga - gb;
    return b.score - a.score;
  });
  return { ok: true, data: ranked };
}

/**
 * 마진을 모르는 상품에 D 를 주면 "적자 상품"과 구별되지 않는다 — 등급을 만들지 않는다.
 * 키워드 쪽 applyGrades 와 같은 규칙이되, 채점의 최소 근거가 검색량이 아니라 마진이다.
 */
export function applyProductGrades(
  rows: Omit<ProductCandidate, "grade" | "action">[],
): ProductCandidate[] {
  // 마진이든 추천가든 **돈 계산이 되는 행**만 등급을 만든다.
  // 🔴 동일상품은 리뷰 0이어도 판매가 상한이다(대표님 2026-10-18) — 그 마진으로 채점한다.
  const gradable = (row: Omit<ProductCandidate, "grade" | "action">) => {
    // 짝이 있는 행의 최소마진가 임시 기입(판매가 미상)은 채점 근거가 아니다 — 등급은 모름(null) 그대로
    const pricedSuggestion = row.suggested != null && !(row.sale != null && row.suggested.saleBasis === "unknown");
    return row.margin != null || pricedSuggestion;
  };
  const byPercentile = gradeByPercentile(
    rows.filter((row) => gradable(row) && !row.scored.blocked).map((row) => row.score),
    DEFAULT_CUTOFFS,
  );
  return rows.map((row) => {
    if (row.scored.blocked) return { ...row, grade: "D" as Grade, action: GRADE_ACTION.D };
    if (!gradable(row)) return { ...row, grade: null, action: null };
    const grade = byPercentile(row.score) ?? gradeByReference(row.score);
    return { ...row, grade, action: GRADE_ACTION[grade] };
  });
}

interface BuildContext {
  /** 이 상품 제목으로 직접 검색해 찾은 **확정** 짝. 어중간한 후보는 여기 안 온다. */
  live: { row: MarketRow; similarity: number } | null;
  /** 확정은 아니지만 비슷한 것들 — 시세 밴드. 판매가를 정하는 근거가 된다. */
  band: ProductCandidate["band"];
  /** 직접 검색을 실제로 돌렸는가 — 안 돌린 것과 돌렸는데 없는 것은 다르다. */
  searched: boolean;
  /** 돌렸는데 조회 자체가 실패한 사유. 실패를 "없음"으로 삼키지 않는다. */
  searchFailure: string | null;
  competition: ProductCandidate["competition"];
  imageMatch: NonNullable<ProductCandidate["sale"]>["imageMatch"];
  /** 쿠팡 실시간 검색에서 같은 상품으로 확정한 판매처들(lib/coupangLive.ts). 판매가 상한 후보 — 최저 합계가 이긴다 */
  coupangSame?: MarketRow[];
  /** 쿠팡 실시간 검색을 못 했으면 그 사유(null = 했음 · undefined = 안 부름) */
  coupangFailure?: string | null;
  overseas: {
    title: string;
    site: string;
    url: string;
    priceKrw: number | null;
    landedKrw: number | null;
    shippingMissing: boolean;
    rating?: number | null;
    reviewCount?: number | null;
  }[];
  overseasReason: string | null;
  /**
   * 도매꾹 상세에서만 아는 공급 사실. 목록 단계는 null(모름) — 0 으로 채우지 않는다.
   * resaleMinimum 은 0(미설정)을 null 로 바꿔서 넘긴다.
   */
  supplyFacts: { inventory: number; returnShippingFee: number; resaleMinimum: number | null } | null;
  /** 카테고리 판매수수료(lib/fees.ts keywordCategoryFee). null·생략 = 상한 10.9% */
  fee?: FeeChoice | null;
  /** 광고 시나리오 재료 — 키워드 입찰가와 전환율 가정. 추천가 마진에서 빼지 않는다(lib/pricing.ts) */
  ad?: { bid: number | null; bidLabel: string; cvr: number | null } | null;
}

function buildCandidate(
  origin: ProductOrigin,
  raw: SupplyRaw,
  market: MarketRow[],
  minMarginRate: number,
  percentile: number,
  ctx: BuildContext,
): Omit<ProductCandidate, "grade" | "action"> {
  const missing: { field: string; reason: string }[] = [];
  const price = raw.price ?? 0;
  const shipFee = raw.shipFee ?? 0;
  const shipBearer = raw.shipBearer ?? "P";
  // 카테고리 판매수수료 — 판정·추천가 하한·표시 마진이 모두 같은 요율을 쓴다(없으면 상한)
  const feeRate = ctx.fee?.rate ?? DEFAULT_CATEGORY_FEE;

  // 직접 검색 결과가 있으면 그것을 쓰고, 없으면 키워드 표본에서 찾아본다.
  /**
   * 🔴 짝은 **이 상품 제목으로 직접 검색한 결과에서만** 만든다.
   *
   * 키워드 표본(40건) 안에서 최고 유사도를 고르는 방식은 실측에서 틀렸다(2026-09-02):
   * "로에드 스테인레스 칼블럭"(매입 5,900원)의 표본 내 1등이 "제우스원목 칼 블럭"
   * (22,410원)이었다 — 브랜드도 재질도 다른데 유사도 0.50 으로 1등이라 마진 45% 라는
   * 없는 이익이 나왔다. 같은 제목으로 직접 검색하니 "로에드 스테인레스 칼 블럭"이
   * 7,760원에 팔리고 있었다. 표본은 그 상품이 거기 없을 때 **가장 닮은 남**을 고를 뿐이다.
   *
   * 그래서 표본은 짝짓기에서 뺐고, 대신 두 곳에만 쓴다:
   *   ① 추천 판매가의 시장 분포 ② 진입가의 시장 내 위치(pricePosition)
   */
  const paired = ctx.live;
  const via: "live" | "pool" = "live";

  if (!paired) {
    missing.push({
      field: "sale",
      reason: ctx.searchFailure
        ? `시장 조회에 실패했습니다 — ${ctx.searchFailure}`
        : ctx.searched
          ? ctx.band
            ? "동일 상품은 없지만 유사상품 시세가 있습니다 — 신규등록 가격과 최소마진을 계산합니다"
            : "이 상품 제목으로 시장을 검색했지만 같은 상품이 없습니다 — 유사상품 시세가 있으면 신규등록 가격으로 평가합니다"
          : "아직 정밀 조회하지 않았습니다 — 한 번에 조회하는 건수가 정해져 있어 상위부터 봅니다",
    });
  }

  // 🔴 판매가는 검색 대표가가 아니라 **판매처 목록에서 확정한 값**을 쓴다.
  //    검색 대표가는 한 판매처의 값일 뿐이고, 우리가 파는 곳은 쿠팡이다
  //    (실측 2026-09-02: 모벵스턴 수저통 — 검색 대표 9,900원 / 쿠팡 실판매 11,860원).
  const sellPrice = ctx.competition?.priceUsed ?? paired?.row.price ?? 0;

  // 짝이 없으면 비워 두지 않는다 — 얼마에 걸면 되는지를 낸다(대표님 지침: "추천 판매 가격").
  // 🔴 근거의 우선순위가 있다: ① 이 상품을 검색해 나온 **비슷한 상품들의 실제 가격**(밴드)
  //    ② 그것도 없으면 키워드 전체 시장 표본. ①이 훨씬 가깝다 — 같은 검색어로 나온 것들이라.
  const bandRows: MarketRow[] =
    ctx.band?.samples.map((x) => ({
      name: x.title,
      price: x.price,
      source: "band",
      link: x.link,
      rating: x.rating ?? null,
      reviewCount: x.reviewCount ?? null,
    })) ?? [];
  // 🔴 추천가는 화면용 상위 8건이 아니라 **밴드 전 표본**으로 낸다 — 근거로 내보내는 분포(marketEvidence)와
  //    추천가의 중앙값이 다른 표본에서 나오면 화면의 두 숫자가 서로를 부정한다.
  const bandPrices: MarketRow[] =
    ctx.band?.prices?.map((price) => ({ name: "밴드 표본", price, source: "band", link: null })) ?? bandRows;
  // 🔴 판매가 예측은 **같은 종류·용도 상품군(밴드)**에서만 낸다(대표님 2026-09-24: "관련 모델·브랜드·사용목적이 똑같은
  //    제품들의 평균가라면 판매가격 예측"). 키워드 전체 표본은 다른 물건이 섞여 예측이 아니다 — 없으면 판매가 미상.
  const pricingRows = bandPrices.length >= MIN_BAND_SAMPLES ? bandPrices : [];
  const pricingSource: "band" | "keyword" | "none" = bandPrices.length >= MIN_BAND_SAMPLES ? "band" : "none";
  // 같은 상품의 '등록가'가 있어도 리뷰 0이면 그 값에 팔렸다는 증거가 아니다(lib/margin.ts priceEvidenceOf).
  const priceEvidence = paired ? priceEvidenceOf(paired.row.reviewCount ?? null) : null;
  // 🔴 신규등록 하한 = max(최소마진 하한, 공급사 최소 재판매가). 그 하한으로 아래 viability 를 다시 판다.
  //    판매 흔적 있는 짝이면 그 값이 판매가라 추천가를 만들지 않는다. 판매 흔적 없는 짝이면 같은 종류 예측을 함께 내고
  //    어느 쪽을 판매가로 쓸지는 판정(judgeSale) 한 곳이 정한다 — 아래 hint 가 그 결정을 따른다.
  const candidateHint =
    priceEvidence === "sold"
      ? null
      : suggestedPrice(price, shipFee, shipBearer, pricingRows, minMarginRate, PRICE_SPREAD, ctx.supplyFacts?.resaleMinimum ?? null, undefined, feeRate);
  const slicedPricingEvidence = marketPriceEvidence(pricingRows);
  let pricingEvidence =
    pricingSource === "band" && ctx.band
      ? {
          sampleN: ctx.band.sampleN ?? slicedPricingEvidence.sampleN,
          low: ctx.band.low,
          p25: ctx.band.p25 ?? slicedPricingEvidence.p25,
          median: ctx.band.median,
          p75: ctx.band.p75 ?? slicedPricingEvidence.p75,
          high: ctx.band.high,
        }
      : slicedPricingEvidence;
  let pricingSoldSamples =
    pricingSource === "band"
      ? Math.min(ctx.band?.soldSamples ?? 0, pricingEvidence.sampleN)
      : pricingRows.filter((row) => (row.reviewCount ?? 0) > 0).length;

  // 판매가·판정 단일 규칙. 원가는 상세로 확인한 값만(supplyFacts 가 있는 상세 경로) — 목록가는 원가 미확인이다.
  // 공급사 최소 재판매가도 같은 규칙 안에서 본다 — 판매가(동일상품·예측)가 그보다 낮으면 비추천(lib/margin.ts judgeSale).
  // 🔴 동일상품가는 판매 흔적(리뷰 1건 이상)이 있을 때만 판매가 근거다 — 판정이 리뷰 수로 가른다.
  const saleDecision: SaleDecision = judgeSale({
    cost: ctx.supplyFacts ? price : null,
    costNote: "원가 미확인 — 도매꾹 목록가뿐입니다(상세 미확인)",
    shippingFee: shipFee,
    shippingBearer: shipBearer,
    minMarginRate,
    // 🔴 동일상품 최저가(대표님 2026-10-18) — 검색 짝·판매처 목록·쿠팡 실시간 검색의 같은 상품 중 고객 부담 합계가 가장 낮은 것
    same: lowestSame([
      paired
        ? {
            price: sellPrice,
            label: `${paired.row.source} ${paired.row.name}`,
            reviewCount: paired.row.reviewCount ?? null,
            // 판매처 목록(쿠팡 실판매가 등)으로 바꾼 판매가에는 검색 표본의 배송비를 붙이지 않는다 — 다른 판매처의 값이다
            shippingFee: ctx.competition ? (ctx.competition.priceShippingFee ?? null) : (paired.row.shippingFee ?? null),
          }
        : null,
      ...(ctx.coupangSame ?? []).map((r) => ({ price: r.price, label: `쿠팡 실시간 ${r.name}`, reviewCount: r.reviewCount ?? null, shippingFee: r.shippingFee ?? null })),
    ]),
    predicted:
      candidateHint?.saleBasis === "predicted"
        ? {
            price: candidateHint.price,
            // 시세 기준 = 평균(대표님 2026-10-18) — 판매가가 아니라 최소마진가가 넘으면 안 되는 선
            mean: pricingRows.length ? Math.round(pricingRows.reduce((a, r) => a + r.price, 0) / pricingRows.length) : null,
            sampleN: pricingEvidence.sampleN,
            soldN: pricingSoldSamples,
            samples: (ctx.band?.samples ?? []).slice(0, 3).map((x) => ({ title: x.title, price: x.price })),
            label: `같은 종류 상품 ${pricingEvidence.sampleN}건 평균 ${(pricingRows.length ? Math.round(pricingRows.reduce((a, r) => a + r.price, 0) / pricingRows.length) : candidateHint.price).toLocaleString("ko-KR")}원`,
            shipped: ctx.band?.shipped !== undefined ? ctx.band.shipped : shippedTotalMedian(ctx.band?.samples ?? []),
          }
        : null,
    resaleMinimum: ctx.supplyFacts?.resaleMinimum ?? null,
    fee: ctx.fee ?? null,
  });
  // 판정·표시·초안이 같은 가격/배송비/원가를 쓴다. 리뷰 없는 등록가를 확정 마진처럼 별도 계산하지 않는다.
  const totalRows = (ctx.band?.allSamples ?? ctx.band?.samples ?? [])
    .filter((x) => Number.isFinite(x.price) && x.price > 0 && x.shippingFee != null && Number.isFinite(x.shippingFee) && x.shippingFee >= 0)
    .map((x) => ({ name: x.title, price: x.price + x.shippingFee!, source: "배송 포함 비교", link: x.link, reviewCount: x.reviewCount }));
  if (saleDecision.basis === "predicted" && totalRows.length >= Math.max(3, Math.ceil((ctx.band?.sampleN ?? pricingEvidence.sampleN) / 2))) {
    pricingEvidence = marketPriceEvidence(totalRows);
    pricingSoldSamples = totalRows.filter((x) => (x.reviewCount ?? 0) > 0).length;
  }
  const margin = saleDecision.basis === "same" ? saleDecision.margin : null;
  // 짝이 있는데 판정이 예측을 고르지 않았으면(판매 흔적 있는 짝 · 둘 다 판매 흔적 없음) 추천가를 내지 않는다 — 짝 없는 행만 예전 규칙.
  // hint 는 등급·가격 위치·사업성에 쓴다(판매 흔적 없는 짝의 판매가 미상 행은 등급 모름 그대로).
  const rawHint = !paired || saleDecision.basis === "predicted" ? candidateHint : null;
  /**
   * 🔴 무료배송 비교(2026-10-01) — 판정(judgeSale)은 시장 표본의 '가격 + 배송비' 합계 중앙값을 판매가로 쓰는데, 추천가는 밴드 상품가로 낸다.
   *    둘이 다르면 초안 판매가와 판정이 서로를 부정한다 — 판정이 고른 판매가로 추천가 띠를 옮긴다(하한 floor 는 그대로).
   */
  // 🔴 동일상품이 없으면 판매가 = 최소마진가(대표님 2026-10-18) — 시세(평균)는 넘지 않는지만 본다. 시세 중앙값 자리에 걸지 않는다.
  const hint = rawHint && saleDecision.basis === "predicted" ? {
    ...rawHint,
    price: Math.ceil(rawHint.floor / 100) * 100,
    low: Math.ceil(rawHint.floor / 100) * 100,
    high: Math.ceil(rawHint.floor / 100) * 100,
    withinMarket: saleDecision.price != null && Math.ceil(rawHint.floor / 100) * 100 <= saleDecision.price,
    basis: `최소마진가 ${(Math.ceil(rawHint.floor / 100) * 100).toLocaleString("ko-KR")}원 — ${saleDecision.basisLabel} · ${saleDecision.reason}`,
  } : rawHint;
  /**
   * 🔴 판매 흔적 없는(또는 미확인) 짝 + 판매 흔적 있는 같은 종류도 없음 = 판매가 미상 — **짝 없는 판매가 미상과 같은 경로**로 간다:
   *    최소마진가(또는 재판매가 하한) 임시 기입 · 판정 판단 보류 · 근거 문장에 짝이 판매가 근거가 아닌 이유.
   *    예전엔 이 행만 추천가를 비워 초안이 "살 곳이나 팔 값이 없습니다"로 막혔다 — 정보가 더 많은 쪽이 더 막히는 비대칭이었다.
   *    등급에는 쓰지 않는다(판매 흔적 없는 짝 행의 등급은 팔린 동종 밴드로만 — 아래 rankingMargin).
   */
  const unsoldFloorHint =
    paired && saleDecision.basis === "unknown"
      ? suggestedPrice(
          price,
          shipFee,
          shipBearer,
          [],
          minMarginRate,
          PRICE_SPREAD,
          ctx.supplyFacts?.resaleMinimum ?? null,
          `${priceEvidence === "listed" ? "동일상품 등록가는 판매 흔적 없음(리뷰 0건)" : "동일상품 판매 흔적 미확인(리뷰 수 모름)"}이고 판매 흔적 있는 같은 종류 상품군도 없어`,
          feeRate,
        )
      : null;
  const shownHint = hint ?? unsoldFloorHint;
  const hintMargin = hint
    ? calcMargin({
        sellPrice: hint.price,
        costPrice: price,
        shippingFee: shipFee,
        shippingBearer: shipBearer,
        categoryFeeRate: feeRate,
      })
    : null;
  const shownMargin = hint
    ? hintMargin
    : unsoldFloorHint
      ? calcMargin({ sellPrice: unsoldFloorHint.price, costPrice: price, shippingFee: shipFee, shippingBearer: shipBearer, categoryFeeRate: feeRate })
      : null;
  const pricingViability: NonNullable<ProductCandidate["suggested"]>["viability"] =
    newListingViability({
      sampleN: pricingEvidence.sampleN,
      soldSamples: pricingSoldSamples,
      floor: hint?.floor ?? null,
      median: pricingEvidence.median,
      p75: pricingEvidence.p75,
      hasPriceHint: Boolean(hint && hintMargin),
    });

  if (raw.shipFee == null) missing.push({ field: "shipFee", reason: "배송비가 매물에 없습니다 — 0으로 두고 계산했습니다" });
  if (ctx.overseasReason) missing.push({ field: "overseas", reason: ctx.overseasReason });

  // 네 갈래 판정 — 화면은 이 값으로 보여줄 것을 바꾼다.
  const quadrant: Quadrant =
    origin === "overseas" ? "overseas" : paired ? "confirmed" : ctx.band ? "band" : "unknown";

  // 리뷰 0 짝이면 랭킹 경제성은 팔린 동종상품 밴드가 있으면 그 중앙값으로 평가한다.
  const soldBandMargin = saleDecision.basis === "predicted" ? saleDecision.margin : null;
  // 🔴 목록 단계에는 짝이 없다(정밀 조회는 클릭 시점). 그렇다고 등급을 다 비우면
  //    목록에서 아무것도 못 고른다 — **추천가 기준 마진**으로 매긴다.
  const rankingMargin = soldBandMargin ?? margin;
  // 최소마진 역산 초안은 시장 근거가 아니므로 등급 경제성으로 쓰지 않는다.
  const gradeMarginRate = rankingMargin?.marginRate ?? null;
  const gradeMarginAmount = rankingMargin?.margin ?? null;
  const rankingSellPrice = saleDecision.price ?? 0;

  const scored = gradeProduct({
    title: raw.title,
    marginRate: gradeMarginRate,
    marginAmount: gradeMarginAmount,
    matchBasis: paired ? (ctx.imageMatch?.verdict === "same" ? "image" : "title") : null,
    // 브랜드까지 맞은 짝(confidence=same)은 제목만 닮은 것보다 확실하다.
    // 사진까지 맞았으면 1급 근거다. 제목만이면 브랜드 일치를 반영한 0.9 로 둔다.
    matchConfidence: paired ? (ctx.imageMatch?.verdict === "same" ? 1 : Math.max(paired.similarity, 0.9)) : null,
    supplierCount: 1 + ctx.overseas.length,
    moq: raw.moq ?? null,
    // 목록 단계는 모름(null) — 채점이 평균에서 뺀다. 상세의 재고 0 은 채점에서도 등록 게이트가 된다.
    inventory: ctx.supplyFacts?.inventory ?? null,
    returnShippingFee: ctx.supplyFacts?.returnShippingFee ?? null,
    pricePosition: paired
      ? pricePosition(rankingSellPrice, market)
      : hint
        ? pricePosition(hint.price, pricingRows)
        : null,
    registrationBlockers: [],
    minMarginRate,
  });
  const saleLink = paired ? marketLink(paired.row.link, paired.row.name) : null;

  // 추천 판매가(lib/pricing.ts) — 원가가 상세로 확인된 경우만(목록가는 원가가 아니다). 판매가 근거는 판정(saleDecision)이 고른 것 그대로다.
  const pricing = ctx.supplyFacts && price > 0
    ? recommendPrice({
        cost: price,
        shippingFee: shipFee,
        shippingBearer: shipBearer,
        fee: saleDecision.fee ?? { rate: feeRate, source: "max", label: "카테고리 미확인" },
        minMarginRate,
        resaleMinimum: ctx.supplyFacts.resaleMinimum,
        decision: saleDecision,
        sameIsCoupang: saleDecision.basis === "same" && ctx.competition?.priceSource === "쿠팡 게시가",
        band: saleDecision.basis === "predicted"
          ? { sampleN: pricingEvidence.sampleN, low: pricingEvidence.low, median: pricingEvidence.median, high: pricingEvidence.high }
          : null,
        ad: ctx.ad ?? null,
      })
    : null;

  return {
    id: `${origin}:${raw.no}`,
    title: raw.title,
    origin,
    quadrant,
    supply: {
      no: raw.no,
      price,
      moq: raw.moq ?? null,
      shipFee: raw.shipFee ?? null,
      shipBearer: raw.shipBearer ?? null,
      // 국내는 시장별 원문 주소(도매매 상품을 도매꾹 주소로 열면 사입가가 보인다) — 해외는 검색이 준 주소
      url: origin === "overseas" ? (raw.url ?? "") : supplyPageUrl(raw.no, origin),
    },
    competition: ctx.competition,
    sale: paired
      ? {
          source: paired.row.source,
          title: paired.row.name,
          // 마진에 쓴 값과 같은 값을 낸다 — 화면에서 둘이 어긋나면 계산이 틀려 보인다.
          price: sellPrice,
          url: saleLink?.url ?? null,
          similarity: paired.similarity,
          basis: ctx.imageMatch?.verdict === "same" ? "image" : "title",
          confidence: "same",
          via,
          ratio: price > 0 ? sellPrice / price : 0,
          imageMatch: ctx.imageMatch ?? null,
          rating: paired.row.rating ?? null,
          reviewCount: paired.row.reviewCount ?? null,
          mall: paired.row.mallName ?? null,
          shippingFee: ctx.competition ? (ctx.competition.priceShippingFee ?? null) : (paired.row.shippingFee ?? null),
          linkKind: saleLink?.linkKind ?? null,
          priceEvidence: priceEvidence ?? "unknown",
        }
      : null,
    band: ctx.band,
    suggested:
      shownHint && shownMargin
        ? {
            price: shownHint.price,
            low: shownHint.low,
            high: shownHint.high,
            floor: shownHint.floor,
            basis: shownHint.basis,
            // 표본이 밴드 최소치에 못 미치면 분포로 덮어쓰지 않는다 — 1건짜리 p75 로
            // "시세를 못 봤습니다"가 "시장 안"으로 뒤집히면 초안 근거 라벨까지 거짓이 된다.
            withinMarket:
              pricingEvidence.p75 != null && pricingEvidence.sampleN >= MIN_BAND_SAMPLES
                ? shownHint.floor <= pricingEvidence.p75
                : shownHint.withinMarket,
            marketEvidence: {
              source: pricingSource,
              sampleN: pricingEvidence.sampleN,
              soldSamples: pricingSoldSamples,
              low: pricingEvidence.low,
              p25: pricingEvidence.p25,
              median: pricingEvidence.median,
              p75: pricingEvidence.p75,
              high: pricingEvidence.high,
            },
            // 판매 흔적 없는 짝의 최소마진가 임시 기입은 시세 판단이 아니다 — 하한뿐
            viability: hint ? pricingViability : "floor_only",
            saleBasis: shownHint.saleBasis,
            margin: shownMargin.margin,
            marginRate: shownMargin.marginRate,
          }
        : null,
    saleDecision,
    pricing,
    overseas: ctx.overseas.map((o) => ({
      ...o,
      rating: o.rating ?? null,
      reviewCount: o.reviewCount ?? null,
      domestic: null,
      note: o.shippingMissing
        ? "국제배송비 미반영 — 실제 원가는 이보다 높습니다"
        : "관세·부가세 반영 원가",
    })),
    margin: margin
      ? {
          rate: margin.marginRate,
          amount: margin.margin,
          breakEven: margin.breakEvenPrice,
          effectiveFeeRate: margin.effectiveFeeRate,
        }
      : null,
    score: scored.score,
    scored,
    missing,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 상세 — 사람이 **하나를 클릭했을 때**만 도는 무거운 조회
// ─────────────────────────────────────────────────────────────────────────

/** 상세 조회에서 추가로 얻는 것. 목록에는 없다. */
export interface ProductDetail extends ProductCandidate {
  /**
   * 쿠팡 실시간 검색 결과(lib/coupangLive.ts) — ok=false 면 쿠팡의 같은 상품 가격을 못 봤다는 뜻이다.
   * 🔴 못 봤으면 자동 초안·등록을 하지 않는다(대표님 2026-10-18: 쿠팡 동일상품 가격을 못 찾는 건 말이 안 된다).
   * 생략 = 쿠팡 검색 의존성이 없는 경로(시험 대역·옛 경로).
   */
  coupangCheck?: { ok: boolean; query: string | null; fetchedAt: string | null; reason: string | null; sameCount: number; lowestTotal: number | null; lowestUrl: string | null };
  /**
   * 매입처 비교 — 국내 도매와 해외를 한 줄에 놓고 **가장 좋은 하나**를 강조한다.
   * 대표님 지침: "도매매도 논외로 치지 말고 후보로 두되 가장 좋은 걸 강조."
   * 🔴 비교는 표시가가 아니라 **실질 원가**(관세·배송비 반영)로 한다.
   */
  supplyComparison: SupplyComparison | null;
  /** 상세페이지를 만들려면 있어야 하는 재료 */
  listing: {
    /** 쿠팡 등록용 대표이미지(원본). 목록 썸네일은 150px 라 최소요건 미달이다. */
    image: string | null;
    /** 공급사가 이미지 외부 사용을 허용했는가. false 면 등록을 막는다. */
    imageReusable: boolean;
    optionCount: number;
    categoryPath: string[];
    country: string;
    manufacturer: string;
    /** 대부분 '상세페이지 참조' 같은 자리표시자다 — 쓸 수 있을 때만 채운다. */
    model: string | null;
    /** 등록 전에 사람이 확인해야 하는 것들. 비어 있으면 바로 갈 수 있다. */
    blockers: string[];
    /** 공급사 사업자명(도매꾹 seller.company.name) — 위탁 개인정보 처리 위탁 고지의 수탁자. 모르면 null */
    supplier?: string | null;
  } | null;
  /** 재고·운영 부담 — 위탁이냐 사입이냐로 갈린다. */
  operations: {
    /** 위탁(supply)은 재고를 안 갖는다. 사입(dome)은 초기 발주금이 묶인다. */
    model: "위탁" | "사입";
    moq: number | null;
    /** 매입가 × 최소주문 — 사입일 때 실제로 묶이는 돈. 위탁은 상세 계약에 MOQ가 없어 null. */
    initialCapital: number;
    inventory: number;
    /** 수량별 계단가. 많이 살수록 싸지는 구간을 보여준다. */
    tiers: { qty: number; price: number }[];
    returnShippingFee: number;
    /**
     * 공급사가 정한 최소 재판매가. null = 공급사가 정하지 않음(도매꾹이 0 을 준다).
     * 신규등록 하한에 들어가고, 동일상품 실판매가가 이보다 낮으면 조건에서 떨어진다(lib/criteria.ts judge).
     */
    resaleMinimum: number | null;
    /** 재고가 적으면 품절 위험이 크다 */
    stockRisk: "낮음" | "보통" | "높음" | "미확인";
  } | null;
}

export interface ProductDetailDeps extends ResolveProductsDeps {
  outboundShippingFee?: number;
  /**
   * 쿠팡 실시간 검색(lib/coupangLive.ts — 사람 Chrome 세션). 우리가 파는 곳의 지금 가격이다 — 같은 상품이 있으면 그 최저가가 판매가 상한.
   * 없으면(시험 대역·목록 단계) 쿠팡을 안 본 것으로 남는다. 실패는 사유째 판정 근거에 싣는다.
   */
  searchCoupangLive?: (title: string) => Promise<import("./coupangLive.ts").CoupangLiveResult>;
  /**
   * 두 상품의 대표이미지를 대조한다. 없으면 대조를 건너뛴다(그 사실은 sale.imageMatch=null 로 남는다).
   * 못 읽은 것을 "다르다"로 적지 않는다 — 멀쩡한 짝이 떨어진다.
   */
  compareImages?: (
    supplyImage: string | null,
    marketImage: string | null,
  ) => Promise<{ distance: number; verdict: "same" | "unclear" | "different"; reason: string | null } | null>;
  /** 도매꾹 상세 — 옵션·원산지·이미지 사용권·계단가·재고. 상세페이지 재료의 출처다. */
  supplyDetail: (
    no: string,
    market: "supply" | "dome",
  ) => Promise<
    Result<{
      title: string;
      thumbOriginal: string;
      imageReusable: boolean;
      optionCount: number;
      categoryPath: string[];
      countryName: string;
      manufacturer: string;
      model: string;
      inventory: number;
      domeMoq: number;
      returnShippingFee: number;
      /** 공급사 최소 재판매가. 0 = 미설정(lib/domeggook.ts SupplyDetail.resaleMinimum). */
      resaleMinimum: number;
      priceSupply: number;
      priceDome: number;
      priceSupplyTiers: { qty: number; price: number }[];
      priceDomeTiers: { qty: number; price: number }[];
      /** 구매 단위 — lib/domeggook.ts SupplyDetail 과 같다(1 이 아니거나 null(미상)이면 원가 미확인) */
      supplyUnit: number | null;
      domeUnit: number | null;
      shippingFee: number;
      shippingBearer: string;
      shippingRule?: ShippingRule;
      /** 공급사 사업자명 — 실제 deps(lib/domeggook.ts supplyDetail)는 준다. 시험 대역은 생략 가능 */
      supplierCompany?: { name: string } | null;
    }>
  >;
}

/**
 * 상품 하나의 전모 — 사람이 목록에서 클릭했을 때 부른다.
 *
 * 🔴 이 함수만 무겁다. 다나와는 요청 간 10초를 지켜야 해서 시장검색 1회 + 판매처목록 1회 =
 *    약 20초가 든다. 목록 60건에 미리 돌리면 10분이지만, 사람은 한 번에 하나만 클릭하므로
 *    클릭 시점으로 미루면 그 20초만 든다. 해외·도매상세는 별도 API 라 병렬로 함께 간다.
 */
export async function resolveProductDetail(
  db: DatabaseSync,
  input: {
    keyword: string;
    origin: "supply" | "dome";
    no: string;
    /** 위탁 최소마진. */
    minMarginRate?: number;
    /** 사입 최소마진. 생략하면 minMarginRate 와 같다(resolveProducts 와 같은 규칙 — marginFloors). */
    minMarginRateDome?: number;
    sellPricePercentile?: number;
    /**
     * 광고 전환율 가정(0~1 · settings.adCvr). 추천가의 '광고 집행 시' 시나리오에만 쓴다 — 마진에서 빼지 않는다.
     * 생략하면 시나리오를 계산하지 않는다(가정 없음으로 표시).
     */
    adCvr?: number | null;
    /** 고객 출고 택배비 설정. 기본 3,000원은 계약 금액이 아닌 시나리오 가정. */
    outboundShippingFee?: number;
    /** 매입처 비교에 쓰는 제약. 조건(SourcingCriteria)에서 내려온다. */
    supplyPreference?: {
      maxMoq: number | null;
      maxInitialCapital: number | null;
      allow: { consign: boolean; purchase: boolean; overseas: boolean };
      minRating?: number | null;
      minReviews?: number | null;
    };
  },
  deps: ProductDetailDeps,
): Promise<Result<ProductDetail>> {
  const keyword = input.keyword.trim();
  // 판매 방식별 최소마진 — 이 상품의 origin 에 맞는 하나를 하한·추천가·등급에 쓴다.
  const minMarginRate = marginFloors(input)[input.origin];
  const percentile = input.sellPricePercentile ?? SUGGESTED_PRICE_PERCENTILE;
  const market = readMarketItems(db, keyword);

  const detail = await deps.supplyDetail(input.no, input.origin);
  if (!detail.ok) return { ok: false, reason: detail.reason };
  const d = detail.data;
  // 🔴 원가 단일 기준 — lib/margin.ts purchaseCost(해당 시장 · 최소 주문 수량의 상세 공급가). 목록·SKU 상세·초안·등록 준비가 같은 함수다.
  const bought = purchaseCost(d, input.origin);
  if (!bought.ok) return { ok: false, reason: bought.reason };
  const shipping = shippingCostForSale(d, input.origin, input.outboundShippingFee ?? deps.outboundShippingFee ?? 3_000);
  if (!shipping.ok) return { ok: false, reason: shipping.reason };
  const price = bought.cost;
  const tiers = input.origin === "supply" ? d.priceSupplyTiers : d.priceDomeTiers;

  // 🔴 해외(Exa)는 여기서 기다리지 않는다 — 실측(2026-09-02) 57.6초로 상세 전체를 붙잡는다.
  //    시장 32.2초 · 판매처 8.2초 · 도매상세 1.0초와 지연 급이 다르다.
  //    화면이 resolveOverseas 를 따로 불러 나중에 채운다(먼저 보여줄 것을 붙잡지 않는다).
  //    다만 **매입처 비교**에는 해외가 있어야 하므로, 조건이 해외를 허용할 때만 함께 부른다.
  const preference = input.supplyPreference ?? {
    maxMoq: null,
    maxInitialCapital: null,
    allow: { consign: true, purchase: true, overseas: true },
  };
  const [found, byKeyword, overseasForCompare, coupangLive] = await Promise.all([
    deps.searchMarket(d.title, keyword),
    // 🔴 시세는 **키워드 검색**에서 온다. 제목 검색은 "같은 물건인가"에만 쓴다.
    deps.searchMarketByKeyword ? deps.searchMarketByKeyword(keyword) : Promise.resolve(null),
    preference.allow.overseas ? deps.searchOverseas(keyword) : Promise.resolve(null),
    deps.searchCoupangLive ? deps.searchCoupangLive(d.title) : Promise.resolve(null),
  ]);

  let pair: { row: MarketRow; similarity: number } | null = null;
  let band: ProductCandidate["band"] = null;
  let competition: ProductCandidate["competition"] = null;
  let searchFailure: string | null = null;

  if (found.ok) {
    const rows: MarketRow[] = found.data.items
      .filter((i) => i.price > 0)
      .map((i) => ({
        name: i.title,
        price: i.price,
        source: found.data.source,
        link: i.link,
        productId: i.productId ?? null,
        rating: i.rating ?? null,
        reviewCount: i.reviewCount ?? null,
        mallName: i.mallName ?? null,
        shippingFee: i.shippingFee ?? null,
      }));
    // 확정 짝과 시세 밴드를 함께 받는다 — 어중간한 후보를 "그 상품"이라 부르지 않는다.
    const split = classifyMarket(d.title, rows, price, keyword);
    pair = split.confirmed;
    band = split.band;
    // productId는 공급자별 namespace가 다르다. Naver nvMid를 Danawa pcode처럼 쓰면 안 된다.
    if (pair?.row.productId && pair.row.source === "danawa_live") {
      const offers = await deps.fetchOffers(pair.row.productId);
      if (offers.ok) {
        // 카탈로그에 다른 묶음/규격 판매처가 끼어들면 판매가로 쓰지 않는다.
        const compatible = offers.data.offers.filter((o) => Number.isFinite(o.price) && o.price > 0 &&
          (!o.title || (offerComparisonIssue(d.title, o.title) == null && quantityVerdict(d.title, o.title) === "same" && specConflict(d.title, o.title) == null)));
        const total = (o: typeof compatible[number]) => o.price + (o.shippingFee != null && Number.isFinite(o.shippingFee) && o.shippingFee >= 0 ? o.shippingFee : 0);
        const coupang = compatible.filter((o) => /쿠팡/.test(o.mall));
        // 🔴 판매가 상한은 **전 판매처 최저 합계**다(대표님 2026-10-18 — 쿠팡 판매처만 보던 것을 바꿈). 쿠팡 최저는 따로 적는다
        const best = [...compatible].sort((a, b) => total(a) - total(b))[0];
        const coupangBest = [...coupang].sort((a, b) => total(a) - total(b))[0];
        const coupangLowest = coupangBest ? coupangBest.price : null;
        competition = {
          sellerCount: offers.data.sellerCount,
          lowestTotal: offers.data.lowestTotal,
          coupangLowest,
          coupangListings: offers.data.coupang?.listings ?? 0,
          offers: offers.data.offers,
          image: offers.data.image,
          priceUsed: best?.price ?? pair.row.price,
          priceShippingFee: best?.shippingFee ?? (best ? null : (pair.row.shippingFee ?? null)),
          priceSource:
            best != null && coupangBest === best
              ? "쿠팡 게시가"
              : best != null
                ? "전 판매처 최저가"
                : "검색 대표가",
        };
      }
    }
  } else {
    searchFailure = found.reason;
  }

  /**
   * 🔴 **시세는 키워드 검색으로 다시 낸다.** 제목 검색 밴드는 "같은 도매 상품을 올린
   *    다른 위탁셀러"라 아무도 안 산 값이다(실측 2026-09-03: 리뷰 0건이 17/18).
   *    키워드로 검색해야 리뷰 수천 건짜리 실판매 상품이 잡힌다.
   *    대표님 가격 규칙("비슷한 상품군이 2000원이면 1900~2100원")이 **실제로 팔린 값** 위에서
   *    돌아야 의미가 있다.
   *
   * 🔴 못 만들면 제목 검색 밴드를 그대로 둔다 — 약한 시세가 시세 없음(floor)보다 낫다.
   */
  if (byKeyword?.ok) {
    const keywordRows: MarketRow[] = byKeyword.data.items
      .filter((i) => i.price > 0)
      .map((i) => ({
        name: i.title,
        price: i.price,
        source: byKeyword.data.source,
        link: i.link,
        productId: i.productId ?? null,
        rating: i.rating ?? null,
        reviewCount: i.reviewCount ?? null,
        mallName: i.mallName ?? null,
        shippingFee: i.shippingFee ?? null,
      }));
    const fromKeyword = priceBand(d.title, keywordRows, price, keyword, pair?.row);
    /**
     * 🔴 **제목 밴드가 먼저다. 키워드 밴드는 보완재다.** 처음엔 반대로 짰다가 실측에서 뒤집었다
     *    (2026-09-03): 매입 2,200원 걸이형 수저통에 대해
     *      제목 밴드 2,530원(3건 전부 팔린 흔적 있음, 1.1배)
     *      키워드 밴드 16,280원(5건 전부 팔린 흔적 있음, **7.4배**)
     *    키워드 밴드 표본은 34,900원 3구 · 7,900원 식세기용 · 6,900원 사각2구로 **형태가 제각각**이라
     *    "이 상품의 시세"가 아니라 상품군 평균이다 — 대표님이 명시적으로 거부한 그 값이다
     *    ("카테고리 전체 가격 평균은 중요하지가 않아").
     *    팔린 흔적이 있다고 더 정확한 것이 아니다. **좁은 것이 먼저다.**
     *
     * 그래서 키워드 밴드는 **제목 밴드가 없거나 팔린 흔적이 하나도 없을 때만** 쓴다.
     */
    if (fromKeyword && fromKeyword.soldSamples > 0 && (!band || band.soldSamples === 0)) {
      band = fromKeyword;
    }
  }

  /**
   * 🔴 쿠팡 실시간 검색(대표님 2026-10-18) — 우리가 파는 곳에서 같은 물건이 지금 얼마에 걸려 있나.
   *    같은 상품 판정은 다른 시장과 같은 규칙(matchSignal 확정 + 구성 수량·규격·비교 불가 문구 거름)이다.
   *    짝이 없던 상품도 쿠팡에서 같은 상품이 나오면 그것이 짝이 된다 — 판매가 상한은 그 최저 합계다.
   */
  let coupangSame: MarketRow[] = [];
  let coupangFailure: string | null | undefined = undefined;
  if (coupangLive) {
    if (coupangLive.ok) {
      coupangFailure = null;
      const rows: MarketRow[] = coupangLive.data.items.map((i) => ({
        name: i.title,
        price: i.price,
        source: "coupang_live",
        link: i.url || null,
        productId: null,
        rating: null,
        reviewCount: i.reviewCount,
        mallName: "쿠팡",
        shippingFee: i.shippingFee,
        image: i.image,
      }));
      const corpus = rows.map((r) => r.name);
      coupangSame = rows
        .map((row) => ({ row, m: matchSignal(d.title, row.name, keyword, corpus) }))
        .filter((x) => x.m.confidence === "same" && offerComparisonIssue(d.title, x.row.name) == null &&
          quantityVerdict(d.title, x.row.name) === "same" && specConflict(d.title, x.row.name) == null)
        .sort((a, b) => a.row.price + (a.row.shippingFee ?? 0) - (b.row.price + (b.row.shippingFee ?? 0)))
        .map((x) => x.row);
      // 🔴 사진 대조 — 제목이 닮아도 다른 물건일 수 있다. 가장 싼 쪽부터 사진이 '다름'인 것을 걷어 내고,
      //    같음·판정 불가가 나오면 멈춘다(그 값이 상한이다). 못 읽은 사진은 '다름'으로 치지 않는다(멀쩡한 짝이 떨어진다).
      if (deps.compareImages && d.thumbOriginal) {
        for (let i = 0; i < 5 && coupangSame.length; i++) {
          const img = coupangSame[0].image ?? null;
          if (!img) break;
          const cmp = await deps.compareImages(d.thumbOriginal, img);
          if (cmp?.verdict !== "different") break;
          coupangSame = coupangSame.slice(1);
        }
      }
      if (!pair && coupangSame.length) {
        const best = coupangSame[0];
        pair = { row: best, similarity: matchSignal(d.title, best.name, keyword, corpus).similarity };
      }
    } else {
      coupangFailure = coupangLive.reason;
    }
  }

  // 🔴 확정 짝의 **최종 확인**은 사진이다. 제목·브랜드까지 맞아도 규격이 다른 제품이
  //    같은 이름을 달고 있을 수 있다(실측: 로에드 스테인레스 vs 원목 vs 서랍형).
  //    사진이 다르다고 나오면 확정을 거두고 시세 밴드로 내린다 — 틀린 마진을 내느니 모른다고 한다.
  let imageMatch: NonNullable<ProductCandidate["sale"]>["imageMatch"] = null;
  if (pair && deps.compareImages) {
    imageMatch = await deps.compareImages(d.thumbOriginal || null, competition?.image ?? null);
    if (imageMatch?.verdict === "different") {
      band = band ?? {
        samples: [{
          title: pair.row.name,
          price: pair.row.price,
          similarity: pair.similarity,
          link: marketLink(pair.row.link, pair.row.name)?.url ?? null,
          rating: pair.row.rating ?? null,
          reviewCount: pair.row.reviewCount ?? null,
          mall: pair.row.mallName ?? null,
          shippingFee: pair.row.shippingFee ?? null,
          linkKind: marketLink(pair.row.link, pair.row.name)?.linkKind ?? null,
        }],
        low: pair.row.price,
        median: pair.row.price,
        high: pair.row.price,
        ratioMedian: price > 0 ? pair.row.price / price : 0,
        soldSamples: (pair.row.reviewCount ?? 0) > 0 ? 1 : 0,
      };
      searchFailure = `제목은 닮았지만 대표이미지가 다릅니다(거리 ${imageMatch.distance}) — 같은 상품이 아닙니다`;
      pair = null;
      competition = null;
    }
  }

  // 도매꾹은 최소 재판매가가 없으면 0 을 준다 — 0 원 하한은 없는 것과 같다.
  const resaleMinimum = d.resaleMinimum > 0 ? d.resaleMinimum : null;
  const base = buildCandidate(
    input.origin,
    {
      no: input.no,
      title: d.title,
      price,
      // 상세 계약에는 사입 MOQ만 있다. 위탁 MOQ를 사입값으로 표시하지 않는다.
      moq: input.origin === "supply" ? null : d.domeMoq,
      shipFee: shipping.fee,
      shipBearer: shipping.bearer,
      url: supplyPageUrl(input.no, input.origin),
    },
    market,
    minMarginRate,
    percentile,
    {
      live: pair,
      band,
      searched: true,
      searchFailure,
      imageMatch,
      competition,
      coupangSame,
      coupangFailure,
      overseas: [],
      overseasReason: null,
      supplyFacts: { inventory: d.inventory, returnShippingFee: d.returnShippingFee, resaleMinimum },
      // 판매수수료 — 키워드의 쿠팡 카테고리 추천 경로 → 도매꾹 분류 → 상한(lib/fees.ts)
      fee: keywordCategoryFee(db, keyword, d.categoryPath),
      ad: (() => {
        const bid = readKeywordAdBid(db, keyword);
        return { bid: bid?.bid ?? null, bidLabel: bid?.label ?? "광고 입찰가", cvr: input.adCvr ?? null };
      })(),
    },
  );
  if (base.saleDecision) base.saleDecision.assumptions = [...(base.saleDecision.assumptions ?? []), shipping.note];
  const coupangLowest = coupangSame[0] ?? null;
  const coupangCheck: ProductDetail["coupangCheck"] = coupangLive
    ? {
        ok: coupangLive.ok,
        query: coupangLive.ok ? coupangLive.data.query : null,
        fetchedAt: coupangLive.ok ? coupangLive.data.fetchedAt : null,
        reason: coupangLive.ok ? null : coupangLive.reason,
        sameCount: coupangSame.length,
        lowestTotal: coupangLowest ? coupangLowest.price + (coupangLowest.shippingFee ?? 0) : null,
        lowestUrl: coupangLowest?.link ?? null,
      }
    : undefined;
  if (base.saleDecision && coupangCheck) {
    base.saleDecision.assumptions = [
      ...(base.saleDecision.assumptions ?? []),
      coupangCheck.ok
        ? coupangCheck.sameCount
          ? `쿠팡 실시간 검색 «${coupangCheck.query}» — 같은 상품 ${coupangCheck.sameCount}건 · 최저 고객 부담 ${coupangCheck.lowestTotal!.toLocaleString("ko-KR")}원`
          : `쿠팡 실시간 검색 «${coupangCheck.query}» — 같은 상품 없음`
        : `쿠팡 실시간 검색 실패 — ${coupangCheck.reason} (쿠팡 가격 미확인이라 자동 초안·등록 안 함)`,
    ];
  }
  const [graded] = applyProductGrades([base]);

  // 🔴 매입처를 한 줄에 놓고 가장 좋은 것을 고른다. "가장 싼 것"이 아니라
  //    **"살 수 있는 것 중 가장 싼 것"** 이다 — MOQ 1000件짜리 985원은 못 사는 가격이다.
  const candidates = [
    domesticOption({
      source: input.origin === "supply" ? "도매매" : "도매꾹",
      title: d.title,
      url: supplyPageUrl(input.no, input.origin),
      price,
      shipFee: shipping.fee,
      shipBearer: shipping.bearer,
      moq: d.domeMoq,
    }),
    ...(overseasForCompare?.ok ? overseasForCompare.data.items : [])
      .map((o) => overseasOption(o))
      .filter((o): o is NonNullable<typeof o> => o != null),
  ];
  const supplyComparison = compareSupply(candidates, preference);

  // 등록을 막는 것은 경고가 아니라 게이트다 — 여기서 세워 둔다.
  const blockers: string[] = [];
  if (!d.imageReusable) blockers.push("공급사가 이미지 외부 사용을 허용하지 않았습니다 — 사진을 직접 찍거나 등록 불가");
  if (!d.thumbOriginal) blockers.push("대표이미지 원본이 없습니다");
  // 채점(gradeProduct)도 같은 문구로 막는다 — 두 곳이 다른 말을 하지 않게 상수를 쓴다.
  if (d.inventory <= 0) blockers.push(OUT_OF_STOCK_BLOCKER);

  const stockRisk: NonNullable<ProductDetail["operations"]>["stockRisk"] =
    d.inventory <= 0 ? "미확인" : d.inventory < 30 ? "높음" : d.inventory < STOCK_AMPLE_UNITS ? "보통" : "낮음";

  return {
    ok: true,
    data: {
      ...graded,
      ...(coupangCheck ? { coupangCheck } : {}),
      supplyComparison,
      listing: {
        image: d.thumbOriginal || null,
        imageReusable: d.imageReusable,
        optionCount: d.optionCount,
        categoryPath: d.categoryPath,
        country: d.countryName,
        manufacturer: d.manufacturer,
        // 도매꾹 model 은 대부분 '상세페이지 참조' 같은 자리표시자다 — 그런 값은 없는 것으로 둔다.
        model: d.model && !/참조|없음|해당없음/.test(d.model) ? d.model : null,
        blockers,
        supplier: d.supplierCompany?.name ?? null,
      },
      operations: {
        model: input.origin === "supply" ? "위탁" : "사입",
        moq: input.origin === "supply" ? null : d.domeMoq,
        // 위탁은 재고를 안 갖는다 — 초기 발주금이 0 이다.
        initialCapital: input.origin === "supply" ? 0 : price * Math.max(d.domeMoq, 1),
        inventory: d.inventory,
        tiers,
        returnShippingFee: d.returnShippingFee,
        resaleMinimum,
        stockRisk,
      },
    },
  };
}

/**
 * 해외 매입 대안 — 상세와 **따로** 부른다.
 *
 * 실측(2026-09-02): Exa 검색이 57.6초로 도매상세(1.0초)·시장검색(32.2초)·판매처목록(8.2초)과
 * 지연 급이 다르다. 상세에 묶어 두면 먼저 준비된 것까지 57초를 기다리게 되므로 분리했다.
 */
export interface OverseasResult {
  /** 해외에서 실제로 쓴 검색어. 오역이면 여기서 바로 보인다. */
  query: string;
  translated: boolean;
  translateNote: string | null;
  items: ProductCandidate["overseas"];
}

export async function resolveOverseas(
  keyword: string,
  deps: Pick<ResolveProductsDeps, "searchOverseas">,
): Promise<Result<OverseasResult>> {
  const found = await deps.searchOverseas(keyword);
  if (!found.ok) return found;
  return {
    ok: true,
    data: {
      query: found.data.query,
      translated: found.data.translated,
      translateNote: found.data.translateNote,
      items: found.data.items.map((o) => ({
        ...o,
        rating: o.rating ?? null,
        reviewCount: o.reviewCount ?? null,
        domestic: null,
        note: o.shippingMissing
          ? "국제배송비 미반영 — 실제 원가는 이보다 높습니다"
          : "관세·부가세 반영 원가",
      })),
    },
  };
}

/**
 * 해외 후보를 **국내 시장에 역으로 조회**해 얼마에 팔리는지 본다.
 *
 * 대표님 지시: "인기많은데 해외에 싸게 파는게 있으면 그 물건을 국내 판매처 검색해서
 * 얼마에 팔리는지 확인해서 보여준다던가". 해외 원가만 보면 싸다는 것밖에 모른다 —
 * 국내에서 그게 얼마에 팔리는지를 붙여야 **기회인지**가 나온다.
 *
 * 🔴 해외 상품명은 영문·중문이라 국내 검색어로 못 쓴다. 그래서 상품명이 아니라
 *    **키워드**로 국내 시세를 잡고, 해외 원가와 그 시세를 비교한다.
 *    같은 상품인지까지는 확정 못 하므로 결과는 "이 상품군의 국내 시세"다.
 */
export async function attachDomesticPrice(
  keyword: string,
  overseas: ProductCandidate["overseas"],
  deps: Pick<ResolveProductsDeps, "searchMarket">,
  minMarginRate = DEFAULT_MIN_MARGIN,
  /** 카테고리 판매수수료(lib/fees.ts keywordCategoryFee). null·생략 = 상한 10.9%(MAX_FEE_CHOICE) — 판정(judgeSale)과 같은 요율을 쓴다 */
  fee?: FeeChoice | null,
): Promise<ProductCandidate["overseas"]> {
  if (!overseas.length) return overseas;
  const found = await deps.searchMarket(keyword, keyword);
  if (!found.ok) {
    return overseas.map((o) => ({ ...o, domestic: null, note: `${o.note} · 국내 시세 조회 실패 — ${found.reason}` }));
  }
  const prices = found.data.items.map((i) => i.price).filter((p) => p > 0).sort((a, b) => a - b);
  if (prices.length < MIN_BAND_SAMPLES) return overseas;

  // 최저가 싸움을 피하는 자리(하위 25%)를 국내 판매가로 가정한다.
  const entry = prices[Math.floor(prices.length * SUGGESTED_PRICE_PERCENTILE)];
  return overseas.map((o) => {
    if (o.landedKrw == null || o.landedKrw <= 0) return { ...o, domestic: null };
    const m = calcMargin({
      sellPrice: entry,
      costPrice: o.landedKrw,
      shippingFee: 0,
      shippingBearer: "C",
      categoryFeeRate: fee?.rate ?? DEFAULT_CATEGORY_FEE,
    });
    // 해외 신규상품 발굴에서는 국내 상품과 동일 SKU일 필요가 없다.
    // 가격 격차가 매우 크면 번역/상품군이 어긋났을 가능성을 사람이 확인할 신호로만 남기고,
    // 그 자체로 사업성 후보를 탈락시키지는 않는다.
    const ratio = entry / o.landedKrw;
    const implausible = ratio > IMPLAUSIBLE_RATIO;
    return {
      ...o,
      domestic: {
        entryPrice: entry,
        sampleN: prices.length,
        low: prices[0],
        high: prices[prices.length - 1],
        marginRate: m.marginRate,
        margin: m.margin,
        ratio,
        implausible,
        // 신규상품 발굴 lane: 키워드 상품군이 맞고 마진이 나면 후보로 유지한다.
        // implausible 은 가격격차/번역 검토 경고일 뿐 하드 게이트가 아니다.
        worth: m.marginRate >= minMarginRate,
      },
    };
  });
}

/**
 * 국내 키워드 시장가 ÷ 해외 원가가 이 배수를 넘으면 가격격차가 큰 것으로 표시한다.
 * 신규상품 발굴은 동일 SKU 매칭이 아니므로 이 값으로 탈락시키지 않는다.
 * 번역이나 상품군이 어긋났는지 사람이 확인할 경고 신호로만 쓴다.
 */
export const IMPLAUSIBLE_RATIO = 8;
