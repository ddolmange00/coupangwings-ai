import type { StatusRes } from "@/ui/src/lib/api/contract/status";
import { dailySourcingState } from "@/lib/dailySourcing";
import { readRun } from "@/lib/extractionRun";
import { opsSnapshotInFlight } from "@/lib/opsLedger";
import { sourcingCollectionState } from "@/lib/sourcingCollectionState";
import { fail, message, openReadOnly } from "../_lib/http";
import { keywordJobStates, keywordJobs } from "../_lib/jobs";
import { collectJob, dailyJob, lastFinishedRun, opsJob, opsRunState } from "../_lib/status";

export const dynamic = "force-dynamic";

/**
 * #4 S0 상태 띠 — 수집·매일 소싱·판매 적재(늘 3종) + 키워드 단위 조회·대조(진행 중·최근 10분).
 * 🔴 GET 부작용 0 — 읽기 전용 DB 만 연다. 중단 행 정리·캐시 무효화를 하지 않는다(옛 GET /api/refresh 와 다른 점).
 * Rust #5 SSE 가 이 응답을 서버 안에서 주기적으로 읽는다.
 */
export async function GET() {
  const now = new Date();
  let db = null;
  try {
    db = openReadOnly();
    const jobs = [
      collectJob(sourcingCollectionState, db ? lastFinishedRun(db, "keywords") : null),
      dailyJob(dailySourcingState(), db ? lastFinishedRun(db, "sourcing") : null),
      opsJob(opsSnapshotInFlight(), db ? opsRunState(db) : null),
      ...keywordJobStates(keywordJobs().values(), readRun, now),
    ];
    return Response.json({ ok: true, asOf: now.toISOString(), jobs } satisfies StatusRes);
  } catch (error) {
    return fail(`상태 확인 실패 — ${message(error)}`, 500);
  } finally {
    db?.close();
  }
}
