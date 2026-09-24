import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { SkuDetailRes, SkuLane, SkuListRes, SkuMatchRes, SkuSort } from "./contract/skus";

/** S4·S5 호출 — #17~#19 */

export function fetchSkuList(lane: SkuLane, sort: SkuSort, fetcher?: Fetcher): Promise<SkuListRes | CallFail> {
  return getJson<SkuListRes>(`/api/v2/sourcing/skus?${new URLSearchParams({ lane, sort }).toString()}`, { fetcher });
}

export function fetchSku(origin: string, no: string, keyword: string | null, fetcher?: Fetcher): Promise<SkuDetailRes | CallFail> {
  const q = keyword ? `?keyword=${encodeURIComponent(keyword)}` : "";
  return getJson<SkuDetailRes>(`/api/v2/sourcing/skus/${encodeURIComponent(origin)}/${encodeURIComponent(no)}${q}`, { fetcher });
}

/** 시장가 대조 — 외부 조회 + 저장 */
export function matchSku(origin: string, no: string, keyword: string | null): Promise<SkuMatchRes | CallFail> {
  return sendJson<SkuMatchRes>("POST", `/api/v2/sourcing/skus/${encodeURIComponent(origin)}/${encodeURIComponent(no)}/match`, { keyword: keyword ?? "" });
}
