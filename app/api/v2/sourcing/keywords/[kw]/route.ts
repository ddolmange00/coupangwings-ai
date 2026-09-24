import type { NextRequest } from "next/server";
import type { KeywordDetailRes } from "@/ui/src/lib/api/contract/keywordDetail";
import { NO_DB_REASON, fail, keywordFromPath, message, openReadOnly } from "../../../_lib/http";
import { buildKeywordDetail } from "../../../_lib/keywordDetail";

export const dynamic = "force-dynamic";

/**
 * #12 키워드 상세 — 머리(소속·판정)·판정 근거(성분 표)·12개월 추이(추정치)·법무.
 * 🔴 GET 부작용 0 · 외부 호출 0(C-4) — 읽기 전용 DB 와 외부 호출 금지 의존성만 쓴다(../../../_lib/keywordDetail.ts).
 * 🔴 매입가·마진 숫자 0개(S3 완료 조건 ②). 입찰가는 저장분(keyword_daily.bid1·bid3)만, 수익성 증거로만.
 */
export async function GET(req: NextRequest) {
  const parsed = keywordFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const { asOf, body } = await buildKeywordDetail(db, parsed.keyword, new Date());
    return Response.json({ ok: true, asOf, ...body } satisfies KeywordDetailRes);
  } catch (error) {
    return fail(`키워드 상세를 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
