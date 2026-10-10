import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env } from "./env.ts";
import { dataPath } from "./paths.ts";
import type { MarketSource } from "./marketSources.ts";
import { classifyShopChannel, type ShopChannel } from "./priceCompare.ts";
import { pickMarketLink } from "./marketLinks.ts";

const BRIGHTDATA_ENDPOINT = "https://api.brightdata.com/request";
const SERPAPI_ENDPOINT = "https://serpapi.com/search.json";
const DANAWA_SEARCH_ENDPOINT = "https://search.danawa.com/dsearch.php";
const DANAWA_ROBOTS_URL = "https://search.danawa.com/robots.txt";
/**
 * 월 요청 상한 — **Bright Data 무료 한도와 같은 숫자다. 함부로 올리면 유료 구간으로 넘어간다.**
 *
 * 근거(1차 문서, docs.brightdata.com/general/account/billing-and-pricing/free-tier, 2026-09-03):
 *   · 신규 계정에 **매월 5,000 크레딧** 자동 지급 — 카드 등록·프로모코드·약정 없음
 *   · SERP API 는 **요청 1건 = 1 크레딧**
 *   · 선불 지갑 모델이라 크레딧이 떨어지면 **오류로 멈추지 청구되지 않는다**
 *   · 매월 1일 갱신 (아래 장부도 달(YYYY-MM) 단위로 센다 — 갱신 주기가 맞다)
 *
 * 즉 이 상한이 곧 "무료로만 쓴다"는 보증이다. 올리려면 대표님이 지갑에 돈을 넣기로
 * 결정한 뒤여야 한다.
 */
const BRIGHTDATA_PILOT_LIMIT = 5_000;
const MIN_MARKET_SAMPLES = 3;
/**
 * **특정 상품**을 찾을 때의 최소 표본. 1건이면 충분하다 — 그게 그 상품이면 끝이다.
 * 시세 분포(MIN_MARKET_SAMPLES=3)와 목적이 다르다.
 */
export const PRODUCT_MIN_SAMPLES = 1;
const DANAWA_MIN_CRAWL_DELAY_MS = 10_000;
const REQUEST_TIMEOUT_MS = 25_000;
/**
 * Bright Data 는 **560KB 짜리 네이버 페이지를 대신 받아서** 넘겨준다 — API 응답 한 건이 아니다.
 * 🔴 25초로는 간헐적으로 끊긴다(실측 2026-09-03: 같은 키워드가 어떤 실행엔 성공, 어떤 실행엔
 *    "operation was aborted due to timeout" 으로 다나와 폴백). 폴백 자체는 안전하지만
 *    **데이터 품질이 실행마다 달라진다** — 리뷰가 오다 말다 하면 시세 판단이 흔들린다.
 */
const BRIGHTDATA_TIMEOUT_MS = 60_000;
const HONEST_USER_AGENT = "KaibraAI/0.1 (+local-market-research)";

export type MarketResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number | null; reason: string; terminal?: boolean };

export interface ShopItem {
  title: string;
  link: string;
  image: string;
  lowestPrice: number;
  mallName: string;
  productId: string;
  /** 네이버 상품 링크/응답이 실제로 준 쇼핑 카테고리 cid. 미수집은 null. */
  categoryCid?: string | null;
  /** 네이버가 실제로 준 카테고리 경로. 미제공 공급자는 null — seed/category 추정값으로 채우지 않는다. */
  categoryPath?: string | null;
  channel?: ShopChannel;
  /** 공급자가 줄 때만 채운다. 미수집은 0이 아니라 NULL(모름) — 신규 상품(리뷰 0)과 다른 정보다. */
  reviewCount?: number | null;
  /**
   * 별점(5점 만점). 🔴 **이번 세션에서 "어느 소스에서도 못 구한다"고 실측한 품질 신호가 이것이다**
   * (2026-09-03: 다나와 상품페이지에 별점 마크업 없음 · Exa 구조화 추출 칼꽂이 11건 중 0건 ·
   * 보냉가방 19건 중 1건). SerpApi 네이버 shopping_results 는 rating·reviews 를 준다
   * (1차 문서 serpapi.com/naver-shopping-results 확인).
   * 대표님 지시(2026-09-03): "무조건 싸다고 좋은게 아니라 후기나 품질도 봐야해."
   */
  rating?: number | null;
  /** 배송비. free_shipping 이면 0. 모르면 null — 0(무료)과 구별한다. */
  shippingFee?: number | null;
}

export interface ProviderAttempt {
  source: MarketSource;
  outcome: "success" | "failed" | "skipped";
  sampleN: number;
  status: number | null;
  reason?: string;
}

export interface ShopSearchData {
  total: number;
  /** 플랫폼이 보고한 검색결과 총수(등록 상품수). 표본 수(total)와 다르다. 미제공이면 null. */
  platformTotal: number | null;
  items: ShopItem[];
  source: MarketSource;
  attempts: ProviderAttempt[];
}

interface ProviderData {
  total: number;
  platformTotal?: number | null;
  items: ShopItem[];
}

