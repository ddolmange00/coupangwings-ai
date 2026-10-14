import type { StockRes } from "@/ui/src/lib/api/contract/operations";
import { listingsFileIssue, activeListings } from "@/lib/listings";
import { buildStockRows, readLots, readStockSettings, recentOrderLines } from "@/lib/operations";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * 해외 사입 재고 — 등록 장부의 사입 상품 + 재고 장부(stock_lot)에 기록이 있는 상품.
 * 재고 = 입고 + 조정 − 출고(이 앱의 송장 등록이 적는다). 하루 판매는 운영 원장(최근 30일 주문 적재)에서.
 */
export async function GET() {
  const now = new Date();
  try {
    const listings = activeListings();
    const reasons: string[] = [];
    const issue = listingsFileIssue();
    if (issue) reasons.push(issue);
    const db = openReadOnly();
    if (!db) {
      reasons.push(NO_DB_REASON);
      const rows = buildStockRows({ listings, lots: [], settings: new Map(), orderLines: null });
      return Response.json({ ok: true, asOf: now.toISOString(), rows, lots: [], reason: reasons.join(" · ") } satisfies StockRes);
    }
    try {
      const lots = readLots(db);
      const settings = readStockSettings(db);
      const sales = recentOrderLines(db, now);
      if (sales.reason) reasons.push(`하루 판매 모름 — ${sales.reason}`);
      const rows = buildStockRows({ listings, lots, settings, orderLines: sales.lines });
      return Response.json({ ok: true, asOf: now.toISOString(), rows, lots, reason: reasons.length ? reasons.join(" · ") : null } satisfies StockRes);
    } finally {
      db.close();
    }
  } catch (error) {
    return fail(`사입 재고를 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
