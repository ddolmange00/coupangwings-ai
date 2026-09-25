import { NextRequest } from "next/server";
import type { RegisterPrepareRes } from "@/ui/src/lib/api/contract/drafts";
import { GET as legacyPrepare } from "@/app/api/products/prepare/route";
import { readDraft, type ProductDraft } from "@/lib/productDraft";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";
import { reshapePrepare } from "../../_lib/register";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * #33 등록 재료 — 초안 id 로 옛 prepare 라우트를 그대로 부른다(같은 재료·같은 차단 사유).
 * 외부 호출이 있다(도매꾹·쿠팡 카테고리 추천·메타) — 화면은 버튼으로만 부른다(진입 = 읽기만, C-4).
 */
export async function GET(req: NextRequest) {
  const draftId = req.nextUrl.searchParams.get("draftId")?.trim() ?? "";
  const category = req.nextUrl.searchParams.get("category")?.trim() ?? "";
  if (!draftId) return fail("draftId 가 필요합니다", 400);
  if (category && !/^\d{1,12}$/.test(category)) return fail(`카테고리 코드는 숫자여야 합니다 — ${category}`, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  let no: string;
  let market: "supply" | "dome";
  let draftRow: ProductDraft;
  try {
    const draft = readDraft(db, draftId);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${draftId}`, 404);
    draftRow = draft;
    no = draft.supplyNo;
    market = draft.supplySource === "도매꾹" ? "dome" : "supply";
  } finally {
    db.close();
  }
  try {
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/products/prepare";
    url.search = new URLSearchParams({ no, market, draftId, ...(category ? { category } : {}) }).toString();
    const res = await legacyPrepare(new NextRequest(url, { headers: req.headers }));
    const j = (await res.json()) as Record<string, unknown>;
    if (!res.ok) return fail(typeof j.error === "string" ? j.error : `등록 재료를 모으지 못했습니다 — HTTP ${res.status}`, res.status);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      prepare: reshapePrepare(draftId, j as unknown as Parameters<typeof reshapePrepare>[1], draftRow),
    } satisfies RegisterPrepareRes);
  } catch (error) {
    return fail(`등록 재료를 모으지 못했습니다 — ${message(error)}`, 500);
  }
}
