import { lastCollectRun } from "@/lib/db";
import { invalidate } from "@/lib/coupangCache";
import {
  ensureSourcingDb,
  recoverInterruptedSourcingRuns,
  runSourcingCollection,
} from "@/lib/sourcingCollector";
import {
  recordCollectionProgress,
  sourcingCollectionState as state,
} from "@/lib/sourcingCollectionState";

export const dynamic = "force-dynamic";

const DEDUPE_MS = 60_000;

function startCollection() {
  if (state.promise) {
    return { ok: true, started: false, reason: "이미 수집 중입니다" };
  }
  state.lastStartedAt = Date.now();
  state.lastError = null;
  state.progress = null;
  state.events = [];
  state.scopeFocus = null;
  let keywordsInvalidated = false;
  state.promise = runSourcingCollection((progress) => {
    recordCollectionProgress(progress);
    if (!keywordsInvalidated && progress.phase !== "keywords") {
      invalidate("sourcing");
      state.refreshVersion += 1;
      keywordsInvalidated = true;
    }
  })
    .then((result) => {
      invalidate("sourcing");
      if (result.seedsOk === 0) {
        state.lastError = result.notes.join(" | ") || "모든 소싱 시드 수집에 실패했습니다";
      } else if (result.downstreamFailed > 0) {
        state.lastError = `후속 수집 일부 실패 ${result.downstreamFailed}건 — 수집 이력에서 사유를 확인하십시오`;
      }
    })
    .catch((error) => {
      state.lastError = `수집 실패 — ${error instanceof Error ? error.message : String(error)}`;
    })
    .finally(() => {
      state.promise = null;
    });
  return { ok: true, started: true, reason: "전체 카테고리 소싱 파이프라인을 시작했습니다" };
}

export async function POST() {
  ensureSourcingDb();
  if (!state.promise) recoverInterruptedSourcingRuns();
  const now = Date.now();
  if (state.promise || now - state.lastStartedAt < DEDUPE_MS) {
    return Response.json({ ok: true, started: false, reason: "이미 수집 중이거나 방금 실행했습니다" });
  }

  const last = lastCollectRun();
  if (last.ok && last.data.running) {
    return Response.json({ ok: true, started: false, reason: "진행 중인 수집 이력이 있습니다" });
  }
  return Response.json({ ...startCollection(), previousError: state.lastError });
}

let lastSeenFinishedAt: string | null = null;

export async function GET() {
  ensureSourcingDb();
  if (!state.promise) recoverInterruptedSourcingRuns();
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
