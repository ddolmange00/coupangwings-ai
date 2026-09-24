import type { LlmStatusRes } from "@/ui/src/lib/api/contract/partner";
import { llmStatus } from "@/lib/llm";
import { fail, message } from "../../_lib/http";

export const dynamic = "force-dynamic";

/** #54 엔진 표기 — 🔴 주소(baseUrl)·설치 모델 목록은 싣지 않는다(연결 정보는 S14 주인 전용) */
export async function GET() {
  try {
    const s = await llmStatus();
    return Response.json({ ok: true, asOf: new Date().toISOString(), available: s.available, provider: s.provider, model: s.model, reason: s.reason } satisfies LlmStatusRes);
  } catch (error) {
    return fail(`AI 연결 상태를 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
