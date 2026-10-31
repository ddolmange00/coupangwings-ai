import { llmStatus } from "@/lib/llm";
import { listPendingTasks } from "@/lib/agentTasks";
import { readSettings } from "@/lib/settings";
import { message, NO_DB_REASON, openReadOnly } from "../_lib/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/v2/briefing — 오늘 데스크 숫자. 쿠팡은 부르지 않는다(주문·문의는 /api/v2/today).
 * 저장이 없으면 0 이 아니라 사유. 없는 칸을 지어내지 않는다.
 */
export async function GET() {
  const db = openReadOnly();
  const settings = readSettings();
  const unknown = (reason: string) => ({ value: null as number | null, reason });
  const known = (value: number) => ({ value, reason: null as string | null });
  if (!db) {
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      limit: settings.shortlistLimit,
      approval: unknown(NO_DB_REASON),
      approved: unknown(NO_DB_REASON),
      listed: unknown(NO_DB_REASON),
      held: unknown(NO_DB_REASON),
      autoDrop: unknown(NO_DB_REASON),
      keywords: { passed: null, lastScoredAt: null, reason: NO_DB_REASON },
      collection: { startedAt: null, finishedAt: null, error: null, reason: NO_DB_REASON },
      llm: await llmBrief(),
      attention: [],
    });
  }
  try {
    const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) != null;
    const countStatus = (status: string) => {
      if (!has("product_draft")) return unknown("초안 표가 없습니다 — 아직 소싱 전입니다");
      const n = (db.prepare("SELECT COUNT(*) n FROM product_draft WHERE status=?").get(status) as { n: number }).n;
      return known(n);
    };
    let approval = countStatus("ai_reviewed");
    let held = unknown("승인 대기 컷을 아직 기록하지 않았습니다");
    let autoDrop = unknown("승인 대기 컷을 아직 기록하지 않았습니다");
    const attention: { id: string; title: string; reason: string; kind: string }[] = [];
    if (has("draft_queue") && has("product_draft")) {
      const n = (disposition: string, statuses?: string[]) => {
        const sql = statuses
          ? `SELECT COUNT(*) n FROM draft_queue q JOIN product_draft d ON d.id=q.draft_id WHERE q.disposition=? AND d.status IN (${statuses.map(() => "?").join(",")})`
          : "SELECT COUNT(*) n FROM draft_queue WHERE disposition=?";
        return (db.prepare(sql).get(disposition, ...(statuses ?? [])) as { n: number }).n;
      };
      const shortN = n("shortlist", ["ai_reviewed", "ready"]);
      approval = shortN > 0 || n("held") + n("auto_drop") > 0 ? known(shortN) : approval;
      held = known(n("held"));
      autoDrop = known(n("auto_drop"));
      const rows = db.prepare(
        `SELECT d.id, d.title, q.reason, q.disposition kind FROM draft_queue q
         JOIN product_draft d ON d.id = q.draft_id
         WHERE q.disposition IN ('held','auto_drop')
         ORDER BY q.decided_at DESC LIMIT 8`,
      ).all() as { id: string; title: string; reason: string; kind: string }[];
      attention.push(...rows);
    }
    let keywords: { passed: number | null; lastScoredAt: string | null; reason: string | null } = {
      passed: null,
      lastScoredAt: null,
      reason: "채점 표가 없습니다 — 아직 수집 전입니다",
    };
    if (has("keyword_score")) {
      const s = db.prepare(
        `SELECT MAX(scored_at) at,
                SUM(CASE WHEN verdict_screen='통과' AND legal_blocked=0 AND scope_blocked=0 THEN 1 ELSE 0 END) passed
         FROM keyword_score WHERE snapshot_date=(SELECT MAX(snapshot_date) FROM keyword_score)`,
      ).get() as { at: string | null; passed: number | null };
      keywords = {
        passed: s.at ? (s.passed ?? 0) : null,
        lastScoredAt: s.at || null,
        reason: s.at ? null : "채점 전입니다 — 수집이 끝나면 채워집니다",
      };
    }
    let collection: { startedAt: string | null; finishedAt: string | null; error: string | null; reason: string | null } = {
      startedAt: null,
      finishedAt: null,
      error: null,
      reason: "수집 기록이 없습니다",
    };
    if (has("collect_run")) {
      const last = db.prepare(
        "SELECT started_at, finished_at, error_text FROM collect_run ORDER BY run_id DESC LIMIT 1",
      ).get() as { started_at: string; finished_at: string | null; error_text: string | null } | undefined;
      if (last) {
        collection = { startedAt: last.started_at, finishedAt: last.finished_at, error: last.error_text, reason: null };
      }
    }
    const pending = listPendingTasks(db, 20).length;
    const llm = await llmBrief(pending);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      limit: settings.shortlistLimit,
      approval,
      approved: countStatus("approved"),
      listed: countStatus("listed"),
      held,
      autoDrop,
      keywords,
      collection,
      llm,
      attention,
    });
  } catch (error) {
    return Response.json({ ok: false, reason: `브리핑을 읽지 못했습니다 — ${message(error)}` }, { status: 500 });
  } finally {
    db.close();
  }
}

async function llmBrief(pending = 0) {
  try {
    const s = await llmStatus(1_500);
    return { provider: s.provider, available: s.available, pending, model: s.model, reason: s.reason };
  } catch (error) {
    return { provider: "none" as const, available: false, pending, model: null, reason: message(error) };
  }
}
