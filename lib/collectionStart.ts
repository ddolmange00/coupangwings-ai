import { lastCollectRun } from "./db.ts";
import { dailySourcingState, startDailySourcing } from "./dailySourcing.ts";
import { invalidate } from "./coupangCache.ts";
import {
  ensureSourcingDb,
  recoverInterruptedSourcingRuns,
  runSourcingCollection,
} from "./sourcingCollector.ts";
import { recordCollectionProgress, sourcingCollectionState as state } from "./sourcingCollectionState.ts";
import { snapshotOpsLedger } from "./opsLedger.ts";

/**
 * 키워드 수집 **시작** — 옛 화면·스크립트의 `POST /api/refresh` 와 새 화면의 `POST /api/v2/collect` 가 같이 부른다.
 *
 * 🔴 라우트 파일(route.ts)은 HTTP 메서드·설정 외 이름을 export 할 수 없어, 시작 로직이 app/api/refresh/route.ts 안에
 *    갇혀 있었다. 두 입구가 각자 시작 로직을 가지면 중복 실행 방지(60초)·수집 뒤 이어 달리기(판매 적재·매일 소싱)가
 *    한쪽에서만 고쳐진다 — 그래서 여기 한 곳으로 옮겼다(동작은 옮기기 전과 같다).
 * 진행 상태는 lib/sourcingCollectionState.ts(globalThis)에 있다 — 라우트 번들이 달라도 같은 객체를 본다.
 */

const DEDUPE_MS = 60_000;

function startCollection() {
  if (state.promise) {
    return { ok: true, started: false, reason: "이미 수집 중입니다" };
  }
  state.lastStartedAt = Date.now();
  state.lastError = null;
  state.progress = null;
  state.events = [];
  state.scopeFocus = null;
  let keywordsInvalidated = false;
  let collected = false;
  state.promise = runSourcingCollection((progress) => {
    recordCollectionProgress(progress);
    if (!keywordsInvalidated && progress.phase !== "keywords") {
      invalidate("sourcing");
      state.refreshVersion += 1;
      keywordsInvalidated = true;
    }
  })
    .then((result) => {
      invalidate("sourcing");
      if (result.seedsOk === 0) {
        state.lastError = result.notes.join(" | ") || "모든 소싱 시드 수집에 실패했습니다";
      } else if (result.downstreamFailed > 0) {
        state.lastError = `후속 수집 일부 실패 ${result.downstreamFailed}건 — 수집 이력에서 사유를 확인하십시오`;
      }
      collected = result.seedsOk > 0;
    })
    .catch((error) => {
      state.lastError = `수집 실패 — ${error instanceof Error ? error.message : String(error)}`;
    })
    .finally(() => {
      state.promise = null;
      // 🔴 판매 데이터(주문·반품·매출) 적재 — 키워드 수집 성공 여부와 무관하게 매일 쌓는다.
      //    운영 화면(/ops)의 카테고리별 판매·실마진·반품률은 이 적재분만 읽는다. 실패는 사유를 로그에 남긴다.
      void snapshotOpsLedger("collection")
        .then((r) => {
          if (r.failures.length > 0) console.log(`[ops-snapshot] ${r.failures.join(" | ")}`);
        })
        .catch((e) => console.error(`[ops-snapshot] ${e instanceof Error ? e.message : String(e)}`));
      // 분야 사전(lib/categoryDiscovery.ts startFieldDictionaryBatch — 회당 데이터랩 ~1,000 호출)은 여기서 자동으로 부르지 않는다:
      //    keyword_field 를 읽는 소비자가 아직 없다(2026-09-25). 소비자 연결 시 배선(대표님 승인 후).
      // 🔴 수집이 끝나면 **초안까지 이어 간다** — 18:00 수집이 키워드에서 끝나던 것을 여기서 잇는다.
      //    promise 를 비운 **뒤**에 불러야 한다: startDailySourcing 은 수집 중이면 시작하지 않는다.
      //    같은 날 이미 돌았으면 스스로 건너뛴다(collect_run tier='sourcing' 기준).
      if (collected) {
        void startDailySourcing({ trigger: "collection" }).then((r) => {
          if (!r.started) console.log(`[daily-sourcing] ${r.reason}`);
        });
      }
    });
  return { ok: true, started: true, reason: "전체 카테고리 소싱 파이프라인을 시작했습니다" };
}

/**
 * 🔴 미종료 행 정리는 **이 프로세스 안에 살아 있는 실행이 하나도 없을 때만** 한다.
 *    실측(2026-09-06 02:36): 수집이 끝나며 자동 소싱이 시작돼 collect_run 에 tier='sourcing' 행을 열었는데,
 *    화면이 폴링하는 GET 이 "수집 Promise 없음"만 보고 그 행을 '앱 종료로 중단'으로 닫았다(시작 176ms 뒤).
 *    끝날 때 UPDATE 가 덮어써 결과는 맞게 남지만, 도는 동안 화면·ranToday 가 거짓을 본다.
 */
export const nothingRunning = () => !state.promise && !dailySourcingState().running;

export interface CollectionRequestResult {
  ok: boolean;
  started: boolean;
  reason: string;
  /** 시작했을 때만 싣는다 — 직전 실행의 실패 사유 */
  previousError?: string | null;
}

/** 수집 시작 요청 — 중복 실행 방지(60초·진행 중 이력)를 거쳐 시작한다. 응답 모양은 옛 POST /api/refresh 그대로다. */
export function requestCollection(): CollectionRequestResult {
  ensureSourcingDb();
  if (nothingRunning()) recoverInterruptedSourcingRuns();
  const now = Date.now();
  if (state.promise || now - state.lastStartedAt < DEDUPE_MS) {
    return { ok: true, started: false, reason: "이미 수집 중이거나 방금 실행했습니다" };
  }

  const last = lastCollectRun();
  if (last.ok && last.data.running) {
    return { ok: true, started: false, reason: "진행 중인 수집 이력이 있습니다" };
  }
  return { ...startCollection(), previousError: state.lastError };
}
