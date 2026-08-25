import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { collectSupplyForKeyword, todaySnapshotDate } from "@/lib/sourcingPipeline";
import { addWatchCandidate } from "@/lib/watchCandidates";

export const dynamic = "force-dynamic";

/** 쓰기 커넥션 — market-refresh 와 같은 패턴(lib/db.ts 의 화면 커넥션은 readOnly 다). */
function openWritable(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

/**
 * 공급 수집은 기다리지 않는다(fire-and-forget) — 후보 추가 응답은 수요 데이터만으로 즉시 돌려주고,
 * 공급·마진은 심사 화면에 진입했을 때 이미 쌓여 있게 한다. 실패는 collect_error 에 기록된다.
 */
function scheduleSupply(keyword: string, snapshotDate: string): void {
  void (async () => {
    const db = openWritable();
    try {
      await collectSupplyForKeyword(db, keyword, snapshotDate);
      invalidate("sourcing");
    } catch {
      // 배치 경로가 recordError 로 남기지만, 여기서 throw 되는 비동기 예외만 눌러 둔다.
    } finally {
      db.close();
    }
  })();
}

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

  const snapshotDate = todaySnapshotDate();
  const db = openWritable();
  let result;
  try {
    result = await addWatchCandidate(db, keyword, snapshotDate);
  } catch (error) {
    return Response.json({ ok: false, reason: `후보 추가 중 오류 — ${String(error)}` });
  } finally {
    db.close();
  }

  if (result.ok && result.status === "candidate") scheduleSupply(keyword, snapshotDate);
  if (result.ok) invalidate("sourcing");

  return Response.json(result, { status: result.ok ? 200 : 400 });
}
