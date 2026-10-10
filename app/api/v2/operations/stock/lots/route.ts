import type { NextRequest } from "next/server";
import { STOCK_LOT_LABEL, type StockLotRes } from "@/ui/src/lib/api/contract/operations";
import { addStockLot } from "@/lib/operations";
import { fail, logWrite, message, workerName } from "../../../_lib/http";
import { openOperationsDb } from "../../../_lib/operations";

export const dynamic = "force-dynamic";

/** 사입 재고 기록 — 해외 발주 · 입고(발주 받기) · 조정. 출고는 송장 등록이 자동으로 적는다. 쿠팡 쓰기 아님 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    const worker = await workerName();
    const db = openOperationsDb();
    try {
      const r = addStockLot(db, body, worker);
      if (!r.ok) return fail(r.reason, 400);
      const { lot, done } = r.value;
      const detail = [
        `${STOCK_LOT_LABEL[lot.kind]} ${lot.qty}개`,
        lot.unitCost !== null ? `개당 ${lot.unitCost}원` : null,
        lot.fromLotId !== null ? `발주 ${lot.fromLotId}` : null,
        lot.note,
      ].filter(Boolean).join(" · ");
      logWrite(worker, `stock-${lot.kind}`, lot.vendorSku, detail);
      return Response.json({ ok: true, asOf: lot.at, lot, done } satisfies StockLotRes);
    } finally {
      db.close();
    }
  } catch (error) {
    return fail(`재고 기록을 저장하지 못했습니다 — ${message(error)}`, 500);
  }
}
