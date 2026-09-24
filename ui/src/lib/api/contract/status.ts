/**
 * S0 상태 띠 — #4 GET /api/v2/status (Node 어댑터) · #5 GET /api/v2/events (Rust SSE).
 *
 * 진행 상태는 Next 프로세스 메모리에 있다(app/api/refresh/route.ts `state` · lib/dailySourcing.ts dailySourcingState).
 * 그래서 #4 는 Node 가 답하고, #5 는 Rust 가 #4 를 **서버 안에서** 주기적으로 읽어 바뀔 때만 브라우저로 민다.
 * 브라우저는 폴링하지 않는다(ui/README.md S0 완료 조건 ③).
 * 🔴 #4 는 GET 이라 부작용 0 — 지금 GET /api/refresh 가 하는 중단 행 정리(recoverInterruptedSourcingRuns)를 하지 않는다.
 */
import type { Res } from "./common";

/**
 * collect·daily·ops = 고정 3종(늘 싣는다). lookup(#15 full·detail)·match(#16) = 키워드 단위 작업으로,
 * 진행 중이거나 최근 10분 안에 끝난 것만 0..n 건 싣는다(jobId 로 화면이 자기 요청을 찾는다).
 */
export type JobKind = "collect" | "daily" | "ops" | "lookup" | "match";

export interface JobState {
  kind: JobKind;
  /** #15·#16 이 돌려준 jobId. 고정 3종은 null */
  jobId: string | null;
  /** 작업 대상(키워드). 고정 3종은 null */
  target: string | null;
  /** 화면 말: "키워드 수집" · "매일 소싱" · "판매 적재" · "상품 조회" · "상품단위 대조" */
  label: string;
  running: boolean;
  /** 진행 중 단계 이름(수집: keywords·classify·categoryPredict …). 멈춰 있으면 null */
  phase: string | null;
  done: number | null;
  total: number | null;
  failed: number | null;
  /** 지금 처리 중인 항목(키워드 등). 없으면 null */
  current: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** 직전 실행의 실패 사유. 없으면 null */
  lastError: string | null;
}

/** #4 응답 — 고정 3종을 항상 모두 싣고(모르는 값은 null), 키워드 단위 작업은 위 규칙대로 덧붙인다. */
export type StatusRes = Res<{ jobs: JobState[] }>;

/**
 * #5 SSE — `text/event-stream`.
 *   event: status  data: StatusRes(JSON 한 줄)  — 접속 직후 1회 + 바뀔 때마다
 *   event: ping    data: {}                      — 연결 유지(20초 간격)
 * Node 가 응답하지 않으면 status 이벤트에 Fail(사유)을 싣는다 — 화면은 띠에 "상태 확인 실패 — 사유".
 */
export type StatusEvent = StatusRes;
