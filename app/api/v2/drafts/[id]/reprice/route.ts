import { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { repriceDraft } from "@/lib/exactOfferStore";
import { SALE_BASIS_LABEL } from "@/lib/exactPrice";
import { DB_PATH } from "@/lib/db";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, funnelBlocked, logWrite, message } from "../../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/v2/drafts/{id}/reprice
 * 저장한 동일상품 실판매가로 판매가를 계산한다. 본문 가격은 무시한다.
 * 최소마진 미달이면 판매가를 내리지 않고 탈락 사유를 반환한다. 승인·쿠팡 쓰기는 하지 않는다.
 */
export async function POST(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  const parsedId = draftIdFromPath(req.nextUrl.pathname);
  if (!parsedId.ok) return fail(parsedId.reason, 400);
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    ensureSourcingSchema(db);
    const priced = repriceDraft(db, parsedId.id);
    if (!priced.ok) return fail(priced.reason, priced.status);
    const { result, status } = priced;
    const logReason = logWrite("agent", "draft-reprice", parsedId.id, result.reason);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: parsedId.id,
      status,
      basis: result.basis,
      basisLabel: result.basis ? SALE_BASIS_LABEL[result.basis] : null,
      salePrice: result.salePrice,
      minMarginPrice: result.minMarginPrice,
      lowestExact: result.lowestExact,
      autoDrop: result.autoDrop,
      reason: result.reason,
      logReason,
    });
  } catch (error) {
    return fail(`가격을 다시 매기지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
