import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { OverseasDraftReq, OverseasDraftRes } from "./contract/overseas";
import type { OverseasAltReq, OverseasAltRes, OverseasSkuRes, SkuCompareRes, SkuDetailRes, SkuLane, SkuListRes, SkuMatchRes, SkuSort } from "./contract/skus";

/** S4·S5 호출 — #17~#20 */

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

/** #18c 매입 방식 비교표(위탁·사입) — 도매꾹 조회 2건 */
export function fetchSkuCompare(origin: string, no: string, fetcher?: Fetcher): Promise<SkuCompareRes | CallFail> {
  return getJson<SkuCompareRes>(`/api/v2/sourcing/skus/${encodeURIComponent(origin)}/${encodeURIComponent(no)}/compare`, { fetcher });
}

/** #20 해외 교차 확인 — 유료 검색(1일 캐시), 버튼으로만 */
export function crossCheckOverseas(origin: string, no: string, req: OverseasAltReq): Promise<OverseasAltRes | CallFail> {
  return sendJson<OverseasAltRes>("POST", `/api/v2/sourcing/skus/${encodeURIComponent(origin)}/${encodeURIComponent(no)}/overseas`, req);
}

/**
 * #18b 해외 SKU 상세(읽기만 — 외부 호출 0). params = 운영자 입력(국내 동일상품 sameUrl·samePrice·sameReviews·sameShip·sameTitle ·
 * 원가 재료 platformShipping·forwarderKrw·unitsPerOrder·taxBearer·vatBasis·orderQty·freightKrw·customsFeeKrw·inboundKrw·outboundShipKrw) — 방식별 판정을 다시 낸다(저장 없음)
 */
export function fetchOverseasSku(platform: string, id: string, keyword: string, fetcher?: Fetcher, params?: Record<string, string>): Promise<OverseasSkuRes | CallFail> {
  const sp = new URLSearchParams({ keyword, ...(params ?? {}) });
  return getJson<OverseasSkuRes>(`/api/v2/sourcing/overseas/${encodeURIComponent(platform)}/${encodeURIComponent(id)}?${sp.toString()}`, { fetcher });
}

/** 해외 SKU → 초안(CP-28) — 운영자 국내 동일상품 + 방식 + 원가 재료. 만든 초안은 검수 큐(사람이 볼 차례)로 간다 */
export function createOverseasDraft(platform: string, id: string, keyword: string, req: OverseasDraftReq): Promise<OverseasDraftRes | CallFail> {
  return sendJson<OverseasDraftRes>("POST", `/api/v2/sourcing/overseas/${encodeURIComponent(platform)}/${encodeURIComponent(id)}/draft?${new URLSearchParams({ keyword }).toString()}`, req);
}

/** #18b 국내 시세 조회(네이버·쿠팡, 6시간 캐시 · refresh 면 새로) */
export function fetchOverseasMarket(platform: string, id: string, keyword: string, refresh: boolean): Promise<OverseasSkuRes | CallFail> {
  const sp = new URLSearchParams({ keyword, ...(refresh ? { refresh: "1" } : {}) });
  return sendJson<OverseasSkuRes>("POST", `/api/v2/sourcing/overseas/${encodeURIComponent(platform)}/${encodeURIComponent(id)}/market?${sp.toString()}`, undefined);
}
