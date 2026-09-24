import { fetchAuthMe } from "$lib/api/auth";
import type { LayoutLoad } from "./$types";

/** SPA — 서버 렌더·미리 만들기 없음(정적 index.html 하나로 모든 경로를 받는다). */
export const ssr = false;
export const prerender = false;

/**
 * 모든 화면의 관문 — "지금 누구인가"(auth/me) 하나만 부른다(ui/README.md E-2).
 *   주인 포트(대표님 기기) → owner · 공개 포트 로그인 뒤 → partner · 로그인 전 → null(+layout.svelte 가 로그인 게이트만 그린다)
 * 🔴 화면(자식 라우트)의 load 는 `const { me } = await parent()` 로 역할을 확인하고, role 이 null 이면 아무것도 부르지 않는다
 *    (로그인 전 데이터 요청 0건). 로그인·로그아웃·승인 입장 뒤 invalidate("app:me") 로 여기부터 다시 돈다.
 */
export const load: LayoutLoad = async ({ fetch, depends }) => {
  depends("app:me");
  return { me: await fetchAuthMe(fetch) };
};
