import { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { DB_PATH } from "@/lib/db";
import { applyShortlist } from "@/lib/shortlistStore";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { buildDraftList } from "../../_lib/drafts";
import { fail, funnelBlocked, logWrite, message, NO_DB_REASON, openReadOnly } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * 승인 대기 = 상위 N건. 나머지는 보류·탈락으로 기록한다(행 삭제 없음).
 * GET 은 이미 기록된 컷을 읽고, POST 는 지금 후보로 다시 자른다.
 */

function snapshot(db: DatabaseSync) {
  const has = (name: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) != null;
  if (!has("draft_queue") || !has("product_draft")) return { shortlist: [], held: [], dropped: [] };
  const rows = db.prepare(
    `SELECT q.draft_id id, q.disposition, q.reason, q.rank, q.profit_won, d.title, d.status
     FROM draft_queue q JOIN product_draft d ON d.id = q.draft_id
     ORDER BY CASE q.disposition WHEN 'shortlist' THEN 0 WHEN 'held' THEN 1 ELSE 2 END, q.rank ASC`,
  ).all() as { id: string; disposition: string; reason: string; rank: number | null; profit_won: number | null; title: string; status: string }[];
  return {
    shortlist: rows.filter((r) => r.disposition === "shortlist" && (r.status === "ai_reviewed" || r.status === "ready")),
    held: rows.filter((r) => r.disposition === "held"),
    dropped: rows.filter((r) => r.disposition === "auto_drop"),
  };
}

function bodyOf(db: DatabaseSync, limit: number) {
  const part = snapshot(db);
  const list = buildDraftList(db, "ready", null);
  const reviewed = buildDraftList(db, "ai_reviewed", null);
  const ids = new Set(part.shortlist.map((r) => r.id));
  const rows = [...list.rows, ...reviewed.rows].filter((r) => ids.has(r.id));
  rows.sort((a, b) => (part.shortlist.find((s) => s.id === a.id)?.rank ?? 999) - (part.shortlist.find((s) => s.id === b.id)?.rank ?? 999));
  const slim = (r: { id: string; title: string; reason: string; rank: number | null; profit_won: number | null; status: string }) => ({
    id: r.id, title: r.title, reason: r.reason, rank: r.rank, profitWon: r.profit_won, status: r.status,
  });
  return {
    limit,
    rows,
    held: part.held.map(slim),
    dropped: part.dropped.map(slim),
    counts: {
      shortlist: part.shortlist.length,
      held: part.held.length,
      autoDrop: part.dropped.length,
      approved: list.counts.approved,
      listed: list.counts.listed,
      ready: list.counts.ready,
    },
  };
}

export async function GET() {
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_draft'").get();
    if (!has) return fail("초안 표가 없습니다 — 아직 소싱 전입니다", 409);
    const { readSettings } = await import("@/lib/settings");
    return Response.json({ ok: true, asOf: new Date().toISOString(), persisted: true, ...bodyOf(db, readSettings().shortlistLimit) });
  } catch (error) {
    return fail(`승인 대기를 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}

export async function POST(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    ensureSourcingSchema(db);
    const applied = applyShortlist(db);
    const logReason = logWrite("app", "draft-shortlist", null, `상위 ${applied.limit}건 · 판정 ${applied.decisions.length}건`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), persisted: true, logReason, ...bodyOf(db, applied.limit) });
  } catch (error) {
    return fail(`승인 대기를 자르지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