export interface MarketProvider {
  source: MarketSource;
  configured: boolean;
  skipReason?: string;
  run: () => Promise<MarketResult<ProviderData>>;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parsePrice(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : 0;
  // 원화 가격 칸만 읽는다. 할인율/개월수/외화의 첫 숫자를 원화 판매가로 취급하지 않는다.
  const raw = String(value ?? "").trim();
  if (/%|할부|개월|USD|US\$|CNY|JPY|EUR|[$¥€]/i.test(raw)) return 0;
  // 옵션별 가격 범위는 선택된 SKU의 단일 가격이 아니다. 최솟값을 확정 가격으로 축소하지 않는다.
  const token = /^(?:KRW\s*|₩\s*)?(-?\d[\d,]*(?:\.\d+)?)\s*(?:원)?$/i.exec(raw)?.[1];
  const parsed = Number((token ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function cleanText(value: unknown): string {
  return decodeHtml(String(value ?? ""))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 배송비 한 값만 읽는다. 최소 주문액·조건부 무료·지역 추가비를 배송비 숫자로 오인하지 않는다. */
function parseMarketShipping(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const raw = cleanText(value).replace(/^\(|\)$/g, "").trim().replace(/^배송비\s*:?\s*/, "");
  if (/^(?:무료(?:배송)?|무배)$/.test(raw)) return 0;
  if (!/^(?:₩\s*|KRW\s*)?\d[\d,]*\s*원?$/i.test(raw)) return null;
  return parsePrice(raw);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nestedString(value: unknown, ...keys: string[]): string {
  let current: unknown = value;
  for (const key of keys) current = record(current)?.[key];
  return typeof current === "string" ? current : "";
}

function naverCategoryCid(value: Record<string, unknown>, link: string): string | null {
  const direct = [value.category4Id, value.category3Id, value.categoryId, value.catId, value.cat_id]
    .map((candidate) => String(candidate ?? "").trim())
    .find((candidate) => /^\d{5,12}$/.test(candidate));
  if (direct) return direct;
  const raw = link.replace(/&amp;/g, "&");
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // 이 링크에 잘못된 % 인코딩이 있다(URIError) — 이 후보만 디코드 없이 원문에서 cat_id 를 찾는다(cat_id 값은 숫자라 인코딩과 무관).
    decoded = raw;
  }
  return /(?:[?&])cat_id=(\d{5,12})/i.exec(decoded)?.[1] ?? null;
}

function stableProductId(item: Pick<ShopItem, "title" | "link" | "lowestPrice">): string {
  const fromLink = /(?:nv_mid|pcode|productId)=([0-9A-Za-z_-]+)/i.exec(item.link)?.[1];
  if (fromLink) return fromLink;
  return crypto
    .createHash("sha256")
    .update(`${item.title}\n${item.link}\n${item.lowestPrice}`)
    .digest("hex")
    .slice(0, 20);
}

function uniqueItems(items: ShopItem[], limit: number): ShopItem[] {
  const seen = new Set<string>();
  const out: ShopItem[] = [];
  for (const raw of items) {
    const item = {
      ...raw,
      title: cleanText(raw.title),
      lowestPrice: parsePrice(raw.lowestPrice),
      channel: raw.channel ?? classifyShopChannel(raw),
    };
    if (!item.title || item.lowestPrice <= 0) continue;
    item.productId ||= stableProductId(item);
    const key = item.productId || `${item.title}\u0000${item.lowestPrice}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizeJavascriptJson(raw: string): string {
  let out = "";
  let index = 0;
  let quote = "";
  let escaped = false;
  while (index < raw.length) {
    const char = raw[index];
    if (quote) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      index += 1;
      continue;
    }
    if (char === '"') {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    // 🔴 `new Date("2026-09-03T…")` — **실호출로 잡은 진짜 원인이다.**
    //    실측(2026-09-03, Bright Data 첫 호출): 네이버 _INITIAL_STATE 블록에 8회 나왔고
    //    JSON.parse 가 통째로 실패해 **네이버 공급자가 아예 무용지물**이었다.
    //    사다리는 "가격 표본 0건"이라고만 말해서 원인이 안 보였다.
    //    값은 버리지 않는다 — 괄호 안(문자열 또는 숫자)이 그대로 유효한 JSON 이다.
    if (raw.startsWith("new Date(", index) && !/[A-Za-z0-9_$]/.test(raw[index - 1] ?? "")) {
      const argStart = index + "new Date(".length;
      let cursor = argStart;
      let argQuote = "";
      let argEscaped = false;
      while (cursor < raw.length) {
        const c = raw[cursor];
        if (argQuote) {
          if (argEscaped) argEscaped = false;
          else if (c === "\\") argEscaped = true;
          else if (c === argQuote) argQuote = "";
        } else if (c === '"' || c === "'") argQuote = c;
        else if (c === ")") break;
        cursor += 1;
      }
      const arg = raw.slice(argStart, cursor).trim();
      out += arg.length ? arg : "null";
      index = cursor + 1;
      continue;
    }
    // JS 에만 있는 나머지 리터럴. 값을 못 살리므로 null 로 둔다 — 파싱 전체를 죽이는 것보다 낫다.
    // (실측에선 0회였지만 undefined·new Date 와 같은 클래스라 함께 막는다.)
    const literal = ["undefined", "NaN", "-Infinity", "Infinity"].find(
      (word) =>
        raw.startsWith(word, index) &&
        !/[A-Za-z0-9_$]/.test(raw[index - 1] ?? "") &&
        !/[A-Za-z0-9_$]/.test(raw[index + word.length] ?? ""),
    );
    if (literal) {
      out += "null";
      index += literal.length;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * `…marker={…}` 형태의 JS 객체를 모두 뽑는다.
 *
 * 🔴 **하나만 뽑으면 안 된다.** 실측(2026-09-03, Bright Data 실호출): 네이버 검색 페이지에
 *    `_INITIAL_STATE` 가 **두 번** 나온다 — `newshopping["shopping"]`(광고 카드 8건)과
 *    `newshopping["nstore"]`(스토어 상품 4건). 첫 것만 읽으면 4건을 통째로 놓치고,
 *    **별점·리뷰가 있는 쪽이 하필 두 번째**다.
 */
function assignedObjects(html: string, marker: string): unknown[] {
  const out: unknown[] = [];
  let from = 0;
  for (;;) {
    const at = html.indexOf(marker, from);
    if (at < 0) break;
    from = at + marker.length;
    const one = assignedObject(html.slice(at), marker);
    if (one) out.push(one);
  }
  return out;
}

function assignedObject(html: string, marker: string): unknown | null {
  const markerAt = html.indexOf(marker);
  if (markerAt < 0) return null;
  const start = html.indexOf("{", markerAt + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) {
      try {
        return JSON.parse(sanitizeJavascriptJson(html.slice(start, index + 1)));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function normalizeNaverProduct(value: Record<string, unknown>): ShopItem | null {
  const title = cleanText(value.productName ?? value.title);
  const currency = String(value.currency ?? value.currencyCode ?? "").trim().toUpperCase();
  if (currency && !["KRW", "원", "₩"].includes(currency)) return null;
  const lowestPrice = [
    // 쿠폰 적용 대상·옵션이 확인되지 않은 coupon_price/couponDiscountedPrice는 일반 판매가가 아니다.
    // 현재 응답의 일반 판매가를 사용한다. 쿠폰가만 있으면 확정 가격 표본에서 제외한다.
    value.discountedSalePrice,
    value.discountedKRWSalePrice,
    value.salePrice,
    value.price,
  ]
    .map(parsePrice)
    .find((price) => price > 0) ?? 0;
  if (!title || lowestPrice <= 0) return null;
  // 응답이 준 주소 후보(판매몰 주소 → 상품 주소 → 클릭 주소 → 기타 순).
  const linkCandidates = [
    typeof value.mallProductUrl === "string" ? value.mallProductUrl : "",
    nestedString(value.productUrl, "pcUrl"),
    nestedString(value.productClickUrl, "pcUrl"),
    typeof value.link === "string" ? value.link : "",
    typeof value.url === "string" ? value.url : "",
  ];
  // 후보 전부를 이은 원문 — 카테고리 cid(cr3 중계 주소의 cat_id)·상품번호(nv_mid)·판매처 추정에만 쓴다. 저장·표시하지 않는다.
  const rawLink = linkCandidates.filter(Boolean).join("\n");
  // 🔴 저장·표시 링크 = 판매몰 실제 상품 주소 우선 · 광고(ader)·중계(cr3) 주소는 버리고 없으면 상품명 검색 주소(lib/marketLinks.ts).
  //    예전 순서(productClickUrl → productUrl → mallProductUrl)는 광고 클릭 주소를 먼저 잡아 74%가 열리지 않는 링크였다.
  const link = pickMarketLink(linkCandidates, title)?.url ?? "";
  const images = Array.isArray(value.images) ? value.images : [];
  const image =
    nestedString(images[0], "imageUrl") ||
    String(value.thumbnail ?? value.image ?? value.imageUrl ?? "");
  // 상품번호가 필드에 없으면 응답 원래 주소(중계 주소의 nv_mid)에서 읽는다 — 저장 링크는 더 이상 그 주소가 아니다.
  const productId =
    String(value.nvMid ?? value.productId ?? value.product_id ?? "") ||
    (/[?&]nv_mid=([0-9A-Za-z_-]+)/i.exec(rawLink)?.[1] ?? "");
  const categoryParts=[value.category1Name,value.category2Name,value.category3Name,value.category4Name].map(cleanText).filter(Boolean);
  const categoryPath=categoryParts.length?categoryParts.join(" / "):typeof value.category==="string"&&cleanText(value.category)?cleanText(value.category):null;
  const categoryCid=naverCategoryCid(value,rawLink);
  // 🔴 `??` 를 쓰면 안 된다. nestedString 은 못 찾을 때 **빈 문자열**을 주는데 그건 nullish 가
  //    아니라서 체인이 거기서 끊긴다 — 그래서 SerpApi 의 `stores`(판매처명)가 한 번도
  //    읽히지 않았다(실측 2026-09-03: mallName 이 항상 ""). 빈 값은 건너뛰어야 한다.
  const mallName = cleanText(
    [
      value.mallName,
      nestedString(value.channel, "channelName"),
      value.stores,
      value.seller,
      value.source,
    ]
      .map((c) => (typeof c === "string" ? c.trim() : c))
      .find((c) => c != null && c !== ""),
  );
  const channelHint = [rawLink, link, String(value.mallProductUrl ?? ""), mallName].filter(Boolean).join("\n");
  const inferredChannel = classifyShopChannel({ mallName, link: channelHint });
  const num = (...candidates: unknown[]): number | null =>
    candidates
      .map((c) => {
        const n = typeof c === "number" ? c : typeof c === "string" && /^\s*\d[\d,]*(?:\.\d+)?\s*$/.test(c) ? Number(c.replace(/,/g, "")) : NaN;
        return Number.isFinite(n) && n >= 0 ? n : null;
      })
      .find((c) => c != null) ?? null;

  // 🔴 SerpApi 는 `reviews`·`rating` 이라 부른다. reviewCount 계열만 보면 **리뷰 수가 통째로 버려진다**
  //    (1차 문서 serpapi.com/naver-shopping-results). 네이버 내부 JSON 은 reviewCount 계열을 쓰므로
  //    양쪽 이름을 다 받는다.
  const reviewCount = num(
    value.totalReviewCount, // 실호출 확정 — 네이버 검색 HTML
    value.reviewCount,
    value.reviewTotal,
    value.ratingReviewCount,
    value.reviews, // SerpApi
  );
  /**
   * 🔴 **실호출로 확정한 이름이다**(2026-09-03, Bright Data → 네이버 검색 HTML).
   *    `newshopping["nstore"]._INITIAL_STATE.initProps.products[]` 최상위에 평면으로 있다:
   *      averageReviewScore: 4.55 · totalReviewCount: 11
   *    (같은 값이 nStoreExtraInfo.averageReviewScore6Month 로도 중첩돼 있지만 평면 쪽이 정본이다)
   *
   * 🔴 앞선 커밋에서 나는 이 이름을 "추측"으로 보고 지운 뒤 `score` 를 넣었다 — **틀렸다.**
   *    수집기(rust/crawler/src/naver.rs:91, 옛 Python naver_shop.py:74)의 `score` 는 shopping.naver.com **JSON API** 의
   *    필드이고, 검색 페이지 HTML 은 이름이 다르다. 같은 "네이버"라도 경로가 다르면 계약이 다르다.
   *    `score` 는 그 경로를 위해 남겨 두되 순서는 실측된 이름이 앞선다.
   *    `rating` 은 SerpApi 이름이다(1차 문서 serpapi.com/naver-shopping-results).
   */
  const rawRating = num(value.averageReviewScore, value.rating, value.score);
  // 5점 만점 밖의 값은 다른 척도(100점 등)라 그대로 못 쓴다 — 지어내느니 모른다고 한다.
  const rating = rawRating != null && rawRating > 0 && rawRating <= 5 ? rawRating : null;
  /**
   * 배송비. 🔴 네이버 검색 HTML 에서는 **중첩**돼 있다(실호출 확정 2026-09-03):
   *   productDeliveryInfo: { deliveryFee: 3500, deliveryFeeTypes: ["PAID"] }
   * 평면 `deliveryFee` 만 보면 0% 로 잡힌다 — 실제로 그랬다.
   * FREE 면 값이 없을 수 있으므로 타입을 먼저 본다. free_shipping·shipping 은 SerpApi 이름이다.
   */
  const delivery = record(value.productDeliveryInfo);
  const feeTypes = Array.isArray(delivery?.deliveryFeeTypes) ? delivery.deliveryFeeTypes : [];
  const shippingFee =
    value.free_shipping === true || feeTypes.includes("FREE")
      ? 0
      : [delivery?.deliveryFee, value.shipping, value.deliveryFee].map(parseMarketShipping).find((fee) => fee !== null) ?? null;

  return {
    title,
    link,
    image,
    lowestPrice,
    mallName,
    productId,
    categoryPath,
    categoryCid,
    // 이 파서는 네이버 공급자 응답만 받는다. 링크 근거가 없을 때도 출처는 네이버다.
    channel: inferredChannel === "other" ? "naver" : inferredChannel,
    reviewCount,
    rating,
    shippingFee,
  };
}

function collectNaverProducts(root: unknown): ShopItem[] {
  const out: ShopItem[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const object = record(value);
    if (!object) return;
    if (typeof object.productName === "string") {
      const item = normalizeNaverProduct(object);
      if (item) out.push(item);
    }
    const shopping = object.shopping_results;
    if (Array.isArray(shopping)) {
      for (const entry of shopping) {
        const item = record(entry) ? normalizeNaverProduct(record(entry)!) : null;
        if (item) out.push(item);
      }
    }
    Object.values(object).forEach(visit);
  };
  visit(root);
  return out;
}

/** Bright Data의 raw 네이버 SERP 또는 JSON 응답을 같은 상품 계약으로 정규화한다. */
export function parseBrightDataResponse(raw: string, limit = 40): ShopItem[] {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* raw HTML */
  }
  if (typeof parsed === "string") return parseBrightDataResponse(parsed, limit);
  if (parsed) {
    const parsedItems = uniqueItems(collectNaverProducts(parsed), limit);
    if (parsedItems.length) return parsedItems;
    const body = record(parsed)?.body;
    if (typeof body === "string") return parseBrightDataResponse(body, limit);
  }
  return uniqueItems(
    assignedObjects(raw, "._INITIAL_STATE=").flatMap((block) => collectNaverProducts(block)),
    limit,
  );
}

/** SerpApi Naver API의 shopping_results만 받아 광고·일반 상품을 같은 형태로 만든다. */
export function parseSerpApiResponse(payload: unknown, limit = 40): ShopItem[] {
  const shopping = record(payload)?.shopping_results;
  if (!Array.isArray(shopping)) return [];
  return uniqueItems(
    shopping.map((entry) => normalizeNaverProduct(record(entry) ?? {})).filter(Boolean) as ShopItem[],
    limit,
  );
}

/** CSS 클래스 문자열 전체가 바뀌어도 productItem 경계·상품번호·최저가 필드로 읽는다. */
export function parseDanawaHtml(html: string, limit = 40): ShopItem[] {
  const starts = [...html.matchAll(/<li\b[^>]*\bid=["']productItem(\d+)["'][^>]*>/gi)];
  const items: ShopItem[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const match = starts[index];
    const block = html.slice(match.index, starts[index + 1]?.index ?? html.length);
    const productId = match[1];
    const nameBlock = /<p\b[^>]*class=["'][^"']*\bprod_name\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] ?? "";
    const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(nameBlock);
    const title = cleanText(anchor?.[2]);
    const href = /\bhref=["']([^"']+)["']/i.exec(anchor?.[1] ?? "")?.[1] ?? "";
    const hiddenPrice = new RegExp(`id=["']min_price_${productId}["'][^>]*value=["']([0-9,]+)["']`, "i").exec(block)?.[1];
    const visiblePrice = /<p\b[^>]*class=["'][^"']*\bprice_sect\b[^"']*["'][^>]*>[\s\S]*?<strong[^>]*>([0-9,]+)<\/strong>/i.exec(block)?.[1];
    const image = /<img\b[^>]*(?:data-original|src)=["']([^"']+)["']/i.exec(block)?.[1] ?? "";
    const hiddenCategory = new RegExp(`id=["']productItem_categoryInfo_${productId}["'][^>]*value=["']([^"']+)["']`,"i").exec(block)?.[1] ?? "";
    const locationHtml = /<dl\b[^>]*class=["'][^"']*\bprod_category_location\b[^"']*["'][^>]*>[\s\S]*?<dd[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i.exec(block)?.[1] ?? "";
    const hiddenParts=decodeHtml(hiddenCategory).split("_").map(cleanText).filter(Boolean);
    const location=cleanText(locationHtml).replace(/\s*>\s*/g," / ");
    const categoryPath=[...hiddenParts,location].filter(Boolean).join(" / ") || null;
    const rawRating=Number(/class=["'][^"']*text__score[^"']*["'][^>]*>\s*([0-9.]+)/i.exec(block)?.[1] ?? NaN);
    const reviewToken=/class=["'][^"']*text__number[^"']*["'][^>]*>\s*([0-9,]+)/i.exec(block)?.[1];
    const reviewCount=reviewToken?Number(reviewToken.replace(/,/g,"")):null;
    const rating=Number.isFinite(rawRating)&&rawRating>0&&rawRating<=5?rawRating:null;
    items.push({
      title,
      link: decodeHtml(href),
      image: decodeHtml(image),
      lowestPrice: parsePrice(hiddenPrice ?? visiblePrice),
      mallName: "다나와 가격비교",
      productId,
      categoryPath,
      reviewCount:Number.isFinite(reviewCount)?reviewCount:null,
      rating,
    });
  }
  return uniqueItems(items, limit);
}

export interface RobotsPolicy {
  allowed: boolean;
  crawlDelayMs: number;
}

export function parseRobotsPolicy(text: string, pathname: string): RobotsPolicy {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim());
  let inWildcard = false;
  const rules: { allow: boolean; path: string }[] = [];
  let crawlDelayMs = DANAWA_MIN_CRAWL_DELAY_MS;
  for (const line of lines) {
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      inWildcard = value === "*";
      continue;
    }
    if (!inWildcard) continue;
    if ((key === "allow" || key === "disallow") && value) {
      rules.push({ allow: key === "allow", path: value });
    } else if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        crawlDelayMs = Math.max(crawlDelayMs, Math.ceil(seconds * 1_000));
      }
    }
  }
  const matched = rules
    .filter((rule) => pathname.startsWith(rule.path))
    .sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0];
  return { allowed: matched?.allow ?? !matched, crawlDelayMs };
}

export class CrawlThrottle {
  private nextAt = 0;
  private queue: Promise<void> = Promise.resolve();
  private intervalMs: number;
  private readonly now: () => number;
  private readonly delay: (milliseconds: number) => Promise<void>;

  constructor(
    intervalMs: number,
    now: () => number = Date.now,
    delay: (milliseconds: number) => Promise<void> =
      (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {
    this.intervalMs = intervalMs;
    this.now = now;
    this.delay = delay;
  }

  setMinimumInterval(intervalMs: number) {
    this.intervalMs = Math.max(this.intervalMs, intervalMs);
  }

  schedule<T>(run: () => Promise<T>): Promise<T> {
    const scheduled = this.queue.then(async () => {
      const wait = Math.max(0, this.nextAt - this.now());
      if (wait > 0) await this.delay(wait);
      this.nextAt = this.now() + this.intervalMs;
      return run();
    });
    this.queue = scheduled.then(() => undefined, () => undefined);
    return scheduled;
  }
}

interface PilotUsageFile {
  brightDataRequests: Record<string, number>;
}

export class BrightDataPilotBudget {
  private readonly filename: string;
  private readonly limit: number;
  private readonly now: () => Date;

  constructor(
    filename = dataPath("market-provider-usage.json"),
    limit = BRIGHTDATA_PILOT_LIMIT,
    now: () => Date = () => new Date(),
  ) {
    this.filename = filename;
    this.limit = limit;
    this.now = now;
  }

  reserve(): { ok: boolean; used: number; remaining: number; reason?: string } {
    const month = this.now().toISOString().slice(0, 7);
    let usage: PilotUsageFile = { brightDataRequests: {} };
    try {
      if (fs.existsSync(this.filename)) {
        const parsed = JSON.parse(fs.readFileSync(this.filename, "utf-8")) as Partial<PilotUsageFile>;
        if (!parsed.brightDataRequests || typeof parsed.brightDataRequests !== "object") {
          throw new Error("brightDataRequests 필드가 없습니다");
        }
        usage = { brightDataRequests: { ...parsed.brightDataRequests } };
      }
    } catch (error) {
      return {
        ok: false,
        used: this.limit,
        remaining: 0,
        reason: `파일럿 사용량 파일 손상 — ${reasonOf(error)}`,
      };
    }
    const used = Number(usage.brightDataRequests[month]) || 0;
    if (used >= this.limit) {
      return { ok: false, used, remaining: 0, reason: `월 ${this.limit.toLocaleString()} credits 로컬 상한 도달` };
    }
    usage.brightDataRequests[month] = used + 1;
    try {
      fs.mkdirSync(path.dirname(this.filename), { recursive: true });
      const temp = `${this.filename}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(usage, null, 2)}\n`, "utf-8");
      fs.renameSync(temp, this.filename);
    } catch (error) {
      return { ok: false, used, remaining: this.limit - used, reason: `파일럿 사용량 저장 실패 — ${reasonOf(error)}` };
    }
    return { ok: true, used: used + 1, remaining: this.limit - used - 1 };
  }

  /**
   * 이번 달 사용량을 **소모 없이** 읽는다. 화면·프로브가 남은 무료 크레딧을 보여줄 때 쓴다.
   * 🔴 reserve() 를 대신 부르면 보기만 해도 1건이 깎인다.
   */
  peek(): { used: number; remaining: number; limit: number } {
    const month = this.now().toISOString().slice(0, 7);
    let used = 0;
    try {
      if (fs.existsSync(this.filename)) {
        const parsed = JSON.parse(fs.readFileSync(this.filename, "utf-8")) as Partial<PilotUsageFile>;
        used = Number(parsed.brightDataRequests?.[month]) || 0;
      }
    } catch {
      // 장부를 못 읽는 것은 "안 썼다"가 아니다 — reserve() 가 그때 막는다. 여기선 모름을 0으로 둔다.
      used = 0;
    }
    return { used, remaining: Math.max(0, this.limit - used), limit: this.limit };
  }
}

/**
 * Bright Data 무료 크레딧을 **이달 남은 날수로 나눈 하루 몫**. 배치가 이 안에서만 쓰면 월 5,000 을 넘지 않는다.
 *
 * 🔴 왜 필요한가: 시세·대조 배치를 매일 다시 켜면서(2026-09-05) 하루 300건씩 쓰면 16일 만에 무료 한도가
 *    끝나고 나머지 보름은 다나와(10초 간격)로만 돈다. 남은 크레딧을 날수로 나눠 배분하면 월말까지 고르게 간다.
 *    설정이 없으면 0 — 호출부가 다나와 폴백 상한을 따로 둔다.
 */
export function brightDataAllowance(now = new Date()): { configured: boolean; remaining: number; perDay: number; daysLeft: number } {
  const settings = env();
  const configured = Boolean(settings.BRIGHTDATA_API_KEY && settings.BRIGHTDATA_SERP_ZONE);
  const { remaining } = new BrightDataPilotBudget(undefined, undefined, () => now).peek();
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(1, lastDay - now.getDate() + 1);
  return { configured, remaining, perDay: configured ? Math.floor(remaining / daysLeft) : 0, daysLeft };
}

export async function runMarketProviderWaterfall(
  providers: MarketProvider[],
  minimumSamples = MIN_MARKET_SAMPLES,
): Promise<MarketResult<ShopSearchData>> {
  const attempts: ProviderAttempt[] = [];
  let lastStatus: number | null = null;
  let terminal = false;
  for (const provider of providers) {
    if (!provider.configured) {
      attempts.push({ source: provider.source, outcome: "skipped", sampleN: 0, status: null, reason: provider.skipReason ?? "설정 미입력" });
      continue;
    }
    const result = await provider.run();
    if (!result.ok) {
      lastStatus = result.status ?? lastStatus;
      terminal = Boolean(result.terminal);
      attempts.push({ source: provider.source, outcome: "failed", sampleN: 0, status: result.status, reason: result.reason });
      continue;
    }
    const items = result.data.items.filter((item) => item.lowestPrice > 0);
    if (items.length < minimumSamples) {
      attempts.push({ source: provider.source, outcome: "failed", sampleN: items.length, status: null, reason: `가격 표본 ${items.length}건 (최소 ${minimumSamples}건)` });
      terminal = false;
      continue;
    }
    attempts.push({ source: provider.source, outcome: "success", sampleN: items.length, status: null });
    return {
      ok: true,
      data: {
        total: result.data.total || items.length,
        platformTotal: result.data.platformTotal ?? null,
        items,
        source: provider.source,
        attempts,
      },
    };
  }
  const summary = attempts.map((attempt) => `${attempt.source}: ${attempt.reason ?? attempt.outcome}`).join(" | ");
  return { ok: false, status: lastStatus, terminal, reason: `모든 시장가 공급자 실패 — ${summary}` };
}

const danawaThrottle = new CrawlThrottle(DANAWA_MIN_CRAWL_DELAY_MS);
const danawaCategoryCache = new Map<string,string|null>();
let danawaRobots: Promise<MarketResult<RobotsPolicy>> | null = null;

async function fetchDanawaRobots(fetchImpl: typeof fetch): Promise<MarketResult<RobotsPolicy>> {
  if (!danawaRobots) {
    danawaRobots = (async () => {
      try {
        const response = await fetchImpl(DANAWA_ROBOTS_URL, {
          headers: { "User-Agent": HONEST_USER_AGENT },
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const text = await response.text();
        if (!response.ok) return { ok: false, status: response.status, reason: `robots.txt 조회 실패 (${response.status})`, terminal: true };
        const policy = parseRobotsPolicy(text, "/dsearch.php");
        if (!policy.allowed) return { ok: false, status: null, reason: "robots.txt가 /dsearch.php 수집을 허용하지 않습니다", terminal: true };
        danawaThrottle.setMinimumInterval(policy.crawlDelayMs);
        return { ok: true, data: policy };
      } catch (error) {
        danawaRobots = null;
        return { ok: false, status: null, reason: `robots.txt 확인 실패 — ${reasonOf(error)}`, terminal: true };
      }
    })();
  }
  return danawaRobots;
}

async function brightDataSearch(query: string, limit: number, fetchImpl: typeof fetch): Promise<MarketResult<ProviderData>> {
  const settings = env();
  const budget = new BrightDataPilotBudget().reserve();
  if (!budget.ok) return { ok: false, status: null, reason: budget.reason ?? "Bright Data 파일럿 상한 도달" };
  const target = new URL("https://search.naver.com/search.naver");
  target.searchParams.set("where", "nexearch");
  target.searchParams.set("query", query);
  try {
    const response = await fetchImpl(BRIGHTDATA_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.BRIGHTDATA_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ zone: settings.BRIGHTDATA_SERP_ZONE, url: target.toString(), format: "raw" }),
      cache: "no-store",
      signal: AbortSignal.timeout(BRIGHTDATA_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      const detail = response.headers.get("x-brd-error") || text.slice(0, 240);
      return { ok: false, status: response.status, reason: `Bright Data ${response.status} — ${cleanText(detail)}` };
    }
    const items = parseBrightDataResponse(text, limit);
    return { ok: true, data: { total: items.length, platformTotal: null, items } };
  } catch (error) {
    return { ok: false, status: null, reason: `Bright Data 요청 실패 — ${reasonOf(error)}` };
  }
}

async function serpApiSearch(query: string, limit: number, fetchImpl: typeof fetch): Promise<MarketResult<ProviderData>> {
  const url = new URL(SERPAPI_ENDPOINT);
  url.searchParams.set("engine", "naver");
  url.searchParams.set("query", query);
  url.searchParams.set("api_key", env().SERPAPI_API_KEY);
  try {
    const response = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const detail = cleanText(record(payload)?.error ?? text.slice(0, 240));
      return { ok: false, status: response.status, reason: `SerpApi ${response.status} — ${detail}` };
    }
    const apiError = cleanText(record(payload)?.error);
    if (apiError) return { ok: false, status: null, reason: `SerpApi — ${apiError}` };
    const items = parseSerpApiResponse(payload, limit);
    // SerpApi가 보고하는 플랫폼 총결과수 — 표본 수와 다른 '등록 상품수' 근거다.
    const searchInformation = record(record(payload)?.search_information);
    const rawTotal = searchInformation?.total_results ?? record(payload)?.shopping_total;
    const platformTotal =
      typeof rawTotal === "number" && Number.isFinite(rawTotal) && rawTotal > 0 ? Math.round(rawTotal) : null;
    return { ok: true, data: { total: items.length, platformTotal, items } };
  } catch (error) {
    return { ok: false, status: null, reason: `SerpApi 요청 실패 — ${reasonOf(error)}` };
  }
}

async function danawaSearch(query: string, limit: number, fetchImpl: typeof fetch): Promise<MarketResult<ProviderData>> {
  const robots = await fetchDanawaRobots(fetchImpl);
  if (!robots.ok) return robots;
  const url = new URL(DANAWA_SEARCH_ENDPOINT);
  url.searchParams.set("query", query);
  return danawaThrottle.schedule(async () => {
    try {
      const response = await fetchImpl(url, {
        headers: {
          "User-Agent": HONEST_USER_AGENT,
          "Accept-Language": "ko-KR,ko;q=0.9",
          Accept: "text/html,application/xhtml+xml",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const html = await response.text();
      if (!response.ok) return { ok: false, status: response.status, reason: `다나와 조회 실패 (${response.status})`, terminal: response.status === 403 };
      const items = parseDanawaHtml(html, limit);
      return { ok: true, data: { total: items.length, platformTotal: null, items } };
    } catch (error) {
      return { ok: false, status: null, reason: `다나와 요청 실패 — ${reasonOf(error)}` };
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────
// 상품 단위 판매처 목록 — "구글 쇼핑탭"에 해당하는 자리
// ─────────────────────────────────────────────────────────────────────────

export interface MallOffer {
  /** 판매처 이름 — 데몬하우스·11번가 등 */
  mall: string;
  price: number;
  /** 배송비. 무료면 0, 표기가 없으면 null(모름) */
  shippingFee: number | null;
  /** 그 판매처가 붙인 상품명 — 같은 상품인지 눈으로 확인할 수 있게 */
  title: string | null;
}

export interface ProductOffers {
  pcode: string;
  /**
   * 상품 대표 이미지.
   *
   * 🔴 검색 결과에는 없다 — 다나와 검색은 `noImg_160.gif` 자리표시자를 준다(실측 2026-09-02).
   *    **상품 페이지**에는 실사진이 있고(`img.danuri.io/catalog-image/...`), 판매처 목록을
   *    가져오려고 어차피 그 페이지를 부르므로 추가 비용 없이 함께 뽑는다.
   *    도매꾹은 thumbOriginal 을 주므로 이걸로 **두 상품을 눈으로 대조**할 수 있게 된다 —
   *    제목 유사도 0.46 짜리 짝이 같은 물건인지 사람이 1초에 판별한다.
   */
  image: string | null;
  offers: MallOffer[];
  /** 배송비까지 확인된 판매처의 실부담 최저가. 배송비 미상 오퍼를 무료로 간주하지 않는다. */
  lowestTotal: number | null;
  /** 판매처 수 = 이 상품의 직접 경쟁자 수. 상한에 걸리면 offers.length 보다 크다. */
  sellerCount: number;
  /**
   * 쿠팡에 걸린 판매가 — 우리가 파는 곳이라 별도로 뽑는다.
   * 같은 상품을 쿠팡에서 얼마에 파는지가 우리 진입가의 직접 기준이다.
   */
  coupang: { lowest: number; listings: number } | null;
}

/** 한 상품에 판매처가 1,000곳까지 붙는다(실측: 계산기). 화면에 쓸 만큼만 판다. */
export const MAX_OFFERS = 60;

/**
 * 다나와 상품 페이지의 **판매처 목록**을 파싱한다.
 *
 * 검색 결과는 상품당 대표가 하나뿐이라 "누가 얼마에 파는지"를 모른다. 상품 페이지의
 * 가격비교 목록이 그걸 준다 — 대표님 표현으로 "구글 검색 쇼핑탭에 판매하는 사이트랑
 * 가격이 다 나오는" 그 화면이다. 검색으로 pcode 를 얻은 뒤 이 함수로 실판매가를 확정한다.
 *
 * 실측 구조(2026-09-02, pcode=30983516):
 *   <span class="txt_logo">데몬하우스</span> … <em class="prc_c">9,900</em>원 …
 *   <span class="ship">(배송비 3,000원)</span> … <a class="link priceCompareBuyLink">상품명
 */
/** 다나와 상품 페이지에서 대표 이미지 URL 을 뽑는다. 없으면 null. */
export function parseDanawaImage(html: string): string | null {
  const og =
    /property=["']og:image["'][^>]*content=["']([^"']+)/i.exec(html)?.[1] ??
    /content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(html)?.[1] ??
    // og 가 없으면 카탈로그 이미지 중 첫 장. 배너·아이콘은 걸러낸다.
    [...html.matchAll(/["'](https?:)?\/\/img\.danuri\.io\/catalog-image\/[^"']+/gi)]
      .map((m) => m[0].slice(1))
      .find((u) => !/noImg|blank|icon|logo|banner/i.test(u)) ??
    null;
  if (!og) return null;
  const url = og.startsWith("//") ? `https:${og}` : og;
  // shrink 파라미터가 붙어 오면 더 큰 판으로 바꿔 받는다 — 160px 로는 대조가 어렵다.
  return url.replace(/shrink=\d+:[\d*]+/, "shrink=500:*");
}

/** 다나와 상품 페이지의 meta Description에서 실제 상품 카테고리 경로를 읽는다. */
export function parseDanawaCategoryPath(html:string):string|null {
  const description =
    /<meta\s+name=["']Description["'][^>]*content=["']([^"']+)/i.exec(html)?.[1] ??
    /<meta\s+content=["']([^"']+)["'][^>]*name=["']Description["']/i.exec(html)?.[1] ?? "";
  const summary=/요약정보\s*:\s*(.+)$/i.exec(cleanText(description))?.[1]?.trim() ?? "";
  if(!summary)return null;
  return summary.split("/").map(x=>x.trim()).filter(Boolean).join(" / ") || null;
}

export function parseDanawaOffers(html: string, pcode: string): ProductOffers {
  const offers: MallOffer[] = [];
  // diff_item 하나가 판매처 하나다.
  for (const block of html.split(/<div class="diff_item/).slice(1)) {
    // 🔴 판매처 이름이 두 가지로 온다: 작은 몰은 텍스트, 쿠팡·롯데ON 같은 큰 몰은 로고 이미지다.
    //    텍스트만 읽으면 4곳 중 1곳만 잡힌다(실측 2026-09-02) — 쿠팡 실판매가를 놓친다.
    const mall =
      /<span class="txt_logo"[^>]*>([^<]+)</.exec(block)?.[1]?.trim() ??
      /<img[^>]+alt=["']([^"']{1,30})["']/.exec(block)?.[1]?.trim();
    const priceText = /<em class="prc_c"[^>]*>([\d,]+)</.exec(block)?.[1];
    if (!mall || !priceText) continue;
    const price = Number(priceText.replace(/,/g, ""));
    if (!Number.isFinite(price) || price <= 0) continue;

    const shipText = /<span class="ship"[^>]*>\(?([^<)]*)\)?</.exec(block)?.[1] ?? "";
    // "무료배송"과 "표기 없음"은 다르다 — 후자를 0 으로 적으면 원가가 낮게 보인다.
    const shippingFee = parseMarketShipping(shipText);

    // 상품명은 info_line 안의 링크에 있다. 위쪽 로고 링크에도 같은 class 가 붙으므로
    // info_line 뒤로 잘라낸 다음 찾는다.
    const infoLine = block.slice(block.indexOf("info_line"));
    const title = /priceCompareBuyLink"[^>]*>\s*([^<]{4,})/.exec(infoLine)?.[1]?.trim() ?? null;
    offers.push({ mall, price, shippingFee, title });
  }

  const totals = offers.filter((o) => o.shippingFee != null && Number.isFinite(o.shippingFee) && o.shippingFee >= 0)
    .map((o) => o.price + o.shippingFee!);
  const sorted = offers.sort((a, b) => a.price - b.price);
  const coupangRows = sorted.filter((o) => /쿠팡/.test(o.mall));
  return {
    pcode,
    image: parseDanawaImage(html),
    // 판매처 수는 자르기 **전** 개수를 유지한다 — 경쟁 강도를 60 으로 축소하면 안 된다.
    offers: sorted.slice(0, MAX_OFFERS),
    lowestTotal: totals.length ? Math.min(...totals) : null,
    sellerCount: offers.length,
    coupang: coupangRows.length
      ? { lowest: coupangRows[0].price, listings: coupangRows.length }
      : null,
  };
}

const DANAWA_OFFERS_ENDPOINT = "https://prod.danawa.com/info/ajax/getAllPriceCompareMallList.ajax.php";

/**
 * 상품 하나의 판매처 목록을 가져온다. 검색과 같은 robots·간격 규칙을 지킨다.
 *
 * `withImage` 를 켜면 상품 페이지를 **한 번 더** 불러 대표 사진을 가져온다.
 * 🔴 공짜가 아니다 — 다나와 요청 간격 10초가 그대로 더 붙는다(실측: 상세 40초 → 50초).
 *    그래도 켤 값어치가 있다: 제목 유사도 0.46 짜리 짝이 같은 물건인지
 *    숫자로는 못 가르는데 사진 두 장을 나란히 놓으면 사람이 1초에 판별한다.
 */
export async function productOffers(
  pcode: string,
  fetchImpl: typeof fetch = fetch,
  withImage = true,
): Promise<MarketResult<ProductOffers>> {
  if (!/^\d{4,}$/.test(pcode)) {
    return { ok: false, status: null, reason: `다나와 상품번호가 아닙니다 — "${pcode}"` };
  }
  const robots = await fetchDanawaRobots(fetchImpl);
  if (!robots.ok) return robots;
  const offers = await danawaThrottle.schedule<MarketResult<ProductOffers>>(async () => {
    try {
      const response = await fetchImpl(DANAWA_OFFERS_ENDPOINT, {
        method: "POST",
        headers: {
          "User-Agent": HONEST_USER_AGENT,
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "Accept-Language": "ko-KR,ko;q=0.9",
          Referer: `https://prod.danawa.com/info/?pcode=${pcode}`,
          "X-Requested-With": "XMLHttpRequest",
        },
        body: `pcode=${encodeURIComponent(pcode)}&pcodeGroup=&isOverseas=0`,
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const html = await response.text();
      if (!response.ok) {
        return { ok: false, status: response.status, reason: `판매처 목록 조회 실패 (${response.status})`, terminal: response.status === 403 };
      }
      const parsed = parseDanawaOffers(html, pcode);
      if (!parsed.offers.length) {
        return { ok: false, status: 200, reason: "이 상품에 등록된 판매처가 없습니다" };
      }
      return { ok: true, data: parsed };
    } catch (error) {
      return { ok: false, status: null, reason: `판매처 목록 요청 실패 — ${reasonOf(error)}` };
    }
  });
  if (!offers.ok || !withImage) return offers;

  // 사진은 상품 페이지에만 있다 — 판매처 목록 AJAX 응답에는 판매처 로고뿐이다(실측).
  const image = await productImage(pcode, fetchImpl);
  return { ok: true, data: { ...offers.data, image } };
}

/** 다나와 상품 페이지에서 대표 사진만 가져온다. 실패하면 null — 사진이 없다고 상세가 죽지는 않는다. */
export async function productImage(
  pcode: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  return danawaThrottle.schedule(async () => {
    try {
      const response = await fetchImpl(`https://prod.danawa.com/info/?pcode=${encodeURIComponent(pcode)}`, {
        headers: { "User-Agent": HONEST_USER_AGENT, "Accept-Language": "ko-KR,ko;q=0.9" },
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      return parseDanawaImage(await response.text());
    } catch {
      return null;
    }
  });
}

/** 다나와 상세의 실제 상품 카테고리. market-fit 검증에서 seed 추정보다 우선한다. */
export async function productCategoryPath(
  pcode:string,
  fetchImpl:typeof fetch=fetch,
):Promise<MarketResult<string>> {
  if(!/^\d{4,}$/.test(pcode))return{ok:false,status:null,reason:`다나와 상품번호가 아닙니다 — "${pcode}"`};
  if(danawaCategoryCache.has(pcode)){const cached=danawaCategoryCache.get(pcode);return cached?{ok:true,data:cached}:{ok:false,status:200,reason:"다나와 카테고리 메타 없음"};}
  const robots=await fetchDanawaRobots(fetchImpl);if(!robots.ok)return robots;
  return danawaThrottle.schedule(async()=>{try{const response=await fetchImpl(`https://prod.danawa.com/info/?pcode=${encodeURIComponent(pcode)}`,{headers:{"User-Agent":HONEST_USER_AGENT,"Accept-Language":"ko-KR,ko;q=0.9"},cache:"no-store",signal:AbortSignal.timeout(REQUEST_TIMEOUT_MS)});if(!response.ok)return{ok:false,status:response.status,reason:`다나와 상품 상세 조회 실패 (${response.status})`};const path=parseDanawaCategoryPath(await response.text());danawaCategoryCache.set(pcode,path);return path?{ok:true,data:path}:{ok:false,status:200,reason:"다나와 카테고리 메타 없음"};}catch(error){return{ok:false,status:null,reason:`다나와 카테고리 조회 실패 — ${reasonOf(error)}`};}});
}

/**
 * 시장가 단일 진입점: Bright Data 파일럿 → SerpApi → robots 준수 다나와 조회.
 *
 * `minimumSamples` 는 **무엇을 찾느냐에 따라 다르다**:
 *   · 키워드 시세 분포 → 3건 이상이라야 분포다(기본).
 *   · **특정 상품 하나** → 1건이면 충분하다. 그게 그 상품이면 그것으로 끝이다.
 * 🔴 이걸 안 나눠서 진짜 짝을 버리고 있었다(실측 2026-09-03):
 *    "모벵스턴 스텐 수저통" 2건 · "토끼 국자 거치대" 1건이 다나와에 실제로 있었는데
 *    최소 3건 규칙에 걸려 "가격 표본 0건"으로 폐기됐다. 상품 검색 실패 44% 의 주범이다.
 */
export async function shopItems(
  query: string,
  display = 20,
  minimumSamples = MIN_MARKET_SAMPLES,
): Promise<MarketResult<ShopSearchData>> {
  const settings = env();
  const limit = Math.min(40, Math.max(MIN_MARKET_SAMPLES, Math.round(display)));
  const brightConfigured = Boolean(settings.BRIGHTDATA_API_KEY && settings.BRIGHTDATA_SERP_ZONE);
  const serpConfigured = Boolean(settings.SERPAPI_API_KEY);
  return runMarketProviderWaterfall([
    {
      source: "brightdata_naver",
      configured: brightConfigured,
      skipReason: "BRIGHTDATA_API_KEY 또는 BRIGHTDATA_SERP_ZONE 미설정 (무료 월 5,000건)",
      run: () => brightDataSearch(query, limit, fetch),
    },
    {
      source: "serpapi_naver",
      configured: serpConfigured,
      skipReason: "SERPAPI_API_KEY 미설정",
      run: () => serpApiSearch(query, limit, fetch),
    },
    {
      source: "danawa_live",
      configured: true,
      run: () => danawaSearch(query, limit, fetch),
    },
  ], minimumSamples);
}

/**
 * 도매꾹 상품 **제목** → 시장 검색어 사다리.
 *
 * 🔴 실측(2026-08-17): 다나와가 진단 키워드로는 표본이 나오는데, "[무료배송] 1+1 특가 …" 식
 *    홍보 문구가 붙은 실제 상품 제목으로는 0건이었다(단건 대조 전건 실패의 원인).
 *    괄호·홍보 토큰을 걷어낸 검색어(최대 6토큰) → 숫자 없는 핵심 토큰(최대 3개) 순서로
 *    시도할 목록을 만든다. **유사도 판정은 원제목으로** 하고 이 목록은 검색어로만 쓴다.
 */
const PROMO_TOKEN =
  /^(특가|초특가|최저가|무료배송|무배|당일발송|당일출고|국내발송|사은품|증정|이벤트|세일|할인|정품|신상|신상품|신제품|묶음|도매|대박|인기|추천|핫딜|본사|공식|한정|리뉴얼|업그레이드)$/;
export function productSearchQueries(title: string, anchor?: string): string[] {
  const tokens = title
    .replace(/[\[\](){}【】〈〉<>「」『』]/g, " ")
    .replace(/\d+\s*\+\s*\d+/g, " ") // 1+1, 2+1 …
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !PROMO_TOKEN.test(t));
  // 🔴 사다리를 1토큰까지 내린다 — 실측(2026-08-17): "모서리보호대 코너가드"는 10건인데
  //    "모서리보호대 코너가드 캡"은 0건. 도매꾹 제목은 동의어를 나열하는 관행이라
  //    3토큰 AND 조차 과제약이 잦다. 첫 성공에서 멈추므로 보통은 1~2회로 끝난다.
  const core = tokens.filter((t) => !/\d/.test(t));

  // 🔴 앞 토큰만 잘라 내려가면 **상품 명사를 잃는다**. 실측(2026-09-02):
  //    "모던 안심 위생 칼블럭 블랙 칼꽂이 …" 의 3토큰 사다리가 "모던 안심 위생"이 되어
  //    다나와에서 "모던 하우스 안심 계란보관함"(유사도 0.23)을 물어 왔다.
  //    무엇을 찾는지 아는 경우(= 이 상품이 속한 키워드)에는 그 말을 모든 단에 남긴다.
  const keep = anchor?.replace(/\s+/g, "") ?? "";
  const anchored =
    keep.length >= 2 && title.replace(/\s+/g, "").includes(keep)
      ? (list: string[]) => (list.some((t) => t.replace(/\s+/g, "") === keep) ? list : [...list, keep])
      : (list: string[]) => list;

  // 🔴 앵커를 **강제하지 않는다**. 도매 제목의 상품명과 시장의 분류가 다를 수 있다 —
  //    실측(2026-09-03): "모벵스턴 스텐레스 수저통 … 칼꽂이 블럭" 을 앵커(칼꽂이)와 함께 치면
  //    0건인데, 앵커 없이 "모벵스턴 스텐 수저통" 으로 치면 2건이 나온다(그게 그 상품이다).
  //    다나와가 그 상품을 "수저통"으로 분류하고 있기 때문이다.
  //    그래서 앵커 있는 단과 없는 단을 **번갈아** 태운다 — 어느 쪽이 맞는지는 해봐야 안다.
  const ladder = [
    anchored(tokens.slice(0, 6)).join(" "),
    tokens.slice(0, 6).join(" "),
    anchored(core.slice(0, 3)).join(" "),
    core.slice(0, 3).join(" "),
    anchored(core.slice(0, 2)).join(" "),
    core.slice(0, 2).join(" "),
    anchored(core.slice(0, 1)).join(" "),
  ].map((q) => q.trim());
  return [...new Set(ladder.filter((q) => q.length >= 2))];
}

/**
 * 상품 제목으로 시장가를 찾는다 — 검색어 사다리를 첫 성공까지 순서대로 시도한다.
 * 단건 대조(/api/product-match)와 배치(collectMatchStage)가 **같이 쓰는** 단일 경로다.
 */
export async function shopItemsForProduct(
  title: string,
  display = 20,
  search: (query: string, display?: number) => Promise<MarketResult<ShopSearchData>> = (q, d) =>
    // 🔴 상품 하나를 찾는 것이라 **1건이면 충분하다**. 분포를 구하는 게 아니다.
    shopItems(q, d, PRODUCT_MIN_SAMPLES),
  anchor?: string,
): Promise<MarketResult<ShopSearchData>> {
  const queries = productSearchQueries(title, anchor);
  if (queries.length === 0) {
    return { ok: false, status: null, reason: `제목에서 검색어를 만들지 못했습니다 — "${title}"` };
  }
  const reasons: string[] = [];
  let lastStatus: number | null = null;
  for (const query of queries) {
    const result = await search(query, display);
    if (result.ok) return result;
    lastStatus = result.status ?? lastStatus;
    reasons.push(`"${query}": ${result.reason}`);
    // 공급자 전체가 설정 문제로 죽은 것이면(terminal) 짧은 검색어로 재시도해도 같다
    if (result.terminal) break;
  }
  return { ok: false, status: lastStatus, reason: reasons.join(" | ") };
}

export async function shopSupply(query: string): Promise<MarketResult<{ total: number; lowestPrice: number; source: MarketSource }>> {
  const result = await shopItems(query, 5);
  if (!result.ok) return result;
  const prices = result.data.items.map((item) => item.lowestPrice);
  return { ok: true, data: { total: result.data.total, lowestPrice: Math.min(...prices), source: result.data.source } };
}
