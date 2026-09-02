import type { DatabaseSync } from "node:sqlite";
import { calcMargin, DEFAULT_CATEGORY_FEE } from "./margin.ts";
import { matchSignal } from "./productMatch.ts";
import {
  DEFAULT_CUTOFFS,
  GRADE_ACTION,
  gradeByPercentile,
  gradeByReference,
  gradeProduct,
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
export type Quadrant =
  /** 도매에 있고 시장에도 있다 — 마진이 확정된다. 1순위. */
  | "both"
  /** 시장에는 있는데 도매에 없다 — 해외에서 찾거나 포기한다. */
  | "market-only"
  /** 도매에 있는데 시장에 없다 — 아무도 안 파는 것이라 판매가가 미지수다. */
  | "supply-only"
  /** 해외 매입 후보 — 통관비까지 얹어야 원가가 나온다. */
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
  /** 판매 — 짝지어진 **실제** 시장 상품. 카테고리 평균이 아니다. */
  sale: {
    source: string;
    title: string;
    price: number;
    url: string | null;
    similarity: number;
    /** image = 대표이미지 해시 일치(1급) · title = 제목 유사도(보조) */
    basis: "image" | "title";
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
    /** 마진의 판매가로 실제 쓴 값과 그 출처 */
    priceUsed: number;
    priceSource: "쿠팡 실판매가" | "전 판매처 최저가" | "검색 대표가";
  } | null;
  /**
   * 짝을 못 찾았을 때 대신 내는 **추천 판매가**. sale 이 있으면 null.
   * 마진 확정값이 아니라 제안이다 — 같은 상품이 시장에 없기 때문이다.
   */
  suggested: { price: number; basis: string; withinMarket: boolean; margin: number; marginRate: number } | null;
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
  /** 이 아래로는 팔지 않는다는 사업 조건. 등급의 0점 기준이 된다. */
  minMarginRate?: number;
  limit?: number;
  /**
   * 상품별 시장 직접검색을 몇 건까지 돌릴 것인가.
   * 매물 전건에 돌리면 호출이 폭주한다(다나와는 요청 간 10초 간격을 지킨다).
   * 나머지는 키워드 표본으로 처리하고, 그 사실을 missing 에 적는다.
   */
  deepMatchLimit?: number;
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
  searchMarket: (
    title: string,
    anchor: string,
  ) => Promise<
    Result<{
      source: string;
      items: { title: string; price: number; link: string | null; productId?: string | null }[];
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
    }>
  >;
  /** 해외 매입 후보 — 국내에 없거나 더 싼 길이 있는지. 없으면 빈 배열을 돌려주면 된다. */
  searchOverseas: (
    keyword: string,
  ) => Promise<
    Result<
      {
        title: string;
        site: string;
        url: string;
        priceKrw: number | null;
        landedKrw: number | null;
        shippingMissing: boolean;
      }[]
    >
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
export const DEFAULT_MIN_MARGIN = 0.15;
/** 추천 판매가를 시장 분포의 어디에 둘 것인가 — 하위 25%면 진입은 되되 최저가 싸움은 피한다. */
export const SUGGESTED_PRICE_PERCENTILE = 0.25;

export interface MarketRow {
  name: string;
  price: number;
  source: string;
  link: string | null;
  /** 다나와 pcode — 이게 있어야 판매처 목록을 부를 수 있다. */
  productId?: string | null;
}

/** 이 키워드로 수집해 둔 **실제 시장 상품**들. 마진의 판매가는 여기서만 나온다. */
export function readMarketItems(db: DatabaseSync, keyword: string): MarketRow[] {
  return db
    .prepare(
      `SELECT name, price, source, link FROM market_item
       WHERE keyword = ? AND snapshot_date = (
         SELECT MAX(snapshot_date) FROM market_item WHERE keyword = ?
       ) AND price > 0
       ORDER BY price ASC`,
    )
    .all(keyword, keyword) as unknown as MarketRow[];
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
  if (!market.length) return null;
  const corpus = market.map((row) => row.name);
  const scored = market
    .map((row) => ({ row, m: matchSignal(supplyTitle, row.name, anchor, corpus) }))
    .filter((x) => x.m.confidence != null)
    // 브랜드가 같으면 유사도가 조금 낮아도 그쪽이 진짜다(실측: 로에드 0.95 vs 제우스원목 0.50).
    .sort((a, b) => Number(b.m.brandHit) - Number(a.m.brandHit) || b.m.similarity - a.m.similarity);
  const best = scored[0];
  if (!best) return null;
  return { row: best.row, similarity: best.m.similarity, confidence: best.m.confidence! };
}

/**
 * 아무도 안 파는(=짝이 없는) 상품에 매길 **추천 판매가**.
 *
 * 대표님 지침: "판매상품없으면 추천 판매 가격". 짝이 없다고 화면을 비우지 않는다.
 * 🔴 다만 이것은 마진 계산의 근거가 아니라 **제안**이다 — 같은 상품이 시장에 없으므로
 *    실제로 그 값에 팔릴지는 미지수다. 화면은 "예상 마진"이 아니라 "추천가 기준"이라 불러야 한다.
 * 근거는 두 가지를 모두 만족시키는 값이다: ① 최소 마진율을 넘길 것 ② 시장 하위 25% 안에 들 것.
 */
export function suggestedPrice(
  cost: number,
  shipFee: number,
  shipBearer: string,
  market: MarketRow[],
  minMarginRate: number,
): { price: number; basis: string; withinMarket: boolean } | null {
  if (cost <= 0) return null;
  // 최소 마진을 만족하는 하한: sell·(1−수수료) − 원가 ≥ sell·최소마진
  const borne = shipBearer === "C" ? 0 : shipFee;
  const feeRate = calcMargin({
    sellPrice: 10_000,
    costPrice: 0,
    shippingFee: 0,
    shippingBearer: "C",
    categoryFeeRate: DEFAULT_CATEGORY_FEE,
  }).effectiveFeeRate;
  const floor = (cost + borne) / Math.max(1 - feeRate - minMarginRate, 0.05);

  if (market.length < 4) {
    return {
      price: Math.ceil(floor / 100) * 100,
      basis: `최소 마진 ${(minMarginRate * 100).toFixed(0)}% 를 넘기는 하한 — 시장 표본이 없어 경쟁가는 못 봤습니다`,
      withinMarket: false,
    };
  }
  const sorted = [...market].map((m) => m.price).sort((a, b) => a - b);
  const target = sorted[Math.floor(sorted.length * SUGGESTED_PRICE_PERCENTILE)];
  const price = Math.max(floor, target);
  return {
    price: Math.ceil(price / 100) * 100,
    basis:
      price > target
        ? `최소 마진 ${(minMarginRate * 100).toFixed(0)}% 하한이 시장 하위 25%(${target.toLocaleString()}원)보다 높습니다 — 가격 경쟁이 어렵습니다`
        : `시장 ${market.length}건의 하위 25% 지점 — 최저가 싸움은 피하면서 진입 가능한 자리입니다`,
    withinMarket: price <= sorted[sorted.length - 1],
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
  const minMarginRate = input.minMarginRate ?? DEFAULT_MIN_MARGIN;
  const limit = input.limit ?? 40;

  const market = readMarketItems(db, keyword);
  const [consign, purchase, overseas] = await Promise.all([
    deps.searchSupply(keyword, "supply", limit),
    deps.searchSupply(keyword, "dome", limit),
    deps.searchOverseas(keyword),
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

  // 🔴 상품마다 시장을 직접 검색한다. 키워드 표본 40건 안에서 고르면 후보가 아예 없다
  //    (실측: 6건 중 4건). 다만 매물 전건에 대해 부르면 호출이 폭주하므로 상위 N 건만.
  const deep = raws.slice(0, input.deepMatchLimit ?? 12);
  const liveMatches = new Map<
    string,
    {
      pair: { row: MarketRow; similarity: number; confidence: "same" | "comparable" } | null;
      failure: string | null;
      competition: ProductCandidate["competition"];
    }
  >();
  for (const { origin, raw } of deep) {
    const found = await deps.searchMarket(raw.title, keyword);
    if (!found.ok) {
      // 조회를 못 한 것과 조회했는데 없는 것은 다르다 — 실패를 "없음"으로 삼키지 않는다.
      liveMatches.set(`${origin}:${raw.no}`, { pair: null, failure: found.reason, competition: null });
      continue;
    }
    const rows: MarketRow[] = found.data.items
      .filter((i) => i.price > 0)
      .map((i) => ({
        name: i.title,
        price: i.price,
        source: found.data.source,
        link: i.link,
        productId: i.productId ?? null,
      }));
    const pair = pairWithMarket(raw.title, rows, keyword);

    // 짝을 찾았으면 그 상품의 **판매처 목록**까지 판다. 검색 대표가는 한 판매처의 값이라
    // 우리가 파는 쿠팡의 실제 가격과 다르다 — 마진의 기준을 여기서 확정한다.
    let competition: ProductCandidate["competition"] = null;
    if (pair?.row.productId) {
      const offers = await deps.fetchOffers(pair.row.productId);
      if (offers.ok) {
        const coupangLowest = offers.data.coupang?.lowest ?? null;
        const priceUsed = coupangLowest ?? offers.data.lowestTotal ?? pair.row.price;
        competition = {
          sellerCount: offers.data.sellerCount,
          lowestTotal: offers.data.lowestTotal,
          coupangLowest,
          coupangListings: offers.data.coupang?.listings ?? 0,
          offers: offers.data.offers,
          priceUsed,
          priceSource: coupangLowest != null
            ? "쿠팡 실판매가"
            : offers.data.lowestTotal != null
              ? "전 판매처 최저가"
              : "검색 대표가",
        };
      }
    }
    liveMatches.set(`${origin}:${raw.no}`, { pair, failure: null, competition });
  }

  const overseasRows = overseas.ok ? overseas.data : [];
  const overseasReason = overseas.ok ? null : overseas.reason;

  const built = raws.map(({ origin, raw }) => {
    const hit = liveMatches.get(`${origin}:${raw.no}`);
    return buildCandidate(origin, raw, market, minMarginRate, {
      live: hit?.pair ?? null,
      searched: hit != null,
      searchFailure: hit?.failure ?? null,
      competition: hit?.competition ?? null,
      overseas: overseasRows,
      overseasReason,
    });
  });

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
  const gradable = (row: Omit<ProductCandidate, "grade" | "action">) => row.margin != null;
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
  /** 이 상품 제목으로 직접 검색해 찾은 짝. 검색을 안 돌린 상품이면 null. */
  live: { row: MarketRow; similarity: number; confidence: "same" | "comparable" } | null;
  /** 직접 검색을 실제로 돌렸는가 — 안 돌린 것과 돌렸는데 없는 것은 다르다. */
  searched: boolean;
  /** 돌렸는데 조회 자체가 실패한 사유. 실패를 "없음"으로 삼키지 않는다. */
  searchFailure: string | null;
  competition: ProductCandidate["competition"];
  overseas: {
    title: string;
    site: string;
    url: string;
    priceKrw: number | null;
    landedKrw: number | null;
    shippingMissing: boolean;
  }[];
  overseasReason: string | null;
}

function buildCandidate(
  origin: ProductOrigin,
  raw: SupplyRaw,
  market: MarketRow[],
  minMarginRate: number,
  ctx: BuildContext,
): Omit<ProductCandidate, "grade" | "action"> {
  const missing: { field: string; reason: string }[] = [];
  const price = raw.price ?? 0;
  const shipFee = raw.shipFee ?? 0;
  const shipBearer = raw.shipBearer ?? "P";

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
          ? "이 상품 제목으로 시장을 검색했지만 같은 상품이 없습니다 — 아무도 안 파는 물건이거나 이름이 크게 다릅니다"
          : "아직 정밀 조회하지 않았습니다 — 한 번에 조회하는 건수가 정해져 있어 상위부터 봅니다",
    });
  }

  // 🔴 판매가는 검색 대표가가 아니라 **판매처 목록에서 확정한 값**을 쓴다.
  //    검색 대표가는 한 판매처의 값일 뿐이고, 우리가 파는 곳은 쿠팡이다
  //    (실측 2026-09-02: 모벵스턴 수저통 — 검색 대표 9,900원 / 쿠팡 실판매 11,860원).
  const sellPrice = ctx.competition?.priceUsed ?? paired?.row.price ?? 0;
  const margin = paired
    ? calcMargin({
        sellPrice,
        costPrice: price,
        shippingFee: shipFee,
        shippingBearer: shipBearer,
        categoryFeeRate: DEFAULT_CATEGORY_FEE,
      })
    : null;

  // 짝이 없으면 비워 두지 않는다 — 얼마에 걸면 되는지를 낸다(대표님 지침: "추천 판매 가격").
  const hint = paired ? null : suggestedPrice(price, shipFee, shipBearer, market, minMarginRate);
  const hintMargin = hint
    ? calcMargin({
        sellPrice: hint.price,
        costPrice: price,
        shippingFee: shipFee,
        shippingBearer: shipBearer,
        categoryFeeRate: DEFAULT_CATEGORY_FEE,
      })
    : null;

  if (raw.shipFee == null) missing.push({ field: "shipFee", reason: "배송비가 매물에 없습니다 — 0으로 두고 계산했습니다" });
  if (ctx.overseasReason) missing.push({ field: "overseas", reason: ctx.overseasReason });

  const quadrant: Quadrant = origin === "overseas" ? "overseas" : paired ? "both" : "supply-only";

  const scored = gradeProduct({
    title: raw.title,
    marginRate: margin?.marginRate ?? null,
    marginAmount: margin?.margin ?? null,
    matchBasis: paired ? "title" : null,
    // 브랜드까지 맞은 짝(confidence=same)은 제목만 닮은 것보다 확실하다.
    matchConfidence: paired ? (paired.confidence === "same" ? Math.max(paired.similarity, 0.9) : paired.similarity) : null,
    supplierCount: 1 + ctx.overseas.length,
    moq: raw.moq ?? null,
    pricePosition: paired ? pricePosition(sellPrice, market) : null,
    registrationBlockers: [],
    minMarginRate,
  });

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
      url: raw.url ?? `https://domeggook.com/${raw.no}`,
    },
    competition: ctx.competition,
    sale: paired
      ? {
          source: paired.row.source,
          title: paired.row.name,
          // 마진에 쓴 값과 같은 값을 낸다 — 화면에서 둘이 어긋나면 계산이 틀려 보인다.
          price: ctx.competition?.priceUsed ?? paired.row.price,
          url: paired.row.link,
          similarity: paired.similarity,
          basis: "title",
          confidence: paired.confidence,
          via,
        }
      : null,
    suggested:
      hint && hintMargin
        ? {
            price: hint.price,
            basis: hint.basis,
            withinMarket: hint.withinMarket,
            margin: hintMargin.margin,
            marginRate: hintMargin.marginRate,
          }
        : null,
    overseas: ctx.overseas.map((o) => ({
      ...o,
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
