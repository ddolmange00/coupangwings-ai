import type { NextRequest } from "next/server";
import type { SkusRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { readRun } from "@/lib/extractionRun";
import { NO_DB_REASON, fail, keywordFromPath, message, openReadOnly } from "../../../../_lib/http";
import { buildSkus } from "../../../../_lib/skus";

export const dynamic = "force-dynamic";

/**
 * #14 SKU 후보 표 — 저장분(상품단위 대조·다중 소스 캐시·시장가 표본·초안)과 상세 확인 결과(프로세스 메모리)만.
 * 🔴 GET 부작용 0 · 외부 호출 0 — resolveProducts 에는 저장된 도매 목록을 넣는다(../../../../_lib/skus.ts storedSupplyDeps).
 * 조회 전이면 state "not-looked-up"(화면: "아직 상품을 조회하지 않았습니다 · [빠른 조회]").
 */
export async function GET(req: NextRequest) {
  const parsed = keywordFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const { asOf, body } = await buildSkus(db, parsed.keyword, readRun(parsed.keyword), new Date());
    return Response.json({ ok: true, asOf, ...body } satisfies SkusRes);
  } catch (error) {
    return fail(`SKU 후보를 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
