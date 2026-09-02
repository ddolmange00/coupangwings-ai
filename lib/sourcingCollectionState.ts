import type { CollectionProgress } from "./sourcingCollector.ts";

export interface WorkerEvent {
  at: string;
  phase: string;
  item: string;
}

export interface CollectorState {
  promise: Promise<void> | null;
  lastStartedAt: number;
  lastError: string | null;
  progress: CollectionProgress | null;
  events: WorkerEvent[];
  /** null=전체 수집, 문자열=선택한 등록 카테고리 분기 */
  scopeFocus: string | null;
  /** 키워드 단계 완료처럼 화면을 다시 읽을 수 있는 체크포인트의 단조 증가 번호. */
  refreshVersion: number;
}

const STATE_KEY = Symbol.for("kaibra.sourcingCollection");
const globalState = globalThis as unknown as Record<symbol, CollectorState | undefined>;

export const sourcingCollectionState: CollectorState = (globalState[STATE_KEY] ??= {
  promise: null,
  lastStartedAt: 0,
  lastError: null,
  progress: null,
  events: [],
  scopeFocus: null,
  refreshVersion: 0,
});

// 개발 hot reload로 예전 형상의 객체가 남아도 필수 필드를 복구한다.
sourcingCollectionState.events ??= [];
sourcingCollectionState.scopeFocus ??= null;
sourcingCollectionState.refreshVersion ??= 0;

export function recordCollectionProgress(progress: CollectionProgress): void {
  const state = sourcingCollectionState;
  state.progress = progress;
  const item = progress.currentItem;
  if (item && state.events.at(-1)?.item !== item) {
    state.events.push({ at: new Date().toISOString(), phase: progress.phase, item });
    if (state.events.length > 30) state.events.splice(0, state.events.length - 30);
  }
}
