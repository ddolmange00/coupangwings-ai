import type { SnapshotRes } from "@/ui/src/lib/api/contract/results";
import { snapshotOpsLedger } from "@/lib/opsLedger";
import { fail, logWrite, message, workerName } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** #50 지금 적재 — 쿠팡 조회 3종(주문·반품·매출) → 운영 원장. 쿠팡 쓰기 아님. 이미 도는 적재가 있으면 합류 */
export async function POST() {
  try {
    const r = await snapshotOpsLedger("manual");
    logWrite(await workerName(), "ops-snapshot", null, `run ${r.runId}${r.joined ? " (합류)" : ""}${r.failures.length ? ` · 실패 ${r.failures.length}` : ""}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), ...r } satisfies SnapshotRes);
  } catch (error) {
    return fail(`운영 원장 적재 실패 — ${message(error)}`, 500);
  }
}
