import { fetchLlmStatus, fetchNotes, fetchPlaybook, fetchRoadmap } from "$lib/api/partner";
import type { PageLoad } from "./$types";

/** S13 — 엔진·로드맵·메모·참고사항을 한 번에. 로그인 전에는 부르지 않는다 */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:partner");
  const { me } = await parent();
  const guest = { ok: false as const, reason: "로그인 전입니다", status: null };
  if (!me.ok || me.role === null) return { llm: guest, roadmap: guest, notes: guest, playbook: guest };
  const [llm, roadmap, notes, playbook] = await Promise.all([fetchLlmStatus(fetch), fetchRoadmap(fetch), fetchNotes(fetch), fetchPlaybook(fetch)]);
  return { llm, roadmap, notes, playbook };
};
