import type { NextRequest } from "next/server";
import type { DraftContentRes } from "@/ui/src/lib/api/contract/drafts";
import { fillDetailContent } from "../../../_lib/detailContentFill";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, message, workerName } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * 상세페이지 내용 블록 채우기 — 버튼 한 번에 한 초안(app/api/v2/_lib/detailContentFill.ts · 새 초안 검수 준비와 같은 함수).
 * 사진 글자가 없으면 409(먼저 [사진 글자 읽기]). 사람이 고친 블록은 덮지 않는다. 승인됨이면 승인을 푼다.
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  try {
    const r = await fillDetailContent(parsed.id, await workerName());
    if (!r.ok) return fail(r.reason, r.status);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: parsed.id,
      status: r.status,
      filled: r.filled,
      missing: r.missing,
      rejected: r.rejected,
      reopened: r.reopened,
      logReason: r.logReason,
    } satisfies DraftContentRes);
  } catch (error) {
    return fail(`상세 내용을 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
