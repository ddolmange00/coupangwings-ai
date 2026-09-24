import type { CollectRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { requestCollection } from "@/lib/collectionStart";
import { fail, logWrite, message, workerName } from "../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #8 최신 수집 시작 — POST /api/refresh 와 같은 시작 로직(lib/collectionStart.ts requestCollection: 60초 중복 방지 ·
 * 진행 중 이력 확인 · 끝나면 판매 적재·매일 소싱으로 이어 달리기). 진행은 #4 status(kind "collect").
 * scripts/collect-keywords.mjs 는 계속 /api/refresh 를 부른다.
 */
export async function POST() {
  const worker = await workerName();
  let result;
  try {
    result = requestCollection();
  } catch (error) {
    const reason = `수집을 시작하지 못했습니다 — ${message(error)}`;
    logWrite(worker, "collect-start", null, `실패: ${reason}`);
    return fail(reason, 500);
  }
  const logReason = logWrite(worker, "collect-start", null, result.started ? "시작" : `시작 안 함: ${result.reason}`);
  return Response.json({
    ok: true,
    asOf: new Date().toISOString(),
    started: result.started,
    reason: result.reason,
    previousError: result.previousError ?? null,
    logReason,
  } satisfies CollectRes);
}
