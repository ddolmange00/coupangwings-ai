import { fetchSku } from "$lib/api/skus";
import type { PageLoad } from "./$types";

/** S5 — #18 한 번(도매꾹 상세 조회 1건 + 저장된 대조). 대조 뒤에는 invalidate("app:sku") */
export const load: PageLoad = async ({ params, url, fetch, depends, parent }) => {
  depends("app:sku");
  const keyword = url.searchParams.get("keyword")?.trim() || null;
  const { me } = await parent();
  if (!me.ok || me.role === null) return { origin: params.origin, no: params.no, keyword, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { origin: params.origin, no: params.no, keyword, res: await fetchSku(params.origin, params.no, keyword, fetch) };
};
