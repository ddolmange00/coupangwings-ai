import { fetchDrafts } from "$lib/api/drafts";
import type { PageLoad } from "./$types";

/**
 * 오늘 데스크 — 검수 대기(ai_reviewed)와 자동 탈락(dropped)만 읽는다. 둘 다 저장분이고 쿠팡을 부르지 않는다.
 * 카드 한 건의 상세·미리보기는 화면에서 그 카드를 연 뒤에 읽는다.
 */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:desk");
  const { me } = await parent();
  if (!me.ok || me.role === null) {
    const reason = "로그인 전입니다";
    const no = { ok: false as const, reason, status: null };
    return { queue: no, dropped: no };
  }
  const [queue, dropped] = await Promise.all([
    fetchDrafts("ai_reviewed", null, fetch),
    fetchDrafts("dropped", null, fetch),
  ]);
  return { queue, dropped };
};
