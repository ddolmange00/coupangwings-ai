import { fetchProxyTasks, fetchStock } from "$lib/api/operations";
import { fetchOrders } from "$lib/api/orders";
import { modeFrom, viewFrom } from "$lib/orders/modes";
import type { PageLoad } from "./$types";

/**
 * S11 — 방식(?mode=)·탭(?tab=)은 주소에. 4개 큐는 #42 한 번 + 방식별 운영 자료 한 번.
 *   해외 구매대행 → 구매 할 일(진행 기록) · 해외 사입 → 재고(출고할 SKU 의 지금 수량). 로그인 전에는 부르지 않는다.
 * 🔴 구매 할 일은 #42 가 끝난 **뒤에** 부른다 — 같은 상품준비중 발주서를 쿠팡 캐시에서 받게(동시에 부르면 캐시가 비어 있을 때
 *    발주서 조회 두 건이 같은 순간 쿠팡에 가 429 를 맞는다). 재고는 쿠팡을 부르지 않아 함께 불러도 된다.
 */
export const load: PageLoad = async ({ url, fetch, depends, parent }) => {
  depends("app:orders");
  const mode = modeFrom(url.searchParams.get("mode"));
  const view = viewFrom(url.searchParams.get("tab"), mode);
  const { me } = await parent();
  if (!me.ok || me.role === null) {
    return { mode, view, res: { ok: false as const, reason: "로그인 전입니다", status: null }, proxy: null, stock: null };
  }
  const stockP = mode === "overseas_stock" ? fetchStock(fetch) : Promise.resolve(null);
  const res = await fetchOrders(fetch);
  const proxy = mode === "overseas_proxy" ? await fetchProxyTasks(fetch) : null;
  return { mode, view, res, proxy, stock: await stockP };
};
