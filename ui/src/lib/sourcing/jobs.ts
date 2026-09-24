import type { JobState, StatusRes } from "../api/contract/status";

/**
 * S3 긴 작업(#15 full·detail · #16 대조)의 진행 — #5 SSE 가 싣는 작업 목록에서 이 키워드 것만 고른다. 순수 함수(시험 대상).
 * 내가 시작한 작업은 jobId 로, 다른 사람이 같은 키워드로 돌리는 작업은 target 으로 찾는다(같은 버튼을 두 번 누르지 않게).
 */
export function keywordJobs(status: StatusRes | null, keyword: string): JobState[] {
  if (status === null || !status.ok) return [];
  return status.jobs.filter((j) => (j.kind === "lookup" || j.kind === "match") && j.target === keyword);
}

export interface Waiting {
  id: string;
  /** SSE 목록에서 한 번이라도 봤나 — 시작 직후에는 아직 목록에 없을 수 있다(Rust 가 #4 를 주기적으로 읽는다) */
  seen: boolean;
}

/**
 * 기다리던 작업 정리 — running=false 가 되면 끝(job 에 결과·실패 사유).
 * 본 적 있는데 목록에서 사라졌으면(10분 창 밖) 끝난 것으로 본다(job null — 결과는 #14 저장분에 있다).
 * 아직 한 번도 못 봤으면 계속 기다린다.
 */
export function settleJobs(
  jobs: readonly JobState[],
  waiting: readonly Waiting[],
): { waiting: Waiting[]; finished: { id: string; job: JobState | null }[] } {
  const still: Waiting[] = [];
  const finished: { id: string; job: JobState | null }[] = [];
  for (const w of waiting) {
    const job = jobs.find((j) => j.jobId === w.id) ?? null;
    if (job === null) {
      if (w.seen) finished.push({ id: w.id, job: null });
      else still.push(w);
    } else if (job.running) still.push({ id: w.id, seen: true });
    else finished.push({ id: w.id, job });
  }
  return { waiting: still, finished };
}

/** 버튼을 막을 작업 종류 — 이 키워드로 돌고 있는 것 */
export function runningKinds(jobs: readonly JobState[]): { lookup: boolean; match: boolean } {
  return {
    lookup: jobs.some((j) => j.kind === "lookup" && j.running),
    match: jobs.some((j) => j.kind === "match" && j.running),
  };
}
