import { fetchCriteria, fetchMarkets, fetchRuns } from "$lib/api/setup";
import type { PageLoad } from "./$types";

/**
 * S6 — 조건·실행 기록은 바로, 수집 시장은 뒤따라(쿠팡 카테고리 트리를 푸느라 처음 한 번 느릴 수 있다 — 화면을 붙들지 않는다).
 * 로그인 전에는 부르지 않는다.
 */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:setup");
  const { me } = await parent();
  const guest = { ok: false as const, reason: "로그인 전입니다", status: null };
  if (!me.ok || me.role === null) return { criteria: guest, runs: guest, markets: Promise.resolve(guest) };
  const markets = fetchMarkets(fetch);
  const [criteria, runs] = await Promise.all([fetchCriteria(fetch), fetchRuns(fetch)]);
  return { criteria, runs, markets };
};
