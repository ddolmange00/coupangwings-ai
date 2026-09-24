import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { InvalidateRes, TodayRes } from "./contract/today";

/** #7 */
export function fetchToday(fetcher?: Fetcher): Promise<TodayRes | CallFail> {
  return getJson<TodayRes>("/api/v2/today", { fetcher });
}

/** #6 — 쿠팡 조회 캐시 비우기(이어서 그 화면 GET 을 다시 부른다) */
export function invalidateCache(scope: "home" | "orders" | "cs" | "products" | "profit" | "tax"): Promise<InvalidateRes | CallFail> {
  return sendJson<InvalidateRes>("POST", `/api/v2/cache/invalidate?scope=${scope}`, undefined);
}
