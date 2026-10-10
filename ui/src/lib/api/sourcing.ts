import { getJson, sendJson, type CallFail } from "./client";
import type { KeywordsRes, TreeRes, WatchReq, WatchRes, WatchStatus } from "./contract/keywords";
import type {
  CollectRes,
  KeywordDetailRes,
  LookupDepth,
  LookupReq,
  LookupRes,
  MatchRes,
  SearchReq,
  SearchRes,
  SkusRes,
} from "./contract/keywordDetail";
import type { KeywordEconomicsRes } from "./contract/skus";

/**
 * S2·S3 호출 — #8~#16(ui/README.md A-7). GET 은 저장분만(외부 호출 0), 쓰기는 버튼에서만 부른다(C-4).
 * 키워드는 경로 조각이라 encodeURIComponent 로 싼다.
 */

const kwPath = (kw: string) => `/api/v2/sourcing/keywords/${encodeURIComponent(kw)}`;

/** #9 좌측 범위 목록 */
export function fetchTree(signal?: AbortSignal): Promise<TreeRes | CallFail> {
  return getJson<TreeRes>("/api/v2/sourcing/tree", { signal });
}

/** #10 공용 키워드 표 — params 는 lib/sourcing/query.ts apiParams 가 만든다 */
export function fetchKeywords(params: string, signal?: AbortSignal): Promise<KeywordsRes | CallFail> {
  return getJson<KeywordsRes>(`/api/v2/sourcing/keywords${params ? `?${params}` : ""}`, { signal });
}

/** #17k 키워드별 대표 후보(상품 단위 매입가·판매가·1개당 남는 돈) — 저장분만 */
export function fetchKeywordEconomics(signal?: AbortSignal): Promise<KeywordEconomicsRes | CallFail> {
  return getJson<KeywordEconomicsRes>("/api/v2/sourcing/keyword-economics", { signal });
}

/** #13 ★ 확정 · 숨김 · 해제 */
export function setWatch(kw: string, status: WatchStatus): Promise<WatchRes | CallFail> {
  const body: WatchReq = { status };
  return sendJson<WatchRes>("POST", `${kwPath(kw)}/watch`, body);
}

/** #8 최신 수집 시작 */
export function startCollect(): Promise<CollectRes | CallFail> {
  return sendJson<CollectRes>("POST", "/api/v2/collect", undefined);
}

/** #11 직접 검색 — 그 자리에서 조회·적재 */
export function searchKeyword(q: string): Promise<SearchRes | CallFail> {
  const body: SearchReq = { q };
  return sendJson<SearchRes>("POST", "/api/v2/sourcing/search", body);
}

/** #12 키워드 상세(저장분) */
export function fetchKeywordDetail(kw: string, signal?: AbortSignal): Promise<KeywordDetailRes | CallFail> {
  return getJson<KeywordDetailRes>(kwPath(kw), { signal });
}

/** #14 SKU 후보(저장분) */
export function fetchSkus(kw: string, signal?: AbortSignal): Promise<SkusRes | CallFail> {
  return getJson<SkusRes>(`${kwPath(kw)}/skus`, { signal });
}

/** #15 상품 조회 — quick 은 끝난 뒤, full·detail 은 jobId 즉시 */
export function lookupKeyword(kw: string, depth: LookupDepth, refresh: boolean): Promise<LookupRes | CallFail> {
  const body: LookupReq = { depth, refresh };
  return sendJson<LookupRes>("POST", `${kwPath(kw)}/lookup`, body);
}

/** #16 상품단위 대조 — jobId 즉시 */
export function matchKeyword(kw: string): Promise<MatchRes | CallFail> {
  return sendJson<MatchRes>("POST", `${kwPath(kw)}/match`, undefined);
}
