/**
 * 시장 상품 링크 규칙 — 수집(lib/marketSearch.ts)·저장된 링크 읽기(lib/productResolve.ts·lib/db.ts)·화면이 같은 함수를 쓴다.
 *
 * 🔴 네이버 광고 클릭 주소(ader·m.ader·adcr.naver.com)와 중계·이동 주소(cr3.shopping.naver.com/v2/bridge ·
 *    search.shopping.naver.com/gate.nhn 등 gate 경로)는 저장·표시하지 않는다.
 *    실측(2026-09-26, market_item brightdata_naver 10,528건): 74%가 광고·중계 주소였다 — 광고 클릭은 1회용이고
 *    중계 주소는 다시 열면 HTTP 400 이라 사람이 눌러도 상품이 안 열린다.
 *    판매몰의 실제 상품 주소(smartstore 등)를 우선하고, 없으면 "네이버에서 이 상품명으로 찾기"(검색 주소)로 낸다.
 * 🔴 네이버 상품번호 고정 주소(search.shopping.naver.com/catalog/{nvMid})는 만들지 않는다 — 봇 차단(418)으로
 *    열리는지 검증할 수 없었다. 검색 주소는 링크 종류(linkKind "search")로 구별돼 화면이 "상품 페이지"라고 부르지 않는다.
 * 🔴 공급자가 **준** catalog 주소는 버리지 않되 linkKind "search"(네이버 쪽 페이지)로 둔다 — 판매몰의 그 상품 페이지가 아니고
 *    (네이버 가격비교 화면) 우리가 열리는지 검증하지 못했다. "상품 열기"(product)라고 부르면 확인 안 한 것을 주장하게 된다.
 *
 * 브라우저 번들에도 들어간다 — node 전용 모듈을 쓰지 않는다(URL 은 표준 전역).
 */

/** product = 판매몰의 그 상품 페이지 · search = 네이버에서 상품명으로 찾기(상품 페이지 아님) */
export type MarketLinkKind = "product" | "search";

export interface MarketLink {
  url: string;
  linkKind: MarketLinkKind;
}

const NAVER_SHOPPING_SEARCH = "https://search.shopping.naver.com/search/all";

function httpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    // 절대 주소가 아니다 — 열 수 없는 링크라 후보에서 뺀다(호출부가 다음 후보·검색 주소로 내려간다).
    return null;
  }
}

const NAVER_AD_HOSTS: ReadonlySet<string> = new Set(["ader.naver.com", "m.ader.naver.com", "adcr.naver.com"]);

/** 네이버 광고 클릭·중계·이동 주소 — 저장·표시 금지 대상(rust/crawler/src/naver.rs is_relay_link 와 같은 규칙) */
export function isNaverRelayUrl(raw: string): boolean {
  const url = httpUrl(raw.trim());
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return (
    NAVER_AD_HOSTS.has(host) ||
    /^cr\d*\.shopping\.naver\.com$/.test(host) ||
    (host === "search.shopping.naver.com" && url.pathname.toLowerCase().startsWith("/gate"))
  );
}

/** 네이버 쇼핑에서 이 상품명으로 찾기 */
export function naverSearchUrl(title: string): string {
  return `${NAVER_SHOPPING_SEARCH}?query=${encodeURIComponent(title.trim())}`;
}

/** 네이버 쪽 페이지(상품명 검색 · 공급자가 준 catalog 가격비교) — 판매몰 상품 페이지가 아니다(파일 머리 주석) */
function isNaverSearchUrl(url: URL): boolean {
  if (url.hostname.toLowerCase() !== "search.shopping.naver.com") return false;
  return url.pathname.startsWith("/search/all") || url.pathname.startsWith("/catalog/");
}

/**
 * 후보 주소 중 **열 수 있는 첫 주소**를 고른다(앞이 우선). 광고·중계·비절대 주소는 건너뛴다.
 * 하나도 없으면 상품명 검색 주소. 상품명도 비었으면 null(열 곳이 없다).
 */
export function pickMarketLink(candidates: readonly (string | null | undefined)[], title: string): MarketLink | null {
  for (const candidate of candidates) {
    const raw = (candidate ?? "").trim();
    const url = raw ? httpUrl(raw) : null;
    if (!url || isNaverRelayUrl(raw)) continue;
    return { url: raw, linkKind: isNaverSearchUrl(url) ? "search" : "product" };
  }
  const name = title.trim();
  return name ? { url: naverSearchUrl(name), linkKind: "search" } : null;
}

/** 저장된 링크 하나를 읽을 때 — 옛 행의 광고·중계 주소는 상품명 검색 주소로 바뀐다. */
export function marketLink(url: string | null | undefined, title: string): MarketLink | null {
  return pickMarketLink([url], title);
}
