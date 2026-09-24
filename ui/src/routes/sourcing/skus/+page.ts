import { fetchSkuList } from "$lib/api/skus";
import type { SkuLane, SkuSort } from "$lib/api/contract/skus";
import type { PageLoad } from "./$types";

const LANES: readonly SkuLane[] = ["pass", "below", "unpriced"];

/** S4 — 레인·정렬은 주소에, 첫 진입 요청 1회(#17). 로그인 전에는 부르지 않는다 */
export const load: PageLoad = async ({ url, fetch, depends, parent }) => {
  depends("app:skus");
  const lane = LANES.find((l) => l === url.searchParams.get("lane")) ?? "pass";
  const sort: SkuSort = url.searchParams.get("sort") === "rate" ? "rate" : "unit";
  const { me } = await parent();
  if (!me.ok || me.role === null) return { lane, sort, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { lane, sort, res: await fetchSkuList(lane, sort, fetch) };
};
