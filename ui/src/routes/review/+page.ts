import { fetchDrafts } from "$lib/api/drafts";
import { statusFrom } from "$lib/review/labels";
import type { PageLoad } from "./$types";

/** S7 — 상태·검색어가 주소에 있고(뒤로가기 복원), 첫 진입 요청 1회(#28) */
export const load: PageLoad = async ({ url, fetch, depends, parent }) => {
  depends("app:review");
  const { me } = await parent();
  const signedIn = me.ok && me.role !== null;
  const status = statusFrom(url.searchParams.get("status"));
  const q = url.searchParams.get("q")?.trim().slice(0, 100) || null;
  if (!signedIn) return { status, q, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { status, q, res: await fetchDrafts(status, q, fetch) };
};
