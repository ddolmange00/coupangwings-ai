import type { SettlementRes } from "@/ui/src/lib/api/contract/results";
import { cachedCall } from "@/lib/coupangCache";
import { fetchPayouts, fetchRevenue, unwrap, type PayoutItem, type RevenueItem } from "@/lib/coupangOps";
import { env } from "@/lib/env";
import { fail, message } from "../../_lib/http";
import { last30Of, payoutRows } from "../../_lib/results";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** #51 정산 — 지급 예정(최근 3개월) + 최근 30일 매출·수수료·실효 수수료율. 캐시(scope profit) 경유 */
export async function GET() {
  const now = new Date().toISOString();
  if (!env().COUPANG_VENDOR_ID) {
    return Response.json({ ok: true, asOf: now, payouts: { rows: [], reason: null, partial: null }, last30: null, last30Reason: null, vendorMissing: "쿠팡 업체코드가 설정되지 않아 정산을 부르지 못했습니다" } satisfies SettlementRes);
  }
  try {
    const revRaw = (await cachedCall("profit:revenue:30", () => fetchRevenue(30))).data;
    const payRaw = (await cachedCall("profit:payouts:3", () => fetchPayouts(3))).data;
    const rev = unwrap<RevenueItem>(revRaw);
    const pay = unwrap<PayoutItem>(payRaw);
    return Response.json({
      ok: true,
      asOf: now,
      payouts: { rows: pay.error ? [] : payoutRows(pay.rows), reason: pay.error ?? null, partial: payRaw.ok ? (payRaw.data.partialError ?? null) : null },
      last30: rev.error ? null : last30Of(rev.rows),
      last30Reason: rev.error ?? null,
      vendorMissing: null,
    } satisfies SettlementRes);
  } catch (error) {
    return fail(`정산을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
