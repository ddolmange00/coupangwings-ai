import { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "@/lib/paths";
import { listDrafts, type DraftStatus } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";

export const dynamic = "force-dynamic";

const STATUSES: DraftStatus[] = ["draft", "ai_reviewed", "approved", "listed", "dropped"];

/** 검수 대기 목록 — 중앙 관제도 읽는 read-only 표면(HANDOFF-detail-review-queue §4). */
export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("status")?.trim() ?? "";
  const status = STATUSES.includes(raw as DraftStatus) ? (raw as DraftStatus) : undefined;
  const limit = Math.min(500, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || 100));
  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const drafts = listDrafts(db, status, limit);
    return Response.json({ ok: true, status: status ?? "all", count: drafts.length, drafts });
  } finally {
    db.close();
  }
}
