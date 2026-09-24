import type { JobState, StatusRes } from "../api/contract/status";

/**
 * S0 상태 띠의 줄 계산 — 순수 함수(시험 대상). 그리는 쪽은 StatusBand.svelte.
 * 3상태(SP-STATUS-ANNUNCIATOR): 평상 = 줄 0개(띠 숨김) · 진행 = 작업마다 1줄 · 실패 = 주의색 + [확인].
 * 작업은 고정 3종(collect·daily·ops) + 키워드 단위(lookup·match, 0..n 건 — target = 키워드).
 * 진행 줄이 많으면 foldProgress 로 앞의 몇 줄만 두고 "외 N건"으로 접는다. 실패 줄은 확인이 필요해 접지 않는다.
 * 연결이 끊기면 마지막으로 받은 진행 값은 낡은 값이라 그리지 않고 끊김 1줄만 둔다.
 */

/** connecting = 첫 연결 전 · open = 받는 중 · retrying = 끊겨서 브라우저가 다시 붙는 중 · closed = 서버가 연결을 닫음(자동 재연결 없음) */
export type Conn = "connecting" | "open" | "retrying" | "closed";

export type BandLine =
  | {
      kind: "progress";
      key: string;
      label: string;
      /** 키워드 단위 작업의 대상 키워드. 고정 3종은 null */
      target: string | null;
      phase: string | null;
      done: number | null;
      total: number | null;
      failed: number | null;
      current: string | null;
    }
  | { kind: "failed"; key: string; label: string; target: string | null; reason: string; at: string | null }
  | { kind: "status-failed"; key: string; reason: string }
  | { kind: "disconnected"; key: string; closed: boolean };

/** 수집 단계 이름 → 화면 말(app/sourcing/WorkerPanel.tsx STATIONS 계승). 모르는 단계는 받은 이름 그대로. */
export const PHASE_LABEL: Readonly<Record<string, string>> = {
  keywords: "수요 조사",
  category: "상품성 분류",
  bids: "클릭단가 수집",
  watchlist: "후보 선별",
  supply: "공급 확인",
  market: "시장가 조사",
  match: "마진 판정",
  signals: "신호 계산",
  categoryPredict: "카테고리 판정",
};

export function phaseLabel(phase: string | null): string | null {
  if (phase === null) return null;
  return PHASE_LABEL[phase] ?? phase;
}

/** 같은 실패를 한 번 확인하면 다시 띄우지 않는 열쇠 — 새 실행이 실패하면 finishedAt 이 바뀌어 다시 뜬다. */
export function failureKey(job: JobState): string {
  return `${job.kind}|${job.jobId ?? ""}|${job.finishedAt ?? ""}|${job.lastError ?? ""}`;
}

export function bandLines(conn: Conn, status: StatusRes | null, acked: ReadonlySet<string>): BandLine[] {
  if (conn === "retrying" || conn === "closed") {
    return [{ kind: "disconnected", key: `conn|${conn}`, closed: conn === "closed" }];
  }
  if (status === null) return [];
  if (!status.ok) return [{ kind: "status-failed", key: "status", reason: status.reason }];

  const lines: BandLine[] = [];
  for (const job of status.jobs) {
    if (job.running) {
      lines.push({
        kind: "progress",
        key: `run|${job.kind}|${job.jobId ?? ""}`,
        label: job.label,
        target: job.target,
        phase: phaseLabel(job.phase),
        done: job.done,
        total: job.total,
        failed: job.failed,
        current: job.current,
      });
    } else if (job.lastError !== null && !acked.has(failureKey(job))) {
      lines.push({
        kind: "failed",
        key: failureKey(job),
        label: job.label,
        target: job.target,
        reason: job.lastError,
        at: job.finishedAt,
      });
    }
  }
  return lines;
}

/** 진행 줄을 접는다 — max 줄까지는 모두 보이고, 넘으면 (max-1)줄 + "외 N건". 진행 외 줄은 늘 보인다. */
export function foldProgress(
  lines: readonly BandLine[],
  max: number,
  expanded: boolean,
): { visible: BandLine[]; hiddenCount: number } {
  const progress = lines.filter((l) => l.kind === "progress");
  if (expanded || progress.length <= max) return { visible: [...lines], hiddenCount: 0 };
  const keep = new Set(progress.slice(0, Math.max(0, max - 1)).map((l) => l.key));
  return {
    visible: lines.filter((l) => l.kind !== "progress" || keep.has(l.key)),
    hiddenCount: progress.length - keep.size,
  };
}

/** 진행 막대 비율(0~1). 전체를 모르면 null — 막대를 그리지 않는다(지어내지 않는다). */
export function progressRatio(done: number | null, total: number | null): number | null {
  if (done === null || total === null || total <= 0) return null;
  return Math.min(1, Math.max(0, done / total));
}
