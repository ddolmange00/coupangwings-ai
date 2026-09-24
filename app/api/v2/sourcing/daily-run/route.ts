import type { DailyRunRes } from "@/ui/src/lib/api/contract/setup";
import { startDailySourcing } from "@/lib/dailySourcing";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #25 매일 소싱 지금 실행 — 저장된 자동 조건으로 백그라운드에서 돈다(수십 분, 요청을 붙들지 않는다).
 * 오늘 이미 끝났으면 다시 돌지 않는다(화면에서 force 없음 — 두 번 돌면 도매꾹 429·같은 초안 중복).
 */
export async function POST() {
  try {
    const r = await startDailySourcing({ trigger: "manual" });
    if (r.started) logWrite(await workerName(), "daily-run", null, r.reason);
    return Response.json({ ok: true, asOf: new Date().toISOString(), started: r.started, message: r.reason } satisfies DailyRunRes);
  } catch (error) {
    return fail(`매일 소싱을 시작하지 못했습니다 — ${message(error)}`, 500);
  }
}
