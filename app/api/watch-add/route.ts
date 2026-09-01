import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { todaySnapshotDate } from "@/lib/sourcingPipeline";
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

  // 후보 등록은 수요 단계까지만 영속한다. 상품·가격은 최종 키워드 선택 뒤 조회한다.
  if (result.ok) invalidate("sourcing");

  return Response.json(result, { status: result.ok ? 200 : 400 });
}
