import { env } from "./env.ts";
import { BrightDataPilotBudget } from "./marketSearch.ts";
import { productSimilarity, SIMILARITY_FLOOR } from "./productMatch.ts";

/**
 * 구글 쇼핑 판매 목록 — 대표님(2026-09-26): "구글에 검색하면 같은 상품 판매 목록이 다 뜨는데 등록 화면에서 안 보인다".
 * 🔴 구글을 직접 긁으면 봇 차단(CAPTCHA)이라 Bright Data SERP(네이버 쇼핑 검색과 같은 zone·같은 월 5,000 무료 크레딧 —
 *    lib/marketSearch.ts BrightDataPilotBudget 장부를 같이 쓴다)로 받는다. 무료 등급은 크레딧을 다 쓰면 멈춘다(자동 청구 없음 — 공식 문서).
 *    자동 수집에는 넣지 않는다 — 화면 버튼으로만 부른다(네이버 시세 수집과 같은 한도를 나눠 쓴다).
 *
 * 실측(2026-09-26, "내맘대로 360도 회전 유모차 자전거 컵홀더", tbm=shop·gl=kr·brd_json=1): 응답 { general, input, shopping[40], pagination },
 *    shopping[] = { title, link(구글 쇼핑 상품 창 주소), price("₩4,800"), shop, rating, reviews_cnt, image(base64), … } — **배송비 칸은 없다**.
 *    검색어의 "360" 때문에 Insta360 카메라가 대부분이었다 → 우리 상품명과의 유사도로 거른다(같은 상품 gsshop 0.59 · 비슷한 컵홀더 0.37~0.40 · 카메라 0.2 미만).
 */

const BRIGHTDATA_ENDPOINT = "https://api.brightdata.com/request";
const TIMEOUT_MS = 60_000;
/** 이 아래는 다른 물건이라 버린다(버린 수는 사유로 알린다) */
export const GOOGLE_RELATED_FLOOR = 0.3;

export interface GoogleShopItem {
  title: string;
  price: number;
  /** 판매몰 이름(구글이 준 shop) */
  mall: string | null;
  /** 리뷰 수 — 구글이 안 주면 null(모름). 0 과 다르다 */
  reviewCount: number | null;
  /** 구글 쇼핑 상품 창 주소(판매몰 직접 주소가 아니다 — 창에서 판매처로 이동) */
  url: string | null;
}

