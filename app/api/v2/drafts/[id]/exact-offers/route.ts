import { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { replaceExactOffers } from "@/lib/exactOfferStore";
import { parseExactOffers } from "@/lib/exactPrice";
import { DB_PATH } from "@/lib/db";
import { readDraft } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, funnelBlocked, logWrite, message } from "../../../_lib/http";

export const dynamic = "force-dynamic";

const WRITABLE = new Set(["draft", "ai_reviewed", "ready", "held"]);

/**
 * PUT /api/v2/drafts/{id}/exact-offers
 * 동일상품 판매처만 저장한다. 판매가·승인·쿠팡 쓰기는 하지 않는다.
 * 공개 주소(Funnel)에서는 403.
 */
export async function PUT(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  const parsedId = draftIdFromPath(req.nextUrl.pathname);
  if (!parsedId.ok) return fail(parsedId.reason, 400);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다 — { offers: [...] }", 400);
  }
  const offers = parseExactOffers(raw);
  if (!offers.ok) return fail(offers.reason, 400);
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    ensureSourcingSchema(db);
    const draft = readDraft(db, parsedId.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsedId.id}`, 404);
    if (!WRITABLE.has(draft.status)) return fail(`상태가 '${draft.status}' 인 초안에는 판매처를 쓰지 않습니다. 승인·등록은 사람만 합니다`, 409);
    replaceExactOffers(db, draft.id, offers.offers);
    const logReason = logWrite("agent", "draft-exact-offers", draft.id, `${offers.offers.length}건`);
    const status = readDraft(db, draft.id)?.status ?? draft.status;
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      status,
      saved: offers.offers.length,
      logReason,
    });
  } catch (error) {
    return fail(`판매처를 저장하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
