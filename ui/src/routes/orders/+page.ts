import { fetchOrders } from "$lib/api/orders";
import { tabFrom } from "$lib/orders/labels";
import type { PageLoad } from "./$types";

/** S11 — 탭은 주소에, 4개 큐는 #42 한 번. 로그인 전에는 부르지 않는다 */
export const load: PageLoad = async ({ url, fetch, depends, parent }) => {
  depends("app:orders");
  const tab = tabFrom(url.searchParams.get("tab"));
  const { me } = await parent();
  if (!me.ok || me.role === null) return { tab, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { tab, res: await fetchOrders(fetch) };
};
