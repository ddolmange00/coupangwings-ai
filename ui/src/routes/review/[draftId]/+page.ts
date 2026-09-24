import { fetchDraft } from "$lib/api/drafts";
import type { PageLoad } from "./$types";

/** S8 — 초안 한 건(#29) 한 번. 판정·편집 뒤에는 invalidate("app:draft") 로 다시 읽는다 */
export const load: PageLoad = async ({ params, fetch, depends }) => {
  depends("app:draft");
  return { id: params.draftId, res: await fetchDraft(params.draftId, fetch) };
};
