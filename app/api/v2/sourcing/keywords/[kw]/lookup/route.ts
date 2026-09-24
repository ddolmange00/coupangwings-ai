import type { NextRequest } from "next/server";
import type { LookupDepth, LookupReq, LookupRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { fail, keywordFromPath, logWrite, message, workerName } from "../../../../_lib/http";
import { runLookup } from "../../../../_lib/lookup";
import { realRunners } from "../../../../_lib/runners";

export const dynamic = "force-dynamic";
/** quick 은 세 조회를 끝까지 기다린다 — 다중 소스 quick 의 크롤 상한과 같은 여유(app/api/multi-source/route.ts maxDuration 420) */
export const maxDuration = 420;

const DEPTHS: readonly LookupDepth[] = ["quick", "full", "detail"];

/**
 * #15 상품 조회 — 깊이별로 기존 조회를 그대로 부른다(../../../../_lib/runners.ts).
 *   quick  = 다중 소스 quick + 시장가 + 공급 수 → 끝난 결과
 *   full   = 다중 소스 full + 시장가 + 공급 수 → jobId 즉시, 진행은 #4(kind "lookup")
 *   detail = 상세 확인(products/extract, 저장된 "자동" 조건) → jobId 즉시, 진행은 #4
 * 처리자 = 쿠키 이름 → access_log "keyword-lookup".
 */
export async function POST(req: NextRequest) {
  const parsed = keywordFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  let body: Partial<LookupReq> & { refresh?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다 — { depth: quick | full | detail }", 400);
  }
  const depth = DEPTHS.find((d) => d === body.depth);
  if (!depth) return fail(`depth 는 quick · full · detail 중 하나여야 합니다 — ${String(body.depth)}`, 400);
  const refresh = body.refresh === true;

  const keyword = parsed.keyword;
  const worker = await workerName();
  try {
    const result = await runLookup(keyword, depth, refresh, realRunners);
    const logReason = logWrite(
      worker,
      "keyword-lookup",
      keyword,
      `depth=${depth}${refresh ? " refresh" : ""}${result.started ? "" : " (진행 중인 작업에 합류)"}`,
    );
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      keyword,
      depth,
      jobId: result.jobId,
      started: result.started,
      steps: result.steps,
      logReason,
    } satisfies LookupRes);
  } catch (error) {
    const reason = `상품 조회 실패 — ${message(error)}`;
    logWrite(worker, "keyword-lookup", keyword, `depth=${depth} 실패: ${reason}`);
    return fail(reason, 500);
  }
}
