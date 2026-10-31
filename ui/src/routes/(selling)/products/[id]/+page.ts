import { fetchProduct } from "$lib/api/products";
import type { PageLoad } from "./$types";

/** S10 — #38 한 번. 쓰기 뒤에는 invalidate("app:product") */
export const load: PageLoad = async ({ params, fetch, depends, parent }) => {
  depends("app:product");
  const { me } = await parent();
  if (!me.ok || me.role === null) return { id: params.id, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { id: params.id, res: await fetchProduct(params.id, fetch) };
};
