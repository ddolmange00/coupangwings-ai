import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import {
  collectSupplyForKeyword,
  todaySnapshotDate,
  type StageResult,
} from "@/lib/sourcingPipeline";

export const dynamic = "force-dynamic";

/** 쓰기 커넥션 — market-refresh 와 같은 패턴. */
function openWritable(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

/** 같은 키워드의 동시 실행 가드 — 탭 두 개·새로고침 연타가 API를 두 번 때리지 않게 합류한다. */
const inFlight = new Map<string, Promise<StageResult>>();

function runOnce(keyword: string, snapshotDate: string): Promise<StageResult> {
  const promise = (async () => {
    const db = openWritable();
    try {
      return await collectSupplyForKeyword(db, keyword, snapshotDate);
    } finally {
      db.close();
    }
  })();
  inFlight.set(keyword, promise);
  void promise.catch(() => undefined).finally(() => inFlight.delete(keyword));
  return promise;
}

/**
 * 키워드 1건의 공급(도매꾹) 수집을 영속한다 — supply_daily 스냅샷과 게이트 판정.
 *
 * 🔴 심사 화면 자동조회(SupplyAutoQuick)와 트렌드 후보 추가(watch-add)의 백그라운드 수집이
 *    이 하나를 쓴다. 배치(collectSupplyStage)와 같은 runSupplyStage 를 공유하므로
 *    두 경로가 만드는 행 모양이 갈라지지 않는다.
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
    return Response.json({ ok: false, keyword, reason: `공급 수집 중 오류 — ${String(error)}` });
  }

  invalidate("sourcing");

  if (result.failed > 0 && result.done === 0 && result.rowsWritten === 0) {
    return Response.json({
      ok: false,
      keyword,
      reason: result.notes[0] ?? "도매꾹 조회 실패",
    });
  }
  return Response.json({
    ok: true,
    keyword,
    done: result.done,
    failed: result.failed,
    rowsWritten: result.rowsWritten,
    notes: result.notes,
  });
}
