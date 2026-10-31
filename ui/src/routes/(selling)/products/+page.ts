import { fetchProducts } from "$lib/api/products";
import { filterFrom, modeTabFrom } from "$lib/products/labels";
import type { PageLoad } from "./$types";

/** S9 — 방식 탭·필터·검색어는 주소에(뒤로가기 복원), 첫 진입 요청 1회(#37). 로그인 전에는 부르지 않는다 */
export const load: PageLoad = async ({ url, fetch, depends, parent }) => {
  depends("app:products");
  const filter = filterFrom(url.searchParams.get("filter"));
  const mode = modeTabFrom(url.searchParams.get("mode"));
  const q = url.searchParams.get("q")?.trim().slice(0, 100) || null;
  const { me } = await parent();
  if (!me.ok || me.role === null) return { filter, mode, q, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { filter, mode, q, res: await fetchProducts(filter, q, fetch, mode) };
};
