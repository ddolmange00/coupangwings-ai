import { sendJson } from "$lib/api/client";
import type { DraftListRow, DraftsRes } from "$lib/api/contract/drafts";
import type { PageLoad } from "./$types";

interface AsideRow {
  id: string;
  title: string;
  reviewExcerpt: string | null;
}

interface ShortlistBody {
  ok: true;
  asOf: string;
  limit: number;
  rows: DraftListRow[];
  held: { id: string; title: string; reason: string }[];
  dropped: { id: string; title: string; reason: string }[];
  counts: { shortlist: number; held: number; autoDrop: number; approved: number; listed: number; ready: number };
}

/**
 * AI 소싱 — 상위 N건만. 열 때 컷을 다시 기록한다(행은 지우지 않음).
 */
export const load: PageLoad = async ({ fetch, depends, parent }) => {
  depends("app:desk");
  const { me } = await parent();
  const no = { ok: false as const, reason: "로그인 전입니다", status: null as number | null };
  if (!me.ok || me.role === null) return { queue: no, dropped: no, limit: null as number | null };
  const res = await sendJson<ShortlistBody>("POST", "/api/v2/drafts/shortlist", {}, { fetcher: fetch });
  if (!res.ok) return { queue: res, dropped: res, limit: null };
  const queue: DraftsRes = {
    ok: true,
    asOf: res.asOf,
    status: "ai_reviewed",
    q: null,
    counts: {
      draft: 0,
      ai_reviewed: res.counts.shortlist,
      ready: res.counts.ready,
      held: res.counts.held,
      approved: res.counts.approved,
      listed: res.counts.listed,
      dropped: res.counts.autoDrop,
      trashed: 0,
    },
    rows: res.rows,
    total: res.rows.length,
    truncated: false,
    lastRun: null,
  };
  const aside: AsideRow[] = [
    ...res.dropped.map((r) => ({ id: r.id, title: r.title, reviewExcerpt: `탈락 · ${r.reason}` })),
    ...res.held.map((r) => ({ id: r.id, title: r.title, reviewExcerpt: `보류 · ${r.reason}` })),
  ];
  return {
    queue,
    dropped: { ok: true as const, asOf: res.asOf, rows: aside },
    limit: res.limit,
  };
};
