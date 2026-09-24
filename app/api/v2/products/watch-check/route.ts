import type { WatchCheckRes } from "@/ui/src/lib/api/contract/products";
import { POST as legacyWatch } from "@/app/api/watch-refresh/route";
import { invalidate } from "@/lib/coupangCache";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** #41 공급사 재고·가격 지금 확인 — 옛 watch-refresh 를 그대로(동시 실행 가드 포함). 경보를 쓰므로 access_log 1줄 */
export async function POST() {
  try {
    const res = await legacyWatch();
    const j = (await res.json()) as { ok?: boolean; started?: boolean; checked?: number; alerts?: number; resolved?: number; reason?: string };
    if (!j.ok) return fail(j.reason ?? "재고 확인 실패", 502);
    if (j.started) {
      invalidate("home");
      logWrite(await workerName(), "watch-check", null, j.reason ?? null);
    }
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      started: j.started === true,
      checked: j.checked ?? null,
      alerts: j.alerts ?? null,
      resolved: j.resolved ?? null,
      note: j.reason ?? "",
    } satisfies WatchCheckRes);
  } catch (error) {
    return fail(`재고 확인을 하지 못했습니다 — ${message(error)}`, 500);
  }
}
