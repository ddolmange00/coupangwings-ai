import type { OperationsSummaryRes } from "@/ui/src/lib/api/contract/operations";
import { watchAlerts } from "@/lib/db";
import { activeListings } from "@/lib/listings";
import { buildModeSummaries, buildStockRows, readLots, readProxyProgress, readStockSettings, recentOrderLines, type ProxyProgress } from "@/lib/operations";
import { fail, message, openReadOnly } from "../../_lib/http";
import { instructInvoiceRows } from "../../_lib/operations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 홈 — 매입 방식별 상품 수 · 최근 30일 주문·매출(운영 원장) · 할 일 · 경고.
 * 송장 대기 주문은 홈과 같은 캐시 키(home:orders:INSTRUCT:d7)로 — 홈 화면이 이미 받았으면 실호출 없음.
 * 🔴 모르는 값은 null + reason(0 과 모름을 가른다).
 */
export async function GET() {
  const now = new Date();
  try {
    const listings = activeListings();
    const inv = await instructInvoiceRows("home");
    const db = openReadOnly();
    let orders: ReturnType<typeof recentOrderLines>;
    let progress: Map<string, ProxyProgress> = new Map();
    let stockRows: ReturnType<typeof buildStockRows>;
    try {
      orders = recentOrderLines(db, now);
      progress = db ? readProxyProgress(db) : new Map();
      stockRows = buildStockRows({
        listings,
        lots: db ? readLots(db) : [],
        settings: db ? readStockSettings(db) : new Map(),
        orderLines: orders.lines,
      });
    } finally {
      db?.close();
    }
    const watch = watchAlerts(500);
    const domesticAlerts = watch.ok ? watch.data.filter((a) => !a.resolved && (a.kind === "soldout" || a.kind === "price_up")).length : null;
    const modes = buildModeSummaries({
      listings,
      orderLines: orders.lines,
      ordersReason: orders.reason,
      ordersAsOf: orders.asOf,
      invoice: inv.rows,
      invoiceReason: inv.reason,
      proxyProgress: progress,
      stockRows,
      domesticAlerts,
      watchReason: watch.ok ? null : `공급사 감시 경보를 읽지 못했습니다 — ${watch.reason}`,
      now,
    });
    return Response.json({ ok: true, asOf: now.toISOString(), modes } satisfies OperationsSummaryRes);
  } catch (error) {
    return fail(`방식별 요약을 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
