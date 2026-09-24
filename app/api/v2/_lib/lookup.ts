import type { LookupDepth, LookupStep, LookupStepName } from "../../../../ui/src/lib/api/contract/keywordDetail.ts";
import type { ExtractionProgress } from "../../../../lib/extractionRun.ts";
import { finishJob, keywordJobs, runningJob, settleStep, startJob, syncDetail, type KeywordJob } from "./jobs.ts";

/**
 * #15 상품 조회 · #16 상품단위 대조의 진행 — 실제 조회는 **기존 라우트 동작 그대로**(runners 가 감싼다, ./runners.ts).
 * 이 파일은 깊이별 조합·작업 기록부·결과 모양만 맡는다 — 테스트는 가짜 runners 로 돈다(외부 호출 0).
 */

/** 단계 하나의 결과 */
export interface StepOutcome {
  ok: boolean;
  count: number | null;
  reason: string | null;
}

export interface LookupRunners {
  /** 다중 소스 — app/api/multi-source/route.ts POST(mode quick·full). refresh=true 면 캐시가 살아 있어도 다시 조회 */
  source(keyword: string, mode: "quick" | "full", refresh: boolean): Promise<StepOutcome>;
  /** 시장가 — app/api/market-refresh/route.ts POST */
  market(keyword: string): Promise<StepOutcome>;
  /** 공급 수 — app/api/supply-refresh/route.ts POST */
  supply(keyword: string): Promise<StepOutcome>;
  /** 상세 확인 시작 — app/api/products/extract/route.ts POST(백그라운드로 돌고 즉시 돌아온다) */
  detail(keyword: string): Promise<StepOutcome & { started: boolean }>;
  /** 상품단위 대조 — app/api/keyword-match-run/route.ts POST(30~90초) */
  match(keyword: string): Promise<StepOutcome & { total: number | null; failed: number | null }>;
  /** 상세 확인 진행(lib/extractionRun.ts readRun) */
  extraction(keyword: string): ExtractionProgress | null;
}

const STEP_LABEL: Record<LookupStepName, string> = {
  source: "다중 소스",
  market: "시장가",
  supply: "공급 수",
  detail: "상세 확인",
};

const pendingStep = (step: LookupStepName): LookupStep => ({ step, label: STEP_LABEL[step], ok: null, count: null, reason: null });
const settled = (step: LookupStepName, outcome: StepOutcome): LookupStep => ({
  step,
  label: STEP_LABEL[step],
  ok: outcome.ok,
  count: outcome.count,
  reason: outcome.reason,
});

/** 단계가 던져도 삼키지 않고 그 단계의 실패 사유로 바꾼다 — 한 단계 실패가 다른 단계 결과를 지우지 않게 */
async function guarded(run: () => Promise<StepOutcome>): Promise<StepOutcome> {
  try {
    return await run();
  } catch (error) {
    return { ok: false, count: null, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** quick·full 이 함께 도는 단계 — 다중 소스 + 시장가 + 공급 수(옛 키워드 상세가 진입 때 자동으로 돌리던 두 조회, C-4 로 버튼으로 옮김) */
function plannedSteps(depth: LookupDepth): LookupStepName[] {
  return depth === "detail" ? ["detail"] : ["source", "market", "supply"];
}

function runStep(step: LookupStepName, depth: LookupDepth, keyword: string, refresh: boolean, runners: LookupRunners) {
  if (step === "source") return guarded(() => runners.source(keyword, depth === "full" ? "full" : "quick", refresh));
  if (step === "market") return guarded(() => runners.market(keyword));
  return guarded(() => runners.supply(keyword));
}

export interface LookupResult {
  jobId: string | null;
  started: boolean;
  steps: LookupStep[];
}

/**
 * 깊이별 조회.
 *   quick  — 세 단계를 병렬로 돌리고 끝난 결과를 돌려준다(수 초).
 *   full   — 작업을 기록부에 올리고 즉시 jobId 를 돌려준다. 세 단계는 백그라운드로 돌며 끝나는 대로 기록부에 적힌다.
 *   detail — products/extract 를 시작한다(그쪽이 백그라운드로 돈다). 진행은 extractionRun 을 #4 가 읽는다.
 * 같은 키워드·깊이가 이미 돌면 새로 시작하지 않고 그 작업에 합류한다(started=false).
 */
export async function runLookup(
  keyword: string,
  depth: LookupDepth,
  refresh: boolean,
  runners: LookupRunners,
  now = new Date(),
): Promise<LookupResult> {
  if (depth === "quick") {
    const steps = await Promise.all(
      plannedSteps("quick").map(async (step) => settled(step, await runStep(step, "quick", keyword, refresh, runners))),
    );
    return { jobId: null, started: true, steps };
  }

  // 기록부의 detail 작업은 실제 실행(extractionRun)에 맞춘 뒤 합류 여부를 본다
  for (const job of keywordJobs().values()) {
    if (job.depth === "detail" && job.keyword === keyword) syncDetail(job, runners.extraction(keyword));
  }
  const joined = runningJob("lookup", keyword, depth);
  if (joined) return { jobId: joined.jobId, started: false, steps: joined.steps };

  if (depth === "detail") {
    let outcome: StepOutcome & { started: boolean };
    try {
      outcome = await runners.detail(keyword);
    } catch (error) {
      outcome = { ok: false, started: false, count: null, reason: error instanceof Error ? error.message : String(error) };
    }
    const job = startJob("lookup", keyword, "detail", [pendingStep("detail")], now);
    if (!outcome.ok) {
      settleStep(job, settled("detail", outcome));
      finishJob(job, { lastError: outcome.reason });
    }
    // started=false 는 다른 입구(옛 화면의 자동 추출)가 이미 같은 키워드를 돌리는 중 — 이 작업이 그 실행을 비춘다
    return { jobId: job.jobId, started: outcome.ok && outcome.started, steps: job.steps };
  }

  const job = startJob("lookup", keyword, "full", plannedSteps("full").map(pendingStep), now);
  void runFullInBackground(job, keyword, refresh, runners);
  return { jobId: job.jobId, started: true, steps: job.steps };
}

async function runFullInBackground(job: KeywordJob, keyword: string, refresh: boolean, runners: LookupRunners): Promise<void> {
  await Promise.all(
    plannedSteps("full").map(async (step) => {
      settleStep(job, settled(step, await runStep(step, "full", keyword, refresh, runners)));
    }),
  );
  const failed = job.steps.filter((s) => s.ok === false);
  finishJob(job, { lastError: failed.length ? failed.map((s) => `${s.label}: ${s.reason ?? "사유 미기록"}`).join(" | ") : null });
}

export interface MatchStartResult {
  jobId: string;
  started: boolean;
}

/** #16 — 상품단위 대조를 작업으로 올리고 즉시 jobId 를 돌려준다. 결과는 product_match 에 저장되고 #14 가 읽는다. */
export function startMatch(keyword: string, runners: LookupRunners, now = new Date()): MatchStartResult {
  const joined = runningJob("match", keyword, null);
  if (joined) return { jobId: joined.jobId, started: false };
  const job = startJob("match", keyword, null, [], now);
  void (async () => {
    try {
      const r = await runners.match(keyword);
      finishJob(job, { counts: { done: r.count, total: r.total, failed: r.failed }, lastError: r.ok ? null : r.reason });
    } catch (error) {
      finishJob(job, { lastError: error instanceof Error ? error.message : String(error) });
    }
  })();
  return { jobId: job.jobId, started: true };
}
