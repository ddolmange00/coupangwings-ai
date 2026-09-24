import type { TaxRes } from "@/ui/src/lib/api/contract/results";
import { cachedCall } from "@/lib/coupangCache";
import { fetchRevenue, unwrap, type RevenueItem } from "@/lib/coupangOps";
import { env } from "@/lib/env";
import { fail, message } from "../../_lib/http";
import { taxOf, taxWindow } from "../../_lib/results";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** #52 부가세 — 이번 분기(조회 상한 30일, 잘리면 적는다) 매출 부가세·매입세액. 캐시(scope tax) 경유 */
export async function GET() {
  const w = taxWindow(new Date());
  const base = { quarter: w.quarter, from: w.from, to: w.to, truncated: w.truncated, rangeLabel: w.rangeLabel };
  const now = new Date().toISOString();
  if (!env().COUPANG_VENDOR_ID) {
    return Response.json({ ok: true, asOf: now, ...base, quarters: [], totalSales: 0, salesVat: 0, inputVat: 0, reason: null, vendorMissing: "쿠팡 업체코드가 설정되지 않아 매출을 부르지 못했습니다" } satisfies TaxRes);
  }
  try {
    const rev = unwrap<RevenueItem>((await cachedCall(`tax:revenue:${w.days}`, () => fetchRevenue(w.days))).data);
    const t = rev.error ? { quarters: [], totalSales: 0, salesVat: 0, inputVat: 0 } : taxOf(rev.rows);
    return Response.json({ ok: true, asOf: now, ...base, ...t, reason: rev.error ?? null, vendorMissing: null } satisfies TaxRes);
  } catch (error) {
    return fail(`부가세 집계를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
