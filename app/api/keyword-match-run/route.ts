import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import {
  collectMatchForKeyword,
  todaySnapshotDate,
  type StageResult,
} from "@/lib/sourcingPipeline";

export const dynamic = "force-dynamic";

function openWritable(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

/** 같은 키워드의 동시 실행 가드 — market-refresh 의 inFlight 패턴과 동일하다. */
const inFlight = new Map<string, Promise<StageResult>>();

function runOnce(keyword: string, snapshotDate: string): Promise<StageResult> {
  const promise = (async () => {
    const db = openWritable();
    try {
      return await collectMatchForKeyword(db, keyword, snapshotDate);
    } finally {
      db.close();
    }
  })();
  inFlight.set(keyword, promise);
  void promise.catch(() => undefined).finally(() => inFlight.delete(keyword));
  return promise;
}

/**
 * 키워드 1건의 상품단위 대조 — 배치 LIMIT(상위 40개)과 무관하게 사용자가 보고 있는
 * 키워드를 즉시 대조한다. 도매꾹 1회+시장가 N회라 보통 30~90초 걸린다.
 */
export async function POST(req: NextRequest) {
  let body: { keyword?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const keyword = body.keyword?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  }

  let result: StageResult;
  try {
    result = await (inFlight.get(keyword) ?? runOnce(keyword, todaySnapshotDate()));
  } catch (error) {
    return Response.json({ ok: false, reason: `대조 실행 중 오류 — ${String(error)}` });
  }
  invalidate("sourcing");
  return Response.json({
    ok: true,
    keyword,
    total: result.total,
    done: result.done,
    failed: result.failed,
    rowsWritten: result.rowsWritten,
    notes: result.notes,
  });
}
