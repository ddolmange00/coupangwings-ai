import type { OperationsSummaryRes } from "../src/lib/api/contract/operations.ts";

/**
 * 가짜 GET /api/v2/operations/summary(dev:mock 전용) — 홈 방식별 운영 줄·방식 할 일 확인용.
 * 쿠키 mock_ops = ok(기본) · fail(요약 실패) · partial(사입만 출고 조회 실패).
 * 운영 백엔드가 /api/v2/operations/* 가짜 응답을 따로 두면 그쪽이 먼저 받는다(mock-api.ts 순서).
 */
export function handleOperationsSummary(method: string, url: URL, scenario: string): { status: number; body: unknown } | null {
  if (method !== "GET" || url.pathname !== "/api/v2/operations/summary") return null;
  if (scenario === "fail") return { status: 502, body: { ok: false, reason: "쿠팡 주문 조회 429 — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오" } };
  const body: OperationsSummaryRes = {
    ok: true,
    asOf: new Date().toISOString(),
    modes: [
      { mode: "domestic", listed: 4, orders30d: 38, sales30d: 912_400, todo: 2, alerts: 1, reason: null },
      { mode: "overseas_proxy", listed: 2, orders30d: 9, sales30d: 241_000, todo: 3, alerts: 1, reason: null },
      scenario === "partial"
        ? { mode: "overseas_stock", listed: 2, orders30d: null, sales30d: null, todo: null, alerts: 2, reason: "쿠팡 출고 수량을 읽지 못했습니다 — 429" }
        : { mode: "overseas_stock", listed: 2, orders30d: 5, sales30d: 86_600, todo: 0, alerts: 2, reason: null },
    ],
  };
  return { status: 200, body };
}
