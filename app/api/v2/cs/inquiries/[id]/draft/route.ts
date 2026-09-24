import type { NextRequest } from "next/server";
import type { CsDraftRes } from "@/ui/src/lib/api/contract/orders";
import { generateCsDraft, normalizeCsDraftInput } from "@/lib/csDraft";
import { fail, message } from "../../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** #46 AI 답변 초안 — 생성만(저장 0 · 쿠팡 호출 0). 사람이 고쳐 #47 로 보낸다 */
export async function POST(req: NextRequest) {
  let input;
  try {
    input = normalizeCsDraftInput(await req.json());
  } catch (error) {
    return fail(message(error), 400);
  }
  try {
    const d = await generateCsDraft(input);
    return Response.json({ ok: true, asOf: new Date().toISOString(), draft: d.draft, needsReview: d.needsReview, warnings: d.warnings, provider: String(d.provider), model: d.model } satisfies CsDraftRes);
  } catch (error) {
    return fail(`초안을 만들지 못했습니다 — ${message(error)}`, 503);
  }
}
