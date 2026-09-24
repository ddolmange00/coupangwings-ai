import type { RunsRes } from "@/ui/src/lib/api/contract/setup";
import { dailySourcingState, runDetails } from "@/lib/dailySourcing";
import { collectRuns, dbStatus, gateSummary } from "@/lib/db";
import { fail, message, openReadOnly } from "../../_lib/http";
import { collectRunRows } from "../../_lib/setup";

export const dynamic = "force-dynamic";

/** #24 매일 소싱 상태·마지막 결과 · 수집 이력 · 선별 제외 · 수집 규모 — 읽기만(외부 호출 0). 실행 중이면 화면이 몇 초마다 다시 부른다 */
export async function GET() {
  try {
    const st = dailySourcingState();
    let lastRun: Extract<RunsRes, { ok: true }>["lastRun"] = null;
    const drafts: Record<string, number> = {};
    const db = openReadOnly();
    if (db) {
      try {
        const last = db
          .prepare("SELECT snapshot_date, started_at, finished_at, error_text FROM collect_run WHERE tier='sourcing' ORDER BY run_id DESC LIMIT 1")
          .get() as { snapshot_date: string; started_at: string; finished_at: string | null; error_text: string | null } | undefined;
        if (last) lastRun = { snapshotDate: last.snapshot_date, startedAt: last.started_at, finishedAt: last.finished_at, note: last.error_text };
        for (const r of db.prepare("SELECT status, COUNT(*) n FROM product_draft GROUP BY status").all() as { status: string; n: number }[]) drafts[r.status] = r.n;
      } catch {
        // 표가 아직 없다 — 기록 없음으로 둔다(화면이 "아직 자동 실행 기록이 없습니다")
      } finally {
        db.close();
      }
    }
    const gate = gateSummary();
    const status = dbStatus();
    const res: RunsRes = {
      ok: true,
      asOf: new Date().toISOString(),
      daily: {
        running: st.running,
        trigger: st.trigger,
        startedAt: st.startedAt,
        finishedAt: st.finishedAt,
        current: st.current,
        error: st.error,
        details: st.result ? runDetails(st.result) : [],
      },
      lastRun,
      history: collectRunRows(collectRuns(12)),
      gate: gate.ok
        ? { counts: gate.data.counts, rejected: gate.data.rejected.map((r) => ({ keyword: r.keyword, baseQc: r.base_qc, note: r.gate_note })), supplyDays: gate.data.supplyDays }
        : null,
      gateReason: gate.ok ? null : gate.reason,
      scale: status.exists
        ? { days: status.days.length, firstDay: status.days[0]?.d ?? null, lastDay: status.days.at(-1)?.d ?? null, distinctKeywords: status.distinctKeywords, seeds: status.seeds.length, computedAt: status.computedAt }
        : null,
      scaleReason: status.exists ? null : (status.reason ?? "저장소가 없습니다"),
      drafts,
    };
    return Response.json(res);
  } catch (error) {
    return fail(`실행 기록을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
