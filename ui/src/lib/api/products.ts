import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { ApprovalRes, CheckRes, ChecksRes, CostReq, CostRes, ItemChangeReq, ItemChangeRes, ProductDeleteRes, ProductFilter, ProductModeTab, ProductRes, ProductsRes, WatchCheckRes } from "./contract/products";

/** S9·S10 호출 — #37~#41 */

export function fetchProducts(filter: ProductFilter, q: string | null, fetcher?: Fetcher, mode: ProductModeTab = "all"): Promise<ProductsRes | CallFail> {
  const sp = new URLSearchParams({ filter });
  if (mode !== "all") sp.set("mode", mode);
  if (q) sp.set("q", q);
  return getJson<ProductsRes>(`/api/v2/products?${sp.toString()}`, { fetcher });
}

export function fetchProduct(id: string, fetcher?: Fetcher): Promise<ProductRes | CallFail> {
  return getJson<ProductRes>(`/api/v2/products/${encodeURIComponent(id)}`, { fetcher });
}

/** 🔴 쿠팡 쓰기 */
export function changeItem(productId: string, vendorItemId: string, req: ItemChangeReq): Promise<ItemChangeRes | CallFail> {
  return sendJson<ItemChangeRes>("PATCH", `/api/v2/products/${encodeURIComponent(productId)}/items/${encodeURIComponent(vendorItemId)}`, req);
}

export function saveCost(key: string, req: CostReq): Promise<CostRes | CallFail> {
  return sendJson<CostRes>("PUT", `/api/v2/costs/${encodeURIComponent(key)}`, req);
}

export function watchCheck(): Promise<WatchCheckRes | CallFail> {
  return sendJson<WatchCheckRes>("POST", "/api/v2/products/watch-check", undefined);
}

/** #41a 저장된 마지막 등록 상태·가격 점검(쿠팡 호출 0) */
export function fetchChecks(fetcher?: Fetcher): Promise<ChecksRes | CallFail> {
  return getJson<ChecksRes>("/api/v2/products/checks", { fetcher });
}

/** #41b 점검 실행 — 쿠팡 읽기(캐시 경유)·내 저장소 기록. fresh = 사람이 눌렀다(캐시를 비우고 새로 읽는다) */
export function runChecks(fresh: boolean): Promise<ChecksRes | CallFail> {
  return sendJson<ChecksRes>("POST", `/api/v2/products/checks${fresh ? "?fresh=1" : ""}`, undefined);
}

/** #41c 한 상품 등록 상태·가격 점검 */
export function fetchCheck(id: string, fetcher?: Fetcher): Promise<CheckRes | CallFail> {
  return getJson<CheckRes>(`/api/v2/products/${encodeURIComponent(id)}/check`, { fetcher });
}

/** #41d 🔴 쿠팡 쓰기 — 승인요청 */
export function requestApproval(id: string): Promise<ApprovalRes | CallFail> {
  return sendJson<ApprovalRes>("POST", `/api/v2/products/${encodeURIComponent(id)}/approval`, undefined);
}

/** #42 🔴 쿠팡 쓰기 — 상품 삭제(옵션 판매중지 → 삭제). confirm 은 사람이 다시 적은 상품ID */
export function deleteProduct(id: string, confirm: string): Promise<ProductDeleteRes | CallFail> {
  return sendJson<ProductDeleteRes>("DELETE", `/api/v2/products/${encodeURIComponent(id)}`, { confirm });
}