export interface RankedGoogleItem extends GoogleShopItem {
  /** 우리 상품명과의 제목 유사도(lib/productMatch.ts productSimilarity) */
  similarity: number;
  /** same = 같은 상품 후보(유사도 SIMILARITY_FLOOR 이상) · related = 비슷한 상품 */
  kind: "same" | "related";
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * 리뷰 수 — 정수만 믿는다. "1.2천"·"1.2만"·"3.4k" 같은 축약·소수·숫자가 여럿인 글자는 개수를 확정할 수 없어 null(모름) —
 * 추측 환산하지 않는다(1.2천 = 1,200~1,299 중 어느 값인지 모른다).
 */
export function parseReviewCount(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 ? v : null;
  if (typeof v !== "string") return null;
  const tokens = v.match(/\d[\d,.]*/g);
  if (!tokens || tokens.length !== 1 || tokens[0]!.includes(".") || /\d\s*[천만억kKmM]/.test(v)) return null;
  const n = Number(tokens[0]!.replace(/,/g, ""));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * "₩4,800" · "4,800원" → 4800. 범위("₩4,800 – ₩9,000")는 **첫 가격**만(숫자를 이어 붙이지 않는다 — lib/marketSearch.ts parsePrice 와 같은 규칙).
 * 가격이 없거나 숫자가 아니면 null(그 행은 버린다).
 */
export function parseWon(v: unknown): number | null {
  const token = typeof v === "number" ? String(v) : typeof v === "string" ? (/\d[\d,]*(?:\.\d+)?/.exec(v)?.[0] ?? "") : "";
  const n = Math.round(Number(token.replace(/,/g, "")));
  return token && Number.isFinite(n) && n > 0 ? n : null;
}

/** Bright Data 구글 쇼핑 응답 → 판매 목록. JSON 이 아니거나 shopping 배열이 없으면 사유 */
export function parseGoogleShopping(raw: string): { ok: true; items: GoogleShopItem[]; dropped: number } | { ok: false; reason: string } {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return { ok: false, reason: `구글 쇼핑 응답이 JSON 이 아닙니다 — ${raw.slice(0, 120)}` };
  }
  const shopping = (j as { shopping?: unknown })?.shopping;
  if (!Array.isArray(shopping)) return { ok: false, reason: "구글 쇼핑 응답에 shopping 목록이 없습니다(형식 변경 또는 결과 없음)" };
  const items: GoogleShopItem[] = [];
  let dropped = 0;
  for (const s of shopping as Record<string, unknown>[]) {
    const title = text(s?.title);
    const price = parseWon(s?.price);
    if (!title || price === null) {
      dropped += 1;
      continue;
    }
    const url = text(s.link);
    items.push({ title, price, mall: text(s.shop) || null, reviewCount: parseReviewCount(s.reviews_cnt), url: /^https?:\/\//.test(url) ? url : null });
  }
  return { ok: true, items, dropped };
}

/** 우리 상품명과 비슷한 것만 남긴다 — 같은 상품 후보 먼저, 그다음 가격순 */
export function rankGoogleShopping(items: readonly GoogleShopItem[], ourTitle: string): { items: RankedGoogleItem[]; unrelated: number } {
  const ranked: RankedGoogleItem[] = [];
  let unrelated = 0;
  for (const it of items) {
    const similarity = productSimilarity(ourTitle, it.title);
    if (similarity < GOOGLE_RELATED_FLOOR) {
      unrelated += 1;
      continue;
    }
    ranked.push({ ...it, similarity, kind: similarity >= SIMILARITY_FLOOR ? "same" : "related" });
  }
  ranked.sort((a, b) => (a.kind === b.kind ? a.price - b.price : a.kind === "same" ? -1 : 1));
  return { items: ranked, unrelated };
}

/**
 * 구글 쇼핑 검색 1회(Bright Data 크레딧 1 — 장부에 먼저 적는다). 결과는 우리 상품명으로 거른다.
 * @returns remaining = 이달 남은 무료 크레딧(장부 기준)
 */
export async function searchGoogleShopping(
  query: string,
  ourTitle: string,
  fetchImpl: typeof fetch = fetch,
  budget = new BrightDataPilotBudget(),
): Promise<{ ok: true; items: RankedGoogleItem[]; unrelated: number; dropped: number; remaining: number } | { ok: false; reason: string; remaining: number | null }> {
  const settings = env();
  if (!settings.BRIGHTDATA_API_KEY || !settings.BRIGHTDATA_SERP_ZONE) {
    return { ok: false, reason: "Bright Data 설정(BRIGHTDATA_API_KEY·BRIGHTDATA_SERP_ZONE)이 없습니다 — 설정 화면에서 넣으십시오", remaining: null };
  }
  const reserved = budget.reserve();
  if (!reserved.ok) return { ok: false, reason: reserved.reason ?? "Bright Data 월 무료 크레딧 상한 도달", remaining: 0 };
  const target = new URL("https://www.google.com/search");
  target.searchParams.set("q", query);
  target.searchParams.set("tbm", "shop");
  target.searchParams.set("gl", "kr");
  target.searchParams.set("hl", "ko");
  target.searchParams.set("brd_json", "1");
  try {
    const response = await fetchImpl(BRIGHTDATA_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${settings.BRIGHTDATA_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ zone: settings.BRIGHTDATA_SERP_ZONE, url: target.toString(), format: "raw" }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const raw = await response.text();
    if (!response.ok) {
      const detail = response.headers.get("x-brd-error") || raw.slice(0, 240);
      return { ok: false, reason: `Bright Data ${response.status} — ${detail}`, remaining: reserved.remaining };
    }
    const parsed = parseGoogleShopping(raw);
    if (!parsed.ok) return { ok: false, reason: parsed.reason, remaining: reserved.remaining };
    const ranked = rankGoogleShopping(parsed.items, ourTitle);
    return { ok: true, items: ranked.items, unrelated: ranked.unrelated, dropped: parsed.dropped, remaining: reserved.remaining };
  } catch (error) {
    return { ok: false, reason: `구글 쇼핑 요청 실패 — ${error instanceof Error ? error.message : String(error)}`, remaining: reserved.remaining };
  }
}
