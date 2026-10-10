import { fetchToday } from "$lib/api/today";
import { fetchHomeSummary } from "$lib/today/summary";
import type { PageLoad } from "./$types";

/**
 * S1 — 첫 진입 요청: 오늘(#7) 1회 → 이어서 방식별 요약 1회. [새로고침]은 #6 캐시 비우기 뒤 invalidate("app:today").
 * 요약은 기다리지 않고 약속(promise)으로 넘긴다 — 화면은 오늘 목록을 먼저 그리고 방식 줄·방식 할 일은 도착하면 채운다.
 * 둘을 동시에 부르지 않는다: 둘 다 쿠팡을 부를 수 있고 동시 호출은 429(app/api/v2/today 주석).
 */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:today");
  // 로그인 전(게이트)에는 부르지 않는다 — S0 완료 조건 ①
  const { me } = await parent();
  if (!me.ok || me.role === null) {
    const reason = "로그인 전입니다";
    return { res: { ok: false as const, reason, status: null }, summary: Promise.resolve({ ok: false as const, reason, status: null }) };
  }
  const res = await fetchToday(fetch);
  return { res, summary: fetchHomeSummary(fetch) };
};
