import { lastCollectRun } from "@/lib/db";
import { invalidate } from "@/lib/coupangCache";
import { ensureSourcingDb, recoverInterruptedSourcingRuns } from "@/lib/sourcingCollector";
import { sourcingCollectionState as state } from "@/lib/sourcingCollectionState";
import { nothingRunning, requestCollection } from "@/lib/collectionStart";

export const dynamic = "force-dynamic";

/** 수집 시작 — 로직은 lib/collectionStart.ts(새 화면 POST /api/v2/collect 와 한 벌). scripts/collect-keywords.mjs 가 부른다. */
export async function POST() {
  return Response.json(requestCollection());
}

let lastSeenFinishedAt: string | null = null;

export async function GET() {
  ensureSourcingDb();
  if (nothingRunning()) recoverInterruptedSourcingRuns();
  const last = lastCollectRun();
  let invalidated = 0;
  if (last.ok && !last.data.running && last.data.finishedAt) {
    if (lastSeenFinishedAt !== null && lastSeenFinishedAt !== last.data.finishedAt) {
      invalidated = invalidate("sourcing");
    }
    lastSeenFinishedAt = last.data.finishedAt;
  }
  const saved = last.ok ? last.data : null;
  const progress = state.progress;
  return Response.json({
    ok: last.ok,
    running: Boolean(state.promise) || Boolean(saved?.running),
    finishedAt: saved?.finishedAt ?? null,
    startedAt: progress?.startedAt ?? saved?.startedAt ?? null,
    tier: saved?.tier ?? null,
    phase: state.promise ? (progress?.phase ?? "keywords") : null,
    seedsTotal: progress?.seedsTotal ?? saved?.seedsTotal ?? 0,
    seedsOk: progress?.seedsOk ?? saved?.seedsOk ?? 0,
    seedsFailed: progress?.seedsFailed ?? saved?.seedsFailed ?? 0,
    unitsTotal: progress?.unitsTotal ?? saved?.seedsTotal ?? 0,
    unitsDone: progress?.unitsDone ?? saved?.seedsOk ?? 0,
    unitsFailed: progress?.unitsFailed ?? saved?.seedsFailed ?? 0,
    rowsWritten: progress?.rowsWritten ?? saved?.rowsWritten ?? 0,
    classified: progress?.classified ?? 0,
    classificationTotal: progress?.classificationTotal ?? 0,
    currentItem: state.promise ? (progress?.currentItem ?? null) : null,
    scopeFocus: state.scopeFocus,
    refreshVersion: state.refreshVersion,
    events: state.promise ? state.events.slice(-8) : [],
    reason: last.ok ? "" : last.reason,
    previousError: state.lastError ?? saved?.errorText ?? null,
    invalidated,
  });
}
