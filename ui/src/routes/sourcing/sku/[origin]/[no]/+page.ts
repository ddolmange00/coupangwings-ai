import { fetchOverseasSku, fetchSku } from "$lib/api/skus";
import type { PageLoad } from "./$types";

const OVERSEAS = ["1688", "temu", "aliexpress"];

/**
 * S5 — 국내 도매는 #18(도매꾹 상세 1건 + 저장된 대조), 해외는 #18b(저장된 스냅샷 + 저장된 국내 시세, 외부 호출 0).
 * 대조·시세 조회 뒤에는 invalidate("app:sku")
 */
export const load: PageLoad = async ({ params, url, fetch, depends, parent }) => {
  depends("app:sku");
  const keyword = url.searchParams.get("keyword")?.trim() || null;
  const base = { origin: params.origin, no: params.no, keyword };
  const { me } = await parent();
  const guest = { ok: false as const, reason: "로그인 전입니다", status: null };
  if (!me.ok || me.role === null) return { ...base, overseas: null, res: guest };
  if (OVERSEAS.includes(params.origin)) {
    const overseas = keyword
      ? await fetchOverseasSku(params.origin, params.no, keyword, fetch)
      : { ok: false as const, reason: "발견 키워드가 없어 상품 스냅샷을 찾을 수 없습니다 — 키워드 화면의 SKU 후보에서 다시 여십시오", status: 400 };
    return { ...base, overseas, res: null };
  }
  return { ...base, overseas: null, res: await fetchSku(params.origin, params.no, keyword, fetch) };
};
