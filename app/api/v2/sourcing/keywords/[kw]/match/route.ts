import type { NextRequest } from "next/server";
import type { MatchRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { fail, keywordFromPath, logWrite, message, workerName } from "../../../../_lib/http";
import { startMatch } from "../../../../_lib/lookup";
import { realRunners } from "../../../../_lib/runners";

export const dynamic = "force-dynamic";

/**
 * #16 상품단위 대조 — app/api/keyword-match-run/route.ts 동작 그대로(도매매 상위 매물 × 시장가 검색, 30~90초).
 * 1분을 넘길 수 있어 jobId 를 즉시 돌려준다(원칙 ④). 진행은 #4(kind "match"), 결과는 product_match → #14.
 * 처리자 = 쿠키 이름 → access_log "keyword-match".
 */
export async function POST(req: NextRequest) {
  const parsed = keywordFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const keyword = parsed.keyword;
  const worker = await workerName();
  try {
    const result = startMatch(keyword, realRunners);
    const logReason = logWrite(worker, "keyword-match", keyword, result.started ? "시작" : "진행 중인 대조에 합류");
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      keyword,
      jobId: result.jobId,
      started: result.started,
      logReason,
    } satisfies MatchRes);
  } catch (error) {
    const reason = `상품단위 대조를 시작하지 못했습니다 — ${message(error)}`;
    logWrite(worker, "keyword-match", keyword, `실패: ${reason}`);
    return fail(reason, 500);
  }
}
