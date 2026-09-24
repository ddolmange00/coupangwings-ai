import { fetchMe } from "$lib/api/session";
import type { LayoutLoad } from "./$types";

/** SPA — 서버 렌더·미리 만들기 없음(정적 index.html 하나로 모든 경로를 받는다). */
export const ssr = false;
export const prerender = false;

/**
 * 모든 화면의 관문 — #1 이름 확인 하나만 부른다. 이름이 null 이면 +layout.svelte 가 게이트만 그린다.
 * 🔴 화면(자식 라우트)의 load 는 `const { me } = await parent()` 로 이름을 확인하고, 이름이 없으면 아무것도 부르지 않는다
 *    (S0 완료 조건 ① 이름 전 데이터 요청 0건). 이름 저장 뒤 invalidate("app:me") 로 여기부터 다시 돈다.
 */
export const load: LayoutLoad = async ({ fetch, depends }) => {
  depends("app:me");
  return { me: await fetchMe(fetch) };
};
