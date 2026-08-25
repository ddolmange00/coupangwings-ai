import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import {
  collectMarketForKeyword,
  todaySnapshotDate,
  type MarketKeywordResult,
} from "@/lib/sourcingPipeline";

export const dynamic = "force-dynamic";

interface RefreshOut {
  ok: boolean;
  keyword?: string;
  snapshotDate?: string;
  source?: string | null;
  sampleN?: number;
  median?: number | null;
  low?: number | null;
  high?: number | null;
  segments?: number;
  /** 이미 돌고 있던 요청에 합류했는가 — 중복 호출이 외부 API 를 두 번 때리지 않는다 */
  joined?: boolean;
  reason?: string;
}

/** 쓰기 커넥션 — 화면용 커넥션은 readOnly 라 별도로 연다(lib/multiSourceCache.ts 와 같은 패턴) */
function openWritable(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

/**
 * 같은 키워드의 동시 실행 가드.
 *
 * 🔴 키워드 상세는 자동으로 이 라우트를 부른다 — 탭 두 개를 열거나 새로고침을 연타하면
 *    같은 키워드로 시장가 공급자를 동시에 때린다. 진행 중인 것이 있으면 **그것에 합류**한다.
 */
const inFlight = new Map<string, Promise<MarketKeywordResult>>();

async function runOnce(keyword: string, snapshotDate: string): Promise<MarketKeywordResult> {
  const db = openWritable();
  try {
    return await collectMarketForKeyword(db, snapshotDate, keyword);
  } finally {
    db.close();
  }
}

export async function POST(req: NextRequest) {
  let body: { keyword?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" } satisfies RefreshOut, {
      status: 400,
    });
  }

  const keyword = body.keyword?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" } satisfies RefreshOut, {
      status: 400,
    });
  }

  const snapshotDate = todaySnapshotDate();
  const running = inFlight.get(keyword);
  const joined = Boolean(running);
  const promise =
    running ??
    runOnce(keyword, snapshotDate).finally(() => {
      inFlight.delete(keyword);
    });
  if (!running) inFlight.set(keyword, promise);

  let result: MarketKeywordResult;
  try {
    result = await promise;
  } catch (error) {
    return Response.json({
      ok: false,
      keyword,
      snapshotDate,
      joined,
      reason: `시장가 수집 중 오류 — ${String(error)}`,
    } satisfies RefreshOut);
  }

  if (!result.ok) {
    return Response.json({
      ok: false,
      keyword,
      snapshotDate,
      joined,
      reason: result.reason ?? "시장가 수집 실패",
    } satisfies RefreshOut);
  }

  // 🔴 /sourcing 요약은 프로세스 수명 캐시라 무효화하지 않으면 방금 쓴 시장가를 영영 못 본다
  //    (lib/coupangCache.ts — TTL 없음, invalidate 와 프로세스 종료뿐).
  invalidate("sourcing");

  return Response.json({
    ok: true,
    keyword,
    snapshotDate,
    source: result.source,
    sampleN: result.sampleN,
    median: result.median,
    low: result.low,
    high: result.high,
    segments: result.segments,
    joined,
  } satisfies RefreshOut);
}
