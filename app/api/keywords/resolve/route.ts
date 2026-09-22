import { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "@/lib/db";
import { ensureSourcingDb } from "@/lib/sourcingCollector";
import {
  defaultResolveDeps,
  latestSnapshot,
  resolveKeywords,
  type RecommendedCandidate,
  type ResolveInput,
} from "@/lib/keywordResolve";
import { recommendKeywords, type RecommendFilters } from "@/lib/sourcingRun";

export const dynamic = "force-dynamic";

/** mode=recommend 의 판정별 기본 행 수 — 추천 화면이 한 번에 보여 주는 12줄과 같다 */
const RECOMMEND_DEFAULT_LIMIT = 12;

const num = (params: URLSearchParams, key: string): number | undefined => {
  const raw = params.get(key);
  if (raw == null || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
};
const text = (params: URLSearchParams, key: string): string | undefined =>
  params.get(key)?.trim().slice(0, 100) || undefined;

/**
 * mode=recommend 조건검색 — 값이 없는 항목은 저장 시점의 정책 기본값(풀 조건)을 그대로 쓴다.
 * 전부 `recommendKeywords` 가 SQL 에 그대로 건다(전량 읽고 걸러내지 않는다).
 */
function recommendFilters(params: URLSearchParams): RecommendFilters {
  const verdict = text(params, "verdict");
  return {
    minMonthlyQc: num(params, "minQc"),
    maxMonthlyQc: num(params, "maxQc"),
    minSupplyCount: num(params, "minSupply"),
    minCoverage: num(params, "minCoverage"),
    topCategory: text(params, "top"),
    midCategory: text(params, "mid"),
    verdict: verdict === "통과" || verdict === "확인 대기" ? verdict : undefined,
    keywordLike: text(params, "q"),
  };
}

/**
 * 키워드 결과의 **단일 공급 창구**.
 *
 * 직접 검색·분야 드릴다운·스냅샷 목록이 지금은 각자 다른 API 를 부른다(실사 2026-09-02:
 * 화면 4개가 keyword-preview / keyword-bids / datalab-rank / keyword-products 를 제각각).
 * 여기로 모으면 화면은 출처를 몰라도 같은 모양을 받는다.
 *
 * mode=search 는 DB 에 없어도 그 자리에서 수집한다 — "생뚱맞은 걸 검색해도 결과가 나온다".
 * mode=recommend 는 "오늘 추천" — 큐레이션 범위 키워드를 점수화해 상위권을 뽑고(lib/sourcingRun.ts
 * recommendKeywords, screen 기준), 같은 KeywordCandidate 모양에 판정(통과/확인 대기)·상위·중위·근거 비율을 붙인다.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const mode = params.get("mode") ?? "search";
  const limitRaw = Number(params.get("limit"));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(300, Math.round(limitRaw)) : undefined;

  ensureSourcingDb();
  const db = new DatabaseSync(DB_PATH, { readOnly: false });
  try {
    db.exec("PRAGMA busy_timeout=8000");
    const snapshot = latestSnapshot(db);

    if (mode === "recommend") {
      if (!snapshot) return Response.json({ ok: false, reason: "아직 수집된 스냅샷이 없습니다" }, { status: 409 });
      const picked = recommendKeywords(db, {
        lane: "screen",
        limit: limit ?? RECOMMEND_DEFAULT_LIMIT,
        snapshotDate: snapshot,
        filters: recommendFilters(params),
      });
      // 🔴 아직 채점 전이면 **빈 목록으로 위장하지 않는다.** 화면이 사유를 그대로 띄우도록
      //    이 라우트의 기존 관례(ok:false + reason, 200)로 돌려준다.
      if (picked.reason) {
        return Response.json({ ok: false, mode, snapshotDate: snapshot, reason: picked.reason }, { status: 200 });
      }
      const base = {
        ok: true,
        mode,
        snapshotDate: snapshot,
        /** 이 점수를 굳힌 시각 — 수집이 끝날 때 한 번 채점해 저장한 시점 */
        scoredAt: picked.scoredAt,
        /** 조건검색 전 저장분 후보 수(법무 차단 제외) */
        poolSize: picked.poolSize,
        totals: picked.totals,
      };
      if (picked.rows.length === 0) return Response.json({ ...base, count: 0, rows: [], unresolved: [] });
      // 행 모양은 목록 모드의 빌더(readStored → scoreCandidate → applyGrades)를 그대로 쓴다.
      // 🔴 추이는 부르지 않는다(trends: false) — 이 경로에서 외부 API 호출은 0 이어야 한다.
      const result = await resolveKeywords(
        db,
        { mode: "list", snapshotDate: snapshot, keywords: picked.rows.map((row) => row.keyword), trends: false },
        await defaultResolveDeps(),
      );
      if (!result.ok) return Response.json({ ok: false, reason: result.reason }, { status: 200 });
      const byKeyword = new Map(result.data.map((candidate) => [candidate.keyword, candidate]));
      const rows: RecommendedCandidate[] = [];
      const unresolved: string[] = [];
      for (const pick of picked.rows) {
        const candidate = byKeyword.get(pick.keyword);
        if (!candidate) {
          unresolved.push(pick.keyword);
          continue;
        }
        rows.push({
          ...candidate,
          lane: pick.verdict,
          topCategory: pick.top,
          midCategory: pick.mid,
          coverage: pick.coverage,
          recommendScore: pick.score,
          reason: pick.reason,
          scoreComponents: pick.components,
        });
      }
      return Response.json({ ...base, count: rows.length, rows, unresolved });
    }

    let input: ResolveInput;
    if (mode === "category") {
      const cid = params.get("cid")?.trim();
      if (!cid) return Response.json({ ok: false, reason: "cid 가 필요합니다" }, { status: 400 });
      if (!snapshot) return Response.json({ ok: false, reason: "아직 수집된 스냅샷이 없습니다" }, { status: 409 });
      input = { mode: "category", cid, snapshotDate: params.get("date") ?? snapshot, limit };
    } else if (mode === "list") {
      if (!snapshot) return Response.json({ ok: false, reason: "아직 수집된 스냅샷이 없습니다" }, { status: 409 });
      input = { mode: "list", snapshotDate: params.get("date") ?? snapshot, limit };
    } else {
      const query = params.get("q")?.trim().slice(0, 100) ?? "";
      if (!query) return Response.json({ ok: false, reason: "q 가 필요합니다" }, { status: 400 });
      input = { mode: "search", query };
    }

    const result = await resolveKeywords(db, input, await defaultResolveDeps());
    if (!result.ok) return Response.json({ ok: false, reason: result.reason }, { status: 200 });
    return Response.json({
      ok: true,
      mode,
      snapshotDate: snapshot,
      count: result.data.length,
      rows: result.data,
    });
  } catch (error) {
    return Response.json(
      { ok: false, reason: `키워드 조회 실패 — ${error instanceof Error ? error.message : String(error)}` },
      { status: 500 },
    );
  } finally {
    db.close();
  }
}
