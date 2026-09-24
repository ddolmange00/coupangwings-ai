/**
 * Next 서버 기동 훅 — `register` 는 새 서버 인스턴스가 뜰 때 **한 번** 불리고, 끝나야 요청을 받는다
 * (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation.md).
 *
 * 🔴 미종료 수집 행 정리(recoverInterruptedSourcingRuns)를 여기서 1회 한다(ui/README.md A-7 #4 — "중단 행 정리는 서버 기동 시 1회로 이동").
 *    기동 직후에는 이 프로세스의 수집·매일 소싱이 아직 하나도 없으므로, 남아 있는 미종료 행은 이전 실행(앱 종료·크래시)의 잔여물이다.
 *    새 상태 띠 GET /api/v2/status 는 부작용 0 이라 정리하지 않는다. 옛 화면이 폴링하는 GET /api/refresh 의 정리는 옛 화면이 살아 있는 동안 그대로 둔다.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recoverInterruptedSourcingRuns } = await import("@/lib/sourcingCollector");
  try {
    const closed = recoverInterruptedSourcingRuns();
    if (closed > 0) console.log(`[startup] 이전 실행에서 끝나지 않은 수집 기록 ${closed}건을 '앱 종료로 중단'으로 정리했습니다`);
  } catch (error) {
    // 정리 실패로 서버 기동을 막지 않는다 — 사유는 로그에 남고, 옛 GET /api/refresh 가 다음 폴링에서 다시 시도한다.
    console.error(`[startup] 미종료 수집 기록 정리 실패 — ${error instanceof Error ? error.message : String(error)}`);
  }
}
