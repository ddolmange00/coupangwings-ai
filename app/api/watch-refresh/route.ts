import { runListingWatch, type WatchRunResult } from "@/lib/watch";

export const dynamic = "force-dynamic";

/**
 * 등록 상품 재고·가격 감시를 지금 1회 돌린다(내 상품 화면의 [지금 재고 확인]).
 *
 * 🔴 동시 실행 가드 1개 — 도매꾹은 상품마다 상세 조회를 태우므로 버튼 연타가
 *    그대로 호출 폭주가 된다. 이미 돌고 있으면 새로 시작하지 않고 그 사실을 돌려준다.
 */
const STATE_KEY = Symbol.for("kaibra.listingWatch");

interface WatchState {
  promise: Promise<WatchRunResult> | null;
}

const globalState = globalThis as unknown as Record<symbol, WatchState | undefined>;
const state: WatchState = (globalState[STATE_KEY] ??= { promise: null });

export async function POST() {
  if (state.promise) {
    return Response.json({ ok: true, started: false, reason: "이미 재고 확인 중입니다" });
  }
  state.promise = runListingWatch();
  try {
    const result = await state.promise;
    return Response.json({
      ok: true,
      started: true,
      checked: result.checked,
      alerts: result.alerts,
      resolved: result.resolved,
      skipped: result.skipped,
      reason:
        result.reason ??
        `${result.checked}개 상품 확인 · 새 경보 ${result.alerts}건 · 해소 ${result.resolved}건`,
    });
  } catch (error) {
    return Response.json({
      ok: false,
      started: false,
      reason: `재고 확인 실패 — ${error instanceof Error ? error.message : String(error)}`,
    });
  } finally {
    state.promise = null;
  }
}
