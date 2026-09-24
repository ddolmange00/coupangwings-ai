import { fetchToday } from "$lib/api/today";
import type { PageLoad } from "./$types";

/** S1 — 첫 진입 요청 1회(#7). [새로고침]은 #6 캐시 비우기 뒤 invalidate("app:today") */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:today");
  // 로그인 전(게이트)에는 부르지 않는다 — S0 완료 조건 ①
  const { me } = await parent();
  if (!me.ok || me.role === null) return { res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { res: await fetchToday(fetch) };
};
