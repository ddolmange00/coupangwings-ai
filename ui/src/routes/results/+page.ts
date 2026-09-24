import { fetchSales, fetchSettlement, fetchTax } from "$lib/api/results";
import { parseResults } from "$lib/results/labels";
import type { PageLoad } from "./$types";

/** S12 — 탭·기간·묶음·정렬·선택 기간은 주소에. 지금 탭 하나만 부른다. 로그인 전에는 부르지 않는다 */
export const load: PageLoad = async ({ url, fetch, depends, parent }) => {
  depends("app:results");
  const q = parseResults(url.searchParams);
  const { me } = await parent();
  const guest = { ok: false as const, reason: "로그인 전입니다", status: null };
  if (!me.ok || me.role === null) return { q, sales: null, settlement: null, tax: null, guest };
  return {
    q,
    guest: null,
    sales: q.tab === "sales" ? await fetchSales(q.period, q.group, q.at, fetch) : null,
    settlement: q.tab === "settlement" ? await fetchSettlement(fetch) : null,
    tax: q.tab === "tax" ? await fetchTax(fetch) : null,
  };
};
