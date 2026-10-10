import type { NextRequest } from "next/server";
import type { StockSettingRes } from "@/ui/src/lib/api/contract/operations";
import { setReorderAt } from "@/lib/operations";
import { fail, logWrite, message, workerName } from "../../../_lib/http";
import { openOperationsDb } from "../../../_lib/operations";

export const dynamic = "force-dynamic";

/** 다시 주문할 수량 기준(reorderAt) — 이 수량 이하면 재고 "부족" */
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
      const r = setReorderAt(db, body, worker);
      if (!r.ok) return fail(r.reason, 400);
      logWrite(worker, "stock-reorder", r.value.vendorSku, `다시 주문 기준 ${r.value.reorderAt}개`);
      return Response.json({
        ok: true,
        asOf: new Date().toISOString(),
        ...r.value,
        done: `${r.value.reorderAt}개 이하면 부족으로 알립니다`,
      } satisfies StockSettingRes);
    } finally {
      db.close();
    }
  } catch (error) {
    return fail(`기준을 저장하지 못했습니다 — ${message(error)}`, 500);
  }
}
