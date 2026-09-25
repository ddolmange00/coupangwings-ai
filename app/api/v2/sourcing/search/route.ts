import { DatabaseSync } from "node:sqlite";
import type { KeywordRow } from "@/ui/src/lib/api/contract/keywords";
import type { SearchCategory, SearchReq, SearchRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { predictCategory } from "@/lib/coupangOps";
import { DB_PATH } from "@/lib/db";
import { saveKeywordLookup } from "@/lib/keywordLookup";
import { defaultResolveDeps, resolveKeywords } from "@/lib/keywordResolve";
import { loadCoupangCategoryTree } from "@/lib/sourcingCategoryTree";
import { ensureSourcingDb, predictKeywordCategory } from "@/lib/sourcingCollector";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * 검색 키워드의 쿠팡 카테고리 — 수집과 같은 캐시·같은 규칙(lib/sourcingCollector.ts predictKeywordCategory).
 * 예측·트리 읽기가 던지면 실패 사유로 싣는다(검색 자체는 살린다 — 화면이 사유를 그대로 보인다).
 */
async function searchCategory(db: DatabaseSync, keyword: string): Promise<SearchCategory> {
  try {
    const { row, cached } = await predictKeywordCategory(db, keyword, {
      predict: (productName) => predictCategory(productName),
      loadTree: async () => (await loadCoupangCategoryTree()).tree,
    });
    return {
      status: row.status,
      categoryId: row.categoryId,
      path: row.categoryPath,
      top: row.top,
      mid: row.mid,
      reason: row.reason,
      predictedAt: row.predictedAt,
      retryAfter: row.retryAfter,
      cached,
    };
  } catch (error) {
    return {
      status: "failed",
      categoryId: null,
      path: null,
      top: null,
      mid: null,
      // 원인만 싣는다 — "쿠팡 카테고리 추천 실패" 머리말은 화면(ui format.ts searchCategoryView)이 붙인다(수집 캐시 사유와 같은 모양)
      reason: message(error),
      predictedAt: new Date().toISOString(),
      retryAfter: null,
      cached: false,
    };
  }
}

/**
 * #11 직접 검색 — resolveKeywords mode search(lib/keywordResolve.ts:531): 저장분 위에 비어 있는 축만 그 자리에서 조회
 * (검색광고·입찰가·검색 지문·성인·도매 매물·12개월 추이). 같은 때 쿠팡 카테고리 추천으로 카테고리를 정한다(searchCategory).
 * 성공하면 keyword_lookup 에 저장한다(lib/keywordLookup.ts) — S2 검색 범위 표(Rust #10 scope=search)는 row_json 을,
 * 키워드 상세(#12)는 candidate_json(추이 포함)을 읽는다. 응답의 row 는 저장한 표 행이다(화면 팝업의 판정).
 * 🔴 도매·시장가(#15)는 부르지 않는다 — 팝업의 버튼이 한다.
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
    const [result, category] = await Promise.all([
      resolveKeywords(db, { mode: "search", query }, await defaultResolveDeps()),
      searchCategory(db, query),
    ]);
    if (!result.ok) {
      logWrite(worker, "keyword-search", query, `실패: ${result.reason}`);
      return fail(result.reason);
    }
    const found = result.data[0];
    if (!found) {
      logWrite(worker, "keyword-search", query, "실패: 조회 결과 행이 없습니다");
      return fail("조회는 끝났지만 결과 행이 없습니다");
    }
    // 카테고리는 연관어·수집 계보가 아니라 쿠팡 판정 — 확정됐으면 저장 행(상위›중위)도 같은 경로로
    const candidate =
      category.status === "ok"
        ? { ...found, category: { cid: category.categoryId, path: category.path, rank: null, source: "coupang-predict" as const } }
        : found;
    let row: KeywordRow | null = null;
    let storedReason: string | null = null;
    try {
      ensureSourcingSchema(db);
      row = saveKeywordLookup(db, candidate, worker);
    } catch (error) {
      storedReason = `조회 결과를 저장하지 못했습니다 — ${message(error)}`;
    }
    const logReason = logWrite(worker, "keyword-search", query, storedReason ?? "조회·저장");
    return Response.json({
      ok: true,
      asOf: candidate.collectedAt,
      query,
      candidate,
      category,
      row,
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
