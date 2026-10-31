/**
 * 동일상품 실판매가 — 판매가는 규칙이 계산한다. 에이전트는 판매처만 저장한다.
 *
 * 우선순위:
 *   1. 동일상품(확정 · 사진·사양 일치)의 배송비 포함 최저가에서 설정한 만큼 내린 값
 *   2. 동일상품이 없을 때만 유사 상품 중앙값
 *   3. 그것도 없으면 최소마진가
 * 동일상품 최저가로 최소이익을 못 맞추면 가격을 낮춰 팔지 않고 탈락 사유를 낸다.
 *
 * 최소마진가 = (공급가 + 공급처 배송비 + 고객 배송비 부담 + 최소이익) / (1 − 판매수수료율)
 * 판매수수료율은 부가세를 포함한 실효 요율(카테고리 요율 × 1.1)을 넘긴다.
 */

export const SALE_BASES = ["exact", "median", "minmargin"] as const;
export type SaleBasis = (typeof SALE_BASES)[number];

export const SALE_BASIS_LABEL: Readonly<Record<SaleBasis, string>> = {
  exact: "동일상품 실판매가",
  median: "중앙값(대체)",
  minmargin: "최소마진가(대체)",
};

/** 가격에 쓰는 일치. similar 는 중앙값 대체만, excluded 는 기록만. */
export const OFFER_CONFIDENCE = ["confirmed", "photo_spec", "similar", "excluded"] as const;
export type OfferConfidence = (typeof OFFER_CONFIDENCE)[number];

export interface OfferMatch {
  model?: string | null;
  capacity?: string | null;
  quantity?: string | null;
  components?: string | null;
  options?: string | null;
}

export interface ExactOffer {
  url: string;
  seller: string;
  price: number;
  shipping: number;
  source: string;
  confidence: OfferConfidence;
  matched: OfferMatch;
  excludeReason?: string | null;
  checkedAt: string;
  /** false 면 품절 — 가격에서 뺀다. 없으면 모름이라 빼지 않는다 */
  inStock?: boolean;
  /** true 면 해외배송 — 가격에서 뺀다 */
  overseas?: boolean;
}

export interface MinMarginInput {
  supplyCost: number;
  supplierShip: number;
  customerShip: number;
  minProfitWon: number;
  /** 0 이상 1 미만. 부가세 포함 실효 수수료율 */
  feeRate: number;
}

export interface RepriceInput extends MinMarginInput {
  offers: readonly ExactOffer[];
  /** 유사 상품 합계(원). 오퍼에 similar 가 없어도 여기 있으면 중앙값에 쓴다 */
  medianSamples?: readonly number[];
  undercutWon: number;
  freshHours: number;
  now: Date;
}

export interface RepriceResult {
  basis: SaleBasis | null;
  salePrice: number | null;
  minMarginPrice: number | null;
  lowestExact: number | null;
  autoDrop: boolean;
  reason: string;
  usedExact: number;
  staleSkipped: number;
}

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const down10 = (n: number) => Math.floor(n / 10) * 10;
const up10 = (n: number) => Math.ceil(n / 10) * 10;

function finite(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n);
}

/** 최소마진가(1원 올림). 수수료율이 0~1 이 아니면 null */
export function minimumMarginPrice(input: MinMarginInput): number | null {
  const { supplyCost, supplierShip, customerShip, minProfitWon, feeRate } = input;
  if (![supplyCost, supplierShip, customerShip, minProfitWon, feeRate].every(finite)) return null;
  if (supplyCost < 0 || supplierShip < 0 || customerShip < 0 || minProfitWon < 0) return null;
  if (feeRate < 0 || feeRate >= 1) return null;
  const raw = (supplyCost + supplierShip + customerShip + minProfitWon) / (1 - feeRate);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.ceil(raw);
}

function medianOf(values: readonly number[]): number | null {
  const xs = values.filter((n) => finite(n) && n > 0).slice().sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  const value = xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
  return Math.round(value);
}

