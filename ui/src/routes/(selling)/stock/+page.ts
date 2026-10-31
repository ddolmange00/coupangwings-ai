import { fetchStock } from "$lib/api/operations";
import type { PageLoad } from "./$types";

/** 사입 재고 — 재고 장부 한 번(GET /api/v2/operations/stock). 로그인 전에는 부르지 않는다 */
export const load: PageLoad = async ({ fetch, depends, parent, url }) => {
  depends("app:stock");
  const { me } = await parent();
  const filter = url.searchParams.get("filter");
  if (!me.ok || me.role === null) return { filter, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { filter, res: await fetchStock(fetch) };
};
