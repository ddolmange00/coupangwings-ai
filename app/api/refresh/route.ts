import { lastCollectRun } from "@/lib/db";
import { dailySourcingState, startDailySourcing } from "@/lib/dailySourcing";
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
import { snapshotOpsLedger } from "@/lib/opsLedger";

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
  let collected = false;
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
      collected = result.seedsOk > 0;
    })
    .catch((error) => {
      state.lastError = `수집 실패 — ${error instanceof Error ? error.message : String(error)}`;
    })
    .finally(() => {
      state.promise = null;
      // 🔴 판매 데이터(주문·반품·매출) 적재 — 키워드 수집 성공 여부와 무관하게 매일 쌓는다.
      //    운영 화면(/ops)의 카테고리별 판매·실마진·반품률은 이 적재분만 읽는다. 실패는 사유를 로그에 남긴다.
      void snapshotOpsLedger("collection")
        .then((r) => {
          if (r.failures.length > 0) console.log(`[ops-snapshot] ${r.failures.join(" | ")}`);
        })
        .catch((e) => console.error(`[ops-snapshot] ${e instanceof Error ? e.message : String(e)}`));
      // 🔴 수집이 끝나면 **초안까지 이어 간다** — 18:00 수집이 키워드에서 끝나던 것을 여기서 잇는다.
      //    promise 를 비운 **뒤**에 불러야 한다: startDailySourcing 은 수집 중이면 시작하지 않는다.
      //    같은 날 이미 돌았으면 스스로 건너뛴다(collect_run tier='sourcing' 기준).
      if (collected) {
        void startDailySourcing({ trigger: "collection" }).then((r) => {
          if (!r.started) console.log(`[daily-sourcing] ${r.reason}`);
        });
      }
    });
  return { ok: true, started: true, reason: "전체 카테고리 소싱 파이프라인을 시작했습니다" };
}

/**
 * 🔴 미종료 행 정리는 **이 프로세스 안에 살아 있는 실행이 하나도 없을 때만** 한다.
 *    실측(2026-09-06 02:36): 수집이 끝나며 자동 소싱이 시작돼 collect_run 에 tier='sourcing' 행을 열었는데,
 *    화면이 폴링하는 GET 이 "수집 Promise 없음"만 보고 그 행을 '앱 종료로 중단'으로 닫았다(시작 176ms 뒤).
 *    끝날 때 UPDATE 가 덮어써 결과는 맞게 남지만, 도는 동안 화면·ranToday 가 거짓을 본다.
 */
const nothingRunning = () => !state.promise && !dailySourcingState().running;

export async function POST() {
  ensureSourcingDb();
  if (nothingRunning()) recoverInterruptedSourcingRuns();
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