/** 확인 시각이 창 안인가. 미래 5분까지는 시계 오차로 본다 */
export function offerIsFresh(checkedAt: string, now: Date, freshHours: number): boolean {
  const t = Date.parse(checkedAt);
  if (Number.isNaN(t) || !finite(freshHours) || freshHours <= 0) return false;
  const age = now.getTime() - t;
  return age <= freshHours * 3_600_000 && age >= -5 * 60_000;
}

function priced(offer: ExactOffer): boolean {
  return finite(offer.price) && offer.price > 0 && finite(offer.shipping) && offer.shipping >= 0 && offer.inStock !== false && offer.overseas !== true;
}

export function repriceFromOffers(input: RepriceInput): RepriceResult {
  const minMarginPrice = minimumMarginPrice(input);
  const base = { minMarginPrice, lowestExact: null as number | null, usedExact: 0, staleSkipped: 0 };
  if (minMarginPrice == null) {
    return { ...base, basis: null, salePrice: null, autoDrop: false, reason: "최소마진가를 계산하지 못했습니다 — 공급가·배송비·최소이익·수수료율을 확인하십시오" };
  }
  if (!finite(input.undercutWon) || input.undercutWon < 0) {
    return { ...base, basis: null, salePrice: null, autoDrop: false, reason: "내리는 폭이 0 이상이어야 합니다" };
  }

  const exact: ExactOffer[] = [];
  let staleSkipped = 0;
  for (const offer of input.offers) {
    if (offer.confidence !== "confirmed" && offer.confidence !== "photo_spec") continue;
    if (!priced(offer)) continue;
    if (!offerIsFresh(offer.checkedAt, input.now, input.freshHours)) {
      staleSkipped += 1;
      continue;
    }
    exact.push(offer);
  }
  if (exact.length) {
    const lowest = Math.min(...exact.map((o) => o.price + o.shipping));
    const target = lowest - input.undercutWon;
    const sale = down10(target);
    const shared = { ...base, basis: "exact" as const, lowestExact: lowest, usedExact: exact.length, staleSkipped };
    if (target < minMarginPrice || sale < minMarginPrice) {
      return {
        ...shared,
        salePrice: null,
        autoDrop: true,
        reason: `동일 상품 최저 실판매가 ${won(lowest)}(배송비 포함)에서 ${won(input.undercutWon)}을 내리면 최소마진가 ${won(minMarginPrice)}보다 낮습니다. 낮춰 팔지 않고 탈락합니다.`,
      };
    }
    return {
      ...shared,
      salePrice: sale,
      autoDrop: false,
      reason: `동일상품 ${exact.length}곳 · 배송비 포함 최저 ${won(lowest)}에서 ${won(input.undercutWon)} 아래 · 판매가 ${won(sale)}`,
    };
  }

  const similar = input.offers
    .filter((o) => o.confidence === "similar" && priced(o) && offerIsFresh(o.checkedAt, input.now, input.freshHours))
    .map((o) => o.price + o.shipping);
  const median = medianOf([...similar, ...(input.medianSamples ?? [])]);
  if (median != null && median >= minMarginPrice) {
    const floored = down10(median);
    const sale = floored >= minMarginPrice ? floored : up10(minMarginPrice);
    return {
      ...base,
      basis: "median",
      salePrice: sale,
      autoDrop: false,
      staleSkipped,
      reason: `동일 상품 0건(신선하지 않은 동일상품 ${staleSkipped}건은 제외) · 유사 ${similar.length + (input.medianSamples?.length ?? 0)}건 중앙값 ${won(median)}으로 대체 · 판매가 ${won(sale)}`,
    };
  }
  const sale = up10(minMarginPrice);
  const why = median == null
    ? "동일 상품과 유사 상품 중앙값이 없습니다"
    : `유사 중앙값 ${won(median)}이 최소마진가보다 낮습니다`;
  return {
    ...base,
    basis: "minmargin",
    salePrice: sale,
    autoDrop: false,
    staleSkipped,
    reason: `${why} · 최소마진가 ${won(sale)}으로 대체`,
  };
}

const MATCH_KEYS = ["model", "capacity", "quantity", "components", "options"] as const;

function matchOf(raw: unknown): OfferMatch | null {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const out: OfferMatch = {};
  for (const key of MATCH_KEYS) {
    const v = o[key];
    if (v == null || v === "") continue;
    if (typeof v !== "string") return null;
    out[key] = v.trim().slice(0, 120);
  }
  return out;
}

