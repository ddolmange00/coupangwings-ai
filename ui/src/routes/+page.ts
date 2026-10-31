import { getJson, sendJson } from "$lib/api/client";
import type { TodayRes } from "$lib/api/contract/today";
import type { PageLoad } from "./$types";

export interface BriefCount {
  value: number | null;
  reason: string | null;
}

export interface BriefingRes {
  ok: true;
  asOf: string;
  limit: number;
  approval: BriefCount;
  approved: BriefCount;
  listed: BriefCount;
  held: BriefCount;
  autoDrop: BriefCount;
  keywords: { passed: number | null; lastScoredAt: string | null; reason: string | null };
  collection: { startedAt: string | null; finishedAt: string | null; error: string | null; reason: string | null };
  llm: { provider: string; available: boolean; pending: number; model: string | null; reason: string | null };
  attention: { id: string; title: string; reason: string; kind: string }[];
}

/**
 * 브리핑 — 숫자와 손볼 목록. 상품 더미를 여기 두지 않는다.
 * 승인 대기 컷은 이 화면을 열 때 다시 기록한다.
 */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:desk");
  const { me } = await parent();
  if (!me.ok || me.role === null) {
    const reason = "로그인 전입니다";
    return { briefing: { ok: false as const, reason, status: null }, today: { ok: false as const, reason, status: null } };
  }
  await sendJson<BriefingRes>("POST", "/api/v2/drafts/shortlist", {}, { fetcher: fetch });
  const [briefing, today] = await Promise.all([
    getJson<BriefingRes>("/api/v2/briefing", { fetcher: fetch }),
    getJson<TodayRes>("/api/v2/today", { fetcher: fetch }),
  ]);
  return { briefing, today };
};
