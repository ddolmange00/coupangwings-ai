import type { DatabaseSync } from "node:sqlite";
import type { JobState } from "../../../../ui/src/lib/api/contract/status.ts";
import type { DailySourcingState } from "../../../../lib/dailySourcing.ts";
import { readRunState, type RunState } from "../../../../lib/opsLedger.ts";
import type { CollectorState } from "../../../../lib/sourcingCollectionState.ts";
import { isInterruptedRun } from "../../../../lib/sourcingSchema.ts";

/**
 * #4 GET /api/v2/status 의 모양 변환 — 작업 3종(수집·매일 소싱·판매 적재)을 JobState 로.
 *
 * 🔴 GET 이라 부작용 0: 중단 행 정리(recoverInterruptedSourcingRuns)·캐시 무효화를 하지 않는다(옛 GET /api/refresh 와 다른 점).
 * 진행 중 여부는 **이 프로세스 메모리**가 진실이다 — DB 의 미종료 행은 앱이 죽은 흔적일 수 있어 "진행 중"으로 읽지 않는다.
 * 프로세스에 기록이 없으면(재시작 뒤) 마지막으로 **끝난** 실행 행(collect_run)에서 시각·건수를 읽는다.
 */

/** collect_run 한 행(읽기 전용) */
export interface CollectRunRow {
  started_at: string;
  finished_at: string | null;
  seeds_total: number;
  seeds_ok: number;
  seeds_failed: number;
  error_text: string | null;
}

/**
 * 해당 tier 의 마지막으로 **끝난** 실행. 표가 없으면 null. SELECT 만.
 * tier: keywords = 키워드 수집(lib/sourcingCollector.ts:1186) · sourcing = 매일 소싱(lib/dailySourcing.ts startDailySourcing)
 */
export function lastFinishedRun(db: DatabaseSync, tier: "keywords" | "sourcing"): CollectRunRow | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collect_run'").get()) return null;
  const row = db
    .prepare(
      `SELECT started_at, finished_at, seeds_total, seeds_ok, seeds_failed, error_text FROM collect_run
        WHERE tier = ? AND finished_at IS NOT NULL ORDER BY run_id DESC LIMIT 1`,
    )
    .get(tier) as CollectRunRow | undefined;
  return row ?? null;
}

/**
 * collect_run.error_text 는 실패 사유만 담지 않는다 — 수집은 진행 메모("큐레이션 수집 — 시장 N개…")를,
 * 매일 소싱은 결과 요약(고른 키워드·사유 문장)을 같은 칸에 적는다. 그래서 **중단**만 실패로 읽는다 —
 * 판정은 접두 표지(lib/sourcingSchema.ts isInterruptedRun)만 본다. 매일 소싱의 ranToday 와 같은 판정이다
 * ("중단" 글자 부분 일치는 "중단발 가발" 같은 키워드·단계별 멈춤 메모에 걸린다).
 */
const interrupted = (text: string | null) => (isInterruptedRun(text) ? text : null);

/** 키워드 수집 — lib/sourcingCollectionState.ts(프로세스 메모리) + 마지막으로 끝난 keywords 행 */
export function collectJob(state: CollectorState, last: CollectRunRow | null): JobState {
  const running = Boolean(state.promise);
  const progress = state.progress;
  // 이 프로세스가 돌린 실행이 있으면(progress) 그 실행의 사유가 진실이다. 재시작 뒤에는 DB 행으로 본다 —
  // 시드 전부 실패(seeds_ok 0, startCollection 의 lastError 규칙과 같다)·중단만 실패로 친다.
  const lastError = progress
    ? state.lastError
    : last
      ? last.seeds_ok === 0 && last.seeds_total > 0
        ? last.error_text ?? "모든 소싱 시드 수집에 실패했습니다"
        : interrupted(last.error_text)
      : null;
  // 도는 중에는 이번 실행의 값만 — 첫 진행 보고 전이면 null(직전 실행 숫자를 섞지 않는다)
  const counts = running || progress
    ? { done: progress?.unitsDone ?? null, total: progress?.unitsTotal ?? null, failed: progress?.unitsFailed ?? null }
    : { done: last?.seeds_ok ?? null, total: last?.seeds_total ?? null, failed: last?.seeds_failed ?? null };
  return {
    kind: "collect",
    jobId: null,
    target: null,
    label: "키워드 수집",
    running,
    phase: running ? (progress?.phase ?? "keywords") : null,
    ...counts,
    current: running ? (progress?.currentItem ?? null) : null,
    startedAt: running
      ? (progress?.startedAt ?? (state.lastStartedAt ? new Date(state.lastStartedAt).toISOString() : null))
      : (progress?.startedAt ?? last?.started_at ?? null),
    finishedAt: running ? null : (last?.finished_at ?? null),
    lastError,
  };
}

/** 매일 소싱 — lib/dailySourcing.ts dailySourcingState(프로세스 메모리) + 마지막으로 끝난 sourcing 행 */
export function dailyJob(state: DailySourcingState, last: CollectRunRow | null): JobState {
  const mine = state.startedAt !== null; // 이 프로세스가 돌린 실행이 있나
  const result = state.result;
  return {
    kind: "daily",
    jobId: null,
    target: null,
    label: "매일 소싱",
    running: state.running,
    // 매일 소싱은 단계 이름을 기록하지 않는다(DailySourcingState 에 없음) — 모르는 값은 null
    phase: null,
    // 완료 건수 = 돌린 키워드 수 · 전체 = 고른 키워드 수 · 실패 = 건너뛴 수(collect_run 에 적는 값과 같다, lib/dailySourcing.ts startDailySourcing)
    done: mine ? (result ? result.runs.length : null) : (last?.seeds_ok ?? null),
    total: mine ? (result ? result.keywordFirst.length + result.supplyFirst.length : null) : (last?.seeds_total ?? null),
    failed: mine ? (result ? result.skipped.length : null) : (last?.seeds_failed ?? null),
    current: state.running ? state.current : null,
    startedAt: mine ? state.startedAt : (last?.started_at ?? null),
    finishedAt: mine ? state.finishedAt : (last?.finished_at ?? null),
    lastError: mine ? state.error : interrupted(last?.error_text ?? null),
  };
}

/**
 * 판매 적재 — 진행 여부는 lib/opsLedger.ts opsSnapshotInFlight(프로세스 메모리)를 호출부가 넘기고,
 * 시각·실패는 ops_snapshot_run(readRunState)에서 읽는다.
 */
export function opsJob(running: boolean, runState: RunState | null): JobState {
  const last = runState?.lastFinished ?? null;
  return {
    kind: "ops",
    jobId: null,
    target: null,
    label: "판매 적재",
    running,
    phase: null,
    done: null,
    total: null,
    failed: last ? last.failures.length : null,
    current: null,
    startedAt: running ? (runState?.unfinished?.startedAt ?? null) : (last?.startedAt ?? null),
    finishedAt: running ? null : (last?.finishedAt ?? null),
    lastError: last && last.failures.length > 0 ? last.failures.join(" | ") : null,
  };
}

/** 판매 적재 실행 기록 — 표가 없으면(한 번도 적재 안 함) null. readRunState 는 SELECT 만 한다(lib/opsLedger.ts:781) */
export function opsRunState(db: DatabaseSync): RunState | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ops_snapshot_run'").get()) return null;
  return readRunState(db);
}
