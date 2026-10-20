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
  scheduleListingChecks();
  registerDraftPrep();
}

/**
 * 매일 소싱이 끝나면 그날 초안의 검수 준비(사진 문구 검사 · 연락처 사진 빼기 · 공급사 상세 사진 읽기 · 빈 칸 채우기)를 이어 돌린다.
 * 소싱(lib/dailySourcing.ts)은 lib 라 app 쪽 함수를 직접 부르지 않는다 — 여기서 함수를 걸어 두고 소싱이 끝날 때 부른다.
 */
function registerDraftPrep() {
  const key = Symbol.for("kaibra.prepareNewDrafts");
  (globalThis as unknown as Record<symbol, unknown>)[key] = async (ids: string[]) => {
    const { prepareDraftsForReview } = await import("@/app/api/v2/_lib/autofill");
    const origin = `http://127.0.0.1:${process.env.PORT ?? "3001"}`;
    const results = await prepareDraftsForReview(ids, origin, "자동(매일 소싱)");
    const filled = results.reduce((n, r) => n + r.filled.length, 0);
    const left = results.reduce((n, r) => n + r.left.length, 0);
    console.log(`[draft-prep] 새 초안 ${results.length}건 검수 준비 — 채움 ${filled}칸 · 못 채움 ${left}칸`);
    return results;
  };
}

/**
 * 서버 정기 점검 — 화면을 아무도 안 열어도 등록 상품을 읽고 최소마진 관문(쿠팡 자동생성 옵션)을 돌린다(대표님 2026-10-19).
 * 운영 서버(production)에서만 — 개발 서버가 같은 쿠팡 계정에 또 쓰지 않게. 기동 10분 뒤 첫 점검, 그 뒤 3시간마다.
 * 쿠팡 같은 상품 페이지는 더 읽지 않는다(쿠팡 사이트 자동 조회 폐기 2026-10-20).
 */
function scheduleListingChecks() {
  if (process.env.NODE_ENV !== "production") return;
  const tick = async () => {
    try {
      const { env } = await import("@/lib/env");
      if (!env().COUPANG_VENDOR_ID) return;
      const { runListingChecks } = await import("@/lib/listingCheckRun");
      const r = await runListingChecks({ fresh: true });
      for (const line of r.floor) console.log(`[listing-check] ${line}`);
      if (r.errors.length) console.warn(`[listing-check] 점검 오류 ${r.errors.length}건 — ${r.errors.slice(0, 3).join(" | ")}`);
    } catch (error) {
      console.error(`[listing-check] 정기 점검 실패 — ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  setTimeout(() => void tick(), 10 * 60_000).unref?.();
  setInterval(() => void tick(), 3 * 3600_000).unref?.();
}
