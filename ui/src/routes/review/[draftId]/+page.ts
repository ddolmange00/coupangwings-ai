import { fetchDraft } from "$lib/api/drafts";
import type { PageLoad } from "./$types";

/** S8 — 초안 한 건(#29) 한 번. 판정·편집 뒤에는 invalidate("app:draft") 로 다시 읽는다 */
export const load: PageLoad = async ({ params, fetch, depends, parent }) => {
  depends("app:draft");
  const { me } = await parent();
  if (!me.ok || me.role === null) return { id: params.draftId, res: { ok: false as const, reason: "로그인 전입니다", status: null } };
  return { id: params.draftId, res: await fetchDraft(params.draftId, fetch) };
};
