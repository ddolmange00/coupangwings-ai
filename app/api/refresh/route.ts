import { NextRequest } from "next/server";
import { lastCollectRun, lastCompletedCollectTier } from "@/lib/db";
import { invalidate } from "@/lib/coupangCache";
import {
  ensureSourcingDb,
  recoverInterruptedSourcingRuns,
  runSourcingCollection,
  type CollectionProgress,
} from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

const DEDUPE_MS = 60_000;
const STATE_KEY = Symbol.for("kaibra.sourcingCollection");

interface WorkerEvent {
  at: string;
  phase: string;
  item: string;
}

interface CollectorState {
  promise: Promise<void> | null;
  lastStartedAt: number;
  lastError: string | null;
  progress: CollectionProgress | null;
  /** 최근 처리 항목 피드 — 작업 현황 패널의 "지금 얘가 이거 하고 있구나" 근거 */
  events: WorkerEvent[];
}

const globalState = globalThis as unknown as Record<symbol, CollectorState | undefined>;
const state: CollectorState = (globalState[STATE_KEY] ??= {
  promise: null,
  lastStartedAt: 0,
  lastError: null,
  progress: null,
  events: [],
});
// 구 프로세스 상태에 events 가 없을 수 있다(hot reload) — 항상 배열을 보장한다
state.events ??= [];

function dayKey(value: number | Date): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function startCollection() {
  if (state.promise) {
    return { ok: true, started: false, reason: "이미 수집 중입니다" };
  }
  state.lastStartedAt = Date.now();
  state.lastError = null;
  state.progress = null;
  state.events = [];
  state.promise = runSourcingCollection((progress) => {
    state.progress = progress;
    // 처리 항목이 바뀔 때만 피드에 쌓는다 — 같은 항목의 중간 emit 은 잡음이다
    const item = progress.currentItem;
    if (item && state.events.at(-1)?.item !== item) {
      state.events.push({ at: new Date().toISOString(), phase: progress.phase, item });
      if (state.events.length > 30) state.events.splice(0, state.events.length - 30);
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

export async function POST(req: NextRequest) {
  ensureSourcingDb();
  if (!state.promise) recoverInterruptedSourcingRuns();
  const auto = req.nextUrl.searchParams.get("auto") === "1";
  const now = Date.now();
  if (state.promise || now - state.lastStartedAt < DEDUPE_MS) {
    return Response.json({ ok: true, started: false, reason: "이미 수집 중이거나 방금 실행했습니다" });
  }

  const last = lastCollectRun();
  if (last.ok && last.data.running) {
    return Response.json({ ok: true, started: false, reason: "진행 중인 수집 이력이 있습니다" });
  }
  const completed = auto ? lastCompletedCollectTier("signals") : null;
  if (auto && completed?.ok && completed.data.finishedAt) {
    const finished = Date.parse(completed.data.finishedAt);
    if (Number.isFinite(finished) && dayKey(finished) === dayKey(now)) {
      return Response.json({
        ok: true,
        started: false,
        reason: `오늘(${dayKey(now)}) 이미 수집했습니다`,
      });
    }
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
    events: state.promise ? state.events.slice(-8) : [],
    reason: last.ok ? "" : last.reason,
    previousError: state.lastError ?? saved?.errorText ?? null,
    invalidated,
  });
}
