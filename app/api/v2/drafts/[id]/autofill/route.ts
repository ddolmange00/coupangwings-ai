import type { NextRequest } from "next/server";
import type { DraftAutofillRes } from "@/ui/src/lib/api/contract/drafts";
import { autofillDraft } from "../../../_lib/autofill";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, message, workerName } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * 빈 칸 자동 채우기 한 건(대표님 2026-10-11) — 등록 재료를 모아(GET /api/v2/register/prepare 와 같은 함수) 근거 있는 빈 칸만 채우고
 * 등록 입력으로 저장한다(편집 저장과 같은 길 · 승인은 풀지 않는다). 사람이 저장한 값은 덮지 않는다.
 * 외부 호출: 등록 재료와 같다(도매꾹 · 쿠팡 카테고리 메타). 쿠팡 쓰기 없음. 이미지 문구 검사는 돌리지 않는다(일괄 scan=1 에서만).
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const worker = await workerName();
  try {
    const result = await autofillDraft(parsed.id, req.nextUrl.origin, worker);
    if (!result.ok && /찾지 못했습니다/.test(result.reason ?? "")) return fail(result.reason!, 404);
    return Response.json({ ok: true, asOf: new Date().toISOString(), result } satisfies DraftAutofillRes);
  } catch (error) {
    return fail(`자동 채우기를 하지 못했습니다 — ${message(error)}`, 500);
  }
}
