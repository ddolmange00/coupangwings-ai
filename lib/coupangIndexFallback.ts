import crypto from "node:crypto";
import type { CoupangPrice, ExaResult } from "./exa.ts";
import type { SourceAttempt, SourceItem } from "./multiSource.ts";

type CoupangIndexSearch = (
  query: string,
  numResults?: number,
) => Promise<ExaResult<CoupangPrice[]>>;

export interface CoupangIndexFallback {
  items: SourceItem[];
  attempt: SourceAttempt;
}

const RETRIEVAL_LABEL = "쿠팡 검색 인덱스";
const FRESHNESS_NOTE = "Exa 캐시에서 확인 · 원문 수집시점 미확인";

async function defaultSearch(query: string, numResults?: number): Promise<ExaResult<CoupangPrice[]>> {
  const { coupangPrices } = await import("./exa.ts");
  return coupangPrices(query, numResults);
}

/**
 * 쿠팡 직접 검색이 차단됐을 때만 쓰는 읽기 전용 보조 경로.
 * 쿠팡에 다시 요청하지 않고 Exa가 이미 가진 쿠팡 페이지 인덱스만 조회한다.
 */
export async function searchCoupangIndexFallback(
  keyword: string,
  search: CoupangIndexSearch = defaultSearch,
  now: () => Date = () => new Date(),
): Promise<CoupangIndexFallback> {
  const started = Date.now();
  const result = await search(keyword, 12);
  if (!result.ok) {
    return {
      items: [],
      attempt: {
        platform: "coupang_index",
        ok: false,
        itemCount: 0,
        reason: result.reason,
        elapsedMs: Date.now() - started,
      },
    };
  }

  const collectedAt = now().toISOString();
  const seen = new Set<string>();
  const items = result.data
    .filter((row) => row.name.trim() && typeof row.priceKrw === "number" && row.priceKrw > 0)
    .map((row) => {
      const title = row.name.trim();
      const url = row.url?.trim() ?? "";
      const id = crypto
        .createHash("sha256")
        .update(`${title}\n${url}\n${row.priceKrw}`)
        .digest("hex")
        .slice(0, 20);
      return {
        id: `coupang-index-${id}`,
        platform: "coupang" as const,
        title,
        priceMin: Math.round(row.priceKrw!),
        priceMax: null,
        currency: "KRW",
        priceKrw: Math.round(row.priceKrw!),
        shippingPrice: null,
        minOrderQty: 1,
        seller: "쿠팡",
        rating: null,
        reviewCount: null,
        salesText: "",
        url,
        image: "",
        category: "",
        brand: "",
        maker: "",
        discountText: "",
        collectedAt,
        retrievalLabel: RETRIEVAL_LABEL,
        freshnessNote: FRESHNESS_NOTE,
      } satisfies SourceItem;
    })
    .filter((item) => {
      const key = item.url || `${item.title}\u0000${item.priceMin}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  return {
    items,
    attempt: {
      platform: "coupang_index",
      ok: items.length > 0,
      itemCount: items.length,
      reason: items.length
        ? `쿠팡 직접 검색 차단으로 보조 경로 사용 · ${FRESHNESS_NOTE}`
        : "쿠팡 검색 인덱스에 가격이 확인된 상품이 없습니다",
      elapsedMs: Date.now() - started,
    },
  };
}
