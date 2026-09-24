import { DatabaseSync } from "node:sqlite";
import type { SearchReq, SearchRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { DB_PATH } from "@/lib/db";
import { saveKeywordLookup } from "@/lib/keywordLookup";
import { defaultResolveDeps, resolveKeywords } from "@/lib/keywordResolve";
import { ensureSourcingDb } from "@/lib/sourcingCollector";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #11 직접 검색 — resolveKeywords mode search(lib/keywordResolve.ts:531): 저장분 위에 비어 있는 축만 그 자리에서 조회
 * (검색광고·입찰가·검색 지문·성인·도매 매물·12개월 추이). 성공하면 keyword_lookup 에 저장한다(lib/keywordLookup.ts) —
 * S2 검색 범위 표(Rust #10 scope=search)는 row_json 을, 키워드 상세(#12)는 candidate_json(추이 포함)을 읽는다.
 * 검색량을 못 받으면 Fail(사유) — 옛 GET /api/keywords/resolve?mode=search 와 같은 관례(200 + ok:false).
 */
export async function POST(req: Request) {
  let body: Partial<SearchReq>;
  try {
    body = (await req.json()) as Partial<SearchReq>;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const query = typeof body.q === "string" ? body.q.trim() : "";
  if (!query) return fail("검색어(q)가 필요합니다", 400);
  if ([...query].length > 100) return fail("검색어는 100자 이하여야 합니다", 400);

  const worker = await workerName();
  ensureSourcingDb();
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=8000");
    const result = await resolveKeywords(db, { mode: "search", query }, await defaultResolveDeps());
    if (!result.ok) {
      logWrite(worker, "keyword-search", query, `실패: ${result.reason}`);
      return fail(result.reason);
    }
    const candidate = result.data[0];
    if (!candidate) {
      logWrite(worker, "keyword-search", query, "실패: 조회 결과 행이 없습니다");
      return fail("조회는 끝났지만 결과 행이 없습니다");
    }
    let storedReason: string | null = null;
    try {
      ensureSourcingSchema(db);
      saveKeywordLookup(db, candidate, worker);
    } catch (error) {
      storedReason = `조회 결과를 저장하지 못했습니다 — ${message(error)}`;
    }
    const logReason = logWrite(worker, "keyword-search", query, storedReason ?? "조회·저장");
    return Response.json({
      ok: true,
      asOf: candidate.collectedAt,
      query,
      candidate,
      stored: storedReason === null,
      storedReason,
      logReason,
    } satisfies SearchRes);
  } catch (error) {
    const reason = `키워드 조회 실패 — ${message(error)}`;
    logWrite(worker, "keyword-search", query, `실패: ${reason}`);
    return fail(reason, 500);
  } finally {
    db.close();
  }
}
