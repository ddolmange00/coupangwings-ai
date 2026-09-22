import { snapshotOpsLedger } from "@/lib/opsLedger";

/**
 * 운영 원장 수동 적재 — 화면의 [지금 적재] 버튼이 부른다.
 *
 * 계약:
 *   POST (본문 없음)
 *   200 { ok: true, runId, ordersUpserted, returnsUpserted, revenueUpserted, failures: string[],
 *         windows: { orders, returns, revenue }(이번에 조회한 일수), gaps: string[], startedAt, finishedAt, joined }
 *       failures 가 비어 있지 않으면 일부 조회가 실패·잘렸거나 적재에서 뺀 행이 있다(나머지는 적재됨).
 *       gaps = 마지막 성공 적재가 조회 상한(30일)보다 오래돼 못 메운 구간.
 *       joined = 이미 도는 적재가 있어 새로 부르지 않고 그 결과를 받았다.
 *   500 { ok: false, reason } — 저장소를 열지 못하는 등 적재 자체가 성립하지 않았다.
 *
 * 쿠팡 쓰기가 아니다(조회 3종) — approvals.log 대상이 아니다.
 */
export async function POST() {
  try {
    const result = await snapshotOpsLedger("manual");
    return Response.json({ ok: true, ...result });
  } catch (error) {
    return Response.json(
      { ok: false, reason: `운영 원장 적재 실패 — ${error instanceof Error ? error.message : String(error)}` },
      { status: 500 },
    );
  }
}
