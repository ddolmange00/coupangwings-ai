import { randomUUID } from "node:crypto";
import type { JobState } from "../../../../ui/src/lib/api/contract/status.ts";
import type { LookupDepth, LookupStep } from "../../../../ui/src/lib/api/contract/keywordDetail.ts";
import type { ExtractionProgress } from "../../../../lib/extractionRun.ts";

/**
 * 키워드 단위 작업(#15 lookup full·detail · #16 match)의 진행 기록부.
 *
 * 🔴 #15·#16 라우트와 #4 status 라우트는 Next 가 **다른 번들**로 만든다 — 모듈 변수는 서로 안 보인다.
 *    그래서 lib/sourcingCollectionState.ts · lib/extractionRun.ts 와 같이 globalThis 에 매단다.
 * 진행은 프로세스 메모리에만 둔다(결과는 각 단계가 DB 에 저장하고 #14 가 읽는다). 앱이 죽으면 그 작업은 끝난 것이다.
 */

export type KeywordJobKind = "lookup" | "match";

export interface KeywordJob {
  jobId: string;
  kind: KeywordJobKind;
  keyword: string;
  /** lookup 의 깊이. match 는 null */
  depth: LookupDepth | null;
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  /** 단계별 결과 — 끝난 단계만 ok 가 채워진다 */
  steps: LookupStep[];
  /** match 결과 건수(collectMatchForKeyword StageResult) — lookup 은 steps 로 센다 */
  counts: { done: number | null; total: number | null; failed: number | null };
  lastError: string | null;
}

/** 끝난 작업을 status 에 싣는 기간 — status.ts 계약(최근 10분) */
export const RECENT_MS = 10 * 60_000;
/** 기록부에서 지우는 나이 — 싣는 기간보다 넉넉히 */
const PRUNE_MS = 60 * 60_000;

const KEY = Symbol.for("kaibra.v2KeywordJobs");
const bag = globalThis as unknown as Record<symbol, Map<string, KeywordJob> | undefined>;
export const keywordJobs = (): Map<string, KeywordJob> => (bag[KEY] ??= new Map());

/** 같은 키워드·종류·깊이로 도는 작업(합류 대상) */
export function runningJob(kind: KeywordJobKind, keyword: string, depth: LookupDepth | null): KeywordJob | null {
  for (const job of keywordJobs().values()) {
    if (job.running && job.kind === kind && job.keyword === keyword && job.depth === depth) return job;
  }
  return null;
}

export function startJob(
  kind: KeywordJobKind,
  keyword: string,
  depth: LookupDepth | null,
  steps: LookupStep[],
  now = new Date(),
): KeywordJob {
  const jobs = keywordJobs();
  for (const [id, job] of jobs) {
    if (!job.running && job.finishedAt && now.getTime() - Date.parse(job.finishedAt) > PRUNE_MS) jobs.delete(id);
  }
  const job: KeywordJob = {
    jobId: `${kind}-${randomUUID()}`,
    kind,
    keyword,
    depth,
    running: true,
    startedAt: now.toISOString(),
    finishedAt: null,
    steps,
    counts: { done: null, total: null, failed: null },
    lastError: null,
  };
  jobs.set(job.jobId, job);
  return job;
}

/** 단계 하나의 결과를 적는다 */
export function settleStep(job: KeywordJob, step: LookupStep): void {
  job.steps = job.steps.map((s) => (s.step === step.step ? step : s));
}

export function finishJob(job: KeywordJob, patch: Partial<Pick<KeywordJob, "counts" | "lastError">> = {}, now = new Date()): void {
  Object.assign(job, patch);
  job.running = false;
  job.finishedAt = now.toISOString();
}

const LABEL: Record<KeywordJobKind, string> = { lookup: "상품 조회", match: "상품단위 대조" };
const DEPTH_LABEL: Record<LookupDepth, string> = { quick: "빠른 조회", full: "전체 소스", detail: "상세 확인" };

/**
 * 상세 확인(detail) 작업의 실제 실행은 lib/extractionRun.ts(products/extract)에 있다 — 그 진행에 맞춘 **사본**을 만든다.
 * 기록부는 고치지 않는다(GET #4 가 부르므로 부작용 0). 기록부를 맞추는 것은 POST 쪽 syncDetail 이다.
 */
export function viewJob(job: KeywordJob, progress: ExtractionProgress | null): KeywordJob {
  if (job.depth !== "detail" || !job.running) return job;
  const copy: KeywordJob = { ...job, steps: [...job.steps], counts: { ...job.counts } };
  if (!progress) {
    const reason = "상세 확인 진행 기록이 없습니다 — 앱이 다시 시작됐을 수 있습니다";
    settleStep(copy, { step: "detail", label: "상세 확인", ok: false, count: null, reason });
    finishJob(copy, { lastError: reason }, new Date(job.startedAt));
    return copy;
  }
  if (progress.running) return copy;
  const ok = progress.phase === "완료";
  const reason = ok ? null : (progress.reason ?? "상세 확인 실패(사유 미기록)");
  settleStep(copy, { step: "detail", label: "상세 확인", ok, count: ok ? progress.picked : null, reason });
  finishJob(copy, { lastError: reason }, new Date(progress.finishedAt ?? job.startedAt));
  return copy;
}

/** POST 쪽 — 기록부의 detail 작업을 extractionRun 진행에 맞춘다(끝났으면 끝낸다) */
export function syncDetail(job: KeywordJob, progress: ExtractionProgress | null): void {
  const view = viewJob(job, progress);
  if (view !== job) Object.assign(job, view);
}

/**
 * 기록부 → JobState(#4). 진행 중이거나 최근 10분 안에 끝난 것만.
 * 순수 함수 — 기록부·DB 를 고치지 않는다.
 */
export function keywordJobStates(
  jobs: Iterable<KeywordJob>,
  extraction: (keyword: string) => ExtractionProgress | null,
  now = new Date(),
): JobState[] {
  const out: JobState[] = [];
  for (const stored of jobs) {
    const progress = stored.depth === "detail" ? extraction(stored.keyword) : null;
    const job = viewJob(stored, progress);
    if (!job.running && job.finishedAt && now.getTime() - Date.parse(job.finishedAt) > RECENT_MS) continue;
    const settled = job.steps.filter((s) => s.ok !== null);
    const failedSteps = job.steps.filter((s) => s.ok === false);
    const pending = job.steps.find((s) => s.ok === null);
    const detail = job.depth === "detail" ? progress : null;
    out.push({
      kind: job.kind,
      jobId: job.jobId,
      target: job.keyword,
      label: job.depth ? `${LABEL[job.kind]} · ${DEPTH_LABEL[job.depth]}` : LABEL[job.kind],
      running: job.running,
      phase: detail ? detail.phase : job.running ? (pending?.label ?? null) : null,
      done: detail ? detail.opened : job.kind === "match" ? job.counts.done : settled.length,
      total: detail ? null : job.kind === "match" ? job.counts.total : job.steps.length,
      failed: detail ? null : job.kind === "match" ? job.counts.failed : failedSteps.length,
      current: job.running ? (detail ? detail.current : job.keyword) : null,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      lastError: job.lastError,
    });
  }
  return out;
}