/** PUT 본문의 offers. 실패하면 한 줄 사유 */
export function parseExactOffers(raw: unknown): { ok: true; offers: ExactOffer[] } | { ok: false; reason: string } {
  if (typeof raw !== "object" || raw == null || Array.isArray(raw)) return { ok: false, reason: "JSON 객체 본문이 필요합니다 — { offers: [...] }" };
  const offers = (raw as { offers?: unknown }).offers;
  if (!Array.isArray(offers)) return { ok: false, reason: "offers 배열이 필요합니다" };
  if (offers.length > 30) return { ok: false, reason: "offers 는 30개까지입니다" };
  const out: ExactOffer[] = [];
  for (let i = 0; i < offers.length; i += 1) {
    const row = offers[i];
    if (typeof row !== "object" || row == null || Array.isArray(row)) return { ok: false, reason: `offers[${i}] 가 객체가 아닙니다` };
    const o = row as Record<string, unknown>;
    const url = typeof o.url === "string" ? o.url.trim() : "";
    if (!/^https?:\/\//i.test(url) || url.length > 500) return { ok: false, reason: `offers[${i}].url 은 http(s) 주소여야 합니다` };
    const seller = typeof o.seller === "string" ? o.seller.trim() : "";
    if (!seller || [...seller].length > 80) return { ok: false, reason: `offers[${i}].seller 가 없거나 80자를 넘습니다` };
    const source = typeof o.source === "string" ? o.source.trim() : "";
    if (!source || [...source].length > 40) return { ok: false, reason: `offers[${i}].source 가 없거나 40자를 넘습니다` };
    if (typeof o.price !== "number" || !Number.isInteger(o.price) || o.price < 0) return { ok: false, reason: `offers[${i}].price 는 0 이상 정수(원)여야 합니다` };
    if (typeof o.shipping !== "number" || !Number.isInteger(o.shipping) || o.shipping < 0) return { ok: false, reason: `offers[${i}].shipping 는 0 이상 정수(원)여야 합니다` };
    if (typeof o.confidence !== "string" || !OFFER_CONFIDENCE.includes(o.confidence as OfferConfidence)) {
      return { ok: false, reason: `offers[${i}].confidence 는 confirmed · photo_spec · similar · excluded 중 하나여야 합니다` };
    }
    const confidence = o.confidence as OfferConfidence;
    const matched = matchOf(o.matched);
    if (!matched) return { ok: false, reason: `offers[${i}].matched 는 모델·용량·수량·구성·옵션 문자열만 가집니다` };
    const checkedAt = typeof o.checkedAt === "string" ? o.checkedAt.trim() : "";
    if (Number.isNaN(Date.parse(checkedAt))) return { ok: false, reason: `offers[${i}].checkedAt 은 ISO 시각이어야 합니다` };
    const excludeReason = o.excludeReason == null || o.excludeReason === "" ? null : typeof o.excludeReason === "string" ? o.excludeReason.trim().slice(0, 300) : null;
    if (o.excludeReason != null && o.excludeReason !== "" && excludeReason == null) return { ok: false, reason: `offers[${i}].excludeReason 은 문자열이어야 합니다` };
    if (confidence === "excluded" && !excludeReason) return { ok: false, reason: `offers[${i}] 를 가격에서 빼면 excludeReason 이 필요합니다` };
    if (o.inStock != null && typeof o.inStock !== "boolean") return { ok: false, reason: `offers[${i}].inStock 은 true · false 만 됩니다` };
    if (o.overseas != null && typeof o.overseas !== "boolean") return { ok: false, reason: `offers[${i}].overseas 는 true · false 만 됩니다` };
    out.push({
      url,
      seller,
      price: o.price,
      shipping: o.shipping,
      source,
      confidence,
      matched,
      excludeReason,
      checkedAt: new Date(checkedAt).toISOString(),
      ...(typeof o.inStock === "boolean" ? { inStock: o.inStock } : {}),
      ...(typeof o.overseas === "boolean" ? { overseas: o.overseas } : {}),
    });
  }
  return { ok: true, offers: out };
}
