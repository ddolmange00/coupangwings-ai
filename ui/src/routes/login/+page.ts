import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import type { PageLoad } from "./$types";

/**
 * 공개 포트 게이트웨이가 로그인 전 화면 요청을 여기로 보낸다(303 → /v2/login). 로그인 전이면 +layout.svelte 가
 * 로그인 게이트만 그리므로 이 load 는 로그인한 뒤에만 돈다 — 그때는 오늘 화면으로 보낸다.
 */
export const load: PageLoad = async ({ parent }) => {
  const { me } = await parent();
  if (me.ok && me.role !== null) redirect(307, resolve("/"));
  return {};
};
