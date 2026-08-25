import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { isWatchStatus, setWatchStatus, type WatchStatus } from "@/lib/watchCandidates";

export const dynamic = "force-dynamic";

function openWritable(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

/**
 * 사용자 판단(별표·숨김·해제) 저장.
 *
 * 🔴 status 는 3값 화이트리스트를 통과한 뒤 파라미터 바인딩으로만 SQL 에 들어간다.
 *    gate_note·gated_at 은 자동 판정의 근거이므로 이 경로에서 절대 바꾸지 않는다.
 */
export async function POST(req: NextRequest) {
  let body: { keyword?: string; status?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const keyword = body.keyword?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  }
  if (!isWatchStatus(body.status)) {
    return Response.json(
      { ok: false, reason: "status 는 starred|excluded|candidate 중 하나여야 합니다" },
      { status: 400 },
    );
  }

  const db = openWritable();
  let changed: boolean;
  try {
    changed = setWatchStatus(db, keyword, body.status as WatchStatus);
  } catch (error) {
    return Response.json({ ok: false, reason: `판단 저장 중 오류 — ${String(error)}` });
  } finally {
    db.close();
  }

  if (!changed) {
    return Response.json({
      ok: false,
      reason: "후보 목록에 없는 키워드입니다 — 먼저 후보에 추가하세요",
    });
  }
  invalidate("sourcing");
  return Response.json({ ok: true, keyword, status: body.status });
}
