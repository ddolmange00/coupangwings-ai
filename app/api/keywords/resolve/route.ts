import { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "@/lib/db";
import { ensureSourcingDb } from "@/lib/sourcingCollector";
import {
  defaultResolveDeps,
  latestSnapshot,
  resolveKeywords,
  type ResolveInput,
} from "@/lib/keywordResolve";

export const dynamic = "force-dynamic";

/**
 * 키워드 결과의 **단일 공급 창구**.
 *
 * 직접 검색·분야 드릴다운·스냅샷 목록이 지금은 각자 다른 API 를 부른다(실사 2026-09-02:
 * 화면 4개가 keyword-preview / keyword-bids / datalab-rank / keyword-products 를 제각각).
 * 여기로 모으면 화면은 출처를 몰라도 같은 모양을 받는다.
 *
 * mode=search 는 DB 에 없어도 그 자리에서 수집한다 — "생뚱맞은 걸 검색해도 결과가 나온다".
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
