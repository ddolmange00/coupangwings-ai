import type { PayoutRow } from "@/ui/src/lib/api/contract/results";
import type { PayoutItem, RevenueItem } from "../../../../lib/coupangOps.ts";

/**
 * S12 #51·#52 모양 — app/profit/page.tsx:18-44 · app/tax/page.tsx:28-65 를 순수 함수로(시험 대상).
 * 🔴 쿠팡 정산 조회는 최대 31일·어제까지 — 분기가 더 길면 30일로 자르고 잘렸다고 적는다.
 */

const saleOf = (r: RevenueItem) => r.saleAmount ?? (r.salePrice ?? 0) * (r.quantity ?? 1);

export function last30Of(rows: readonly RevenueItem[]) {
  const sum = (f: (r: RevenueItem) => number | undefined) => rows.reduce((n, r) => n + (f(r) ?? 0), 0);
  const sales = sum(saleOf);
  const fee = sum((r) => r.serviceFee);
  const feeVat = sum((r) => r.serviceFeeVat);
  return { sales, fee, feeVat, settlement: sum((r) => r.settlementAmount), feeRate: sales > 0 ? (fee + feeVat) / sales : null, rows: rows.length };
}

const PAYOUT_STATUS: Readonly<Record<string, string>> = { DONE: "지급 완료", SUBJECT: "지급 예정" };

export function payoutRows(rows: readonly PayoutItem[]): PayoutRow[] {
  return [...rows]
    .sort((a, b) => String(b.paymentDate ?? b.settlementDate ?? "").localeCompare(String(a.paymentDate ?? a.settlementDate ?? "")))
    .map((p) => ({
      month: p.revenueRecognitionYearMonth ?? null,
      settlementDate: p.settlementDate ?? null,
      paymentDate: p.paymentDate ?? null,
      type: p.settlementType ?? null,
      sale: p.totalSale ?? p.saleAmount ?? null,
      fee: p.serviceFee ?? null,
      amount: p.finalAmount ?? p.settlementAmount ?? null,
      status: p.status ? (PAYOUT_STATUS[p.status] ?? p.status) : "상태 모름",
    }));
}

export const REVENUE_MAX_DAYS = 30;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** 이번 분기 조회 구간 — lib/coupangOps.ts fetchRevenue 와 같은 날짜 계산 */
export function taxWindow(now: Date): { quarter: number; days: number; truncated: boolean; from: string; to: string; rangeLabel: string } {
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  const quarterStart = new Date(now.getFullYear(), (quarter - 1) * 3, 1);
  const daysInQuarter = Math.floor((now.getTime() - quarterStart.getTime()) / 86_400_000);
  const days = Math.min(Math.max(daysInQuarter, 1), REVENUE_MAX_DAYS);
  const from = ymd(new Date(now.getTime() - days * 86_400_000));
  const to = ymd(new Date(now.getTime() - 86_400_000));
  const rangeLabel =
    daysInQuarter >= 1
      ? `이번 분기(${quarter}분기) 집계 — ${from} ~ ${to}`
      : `이번 분기(${quarter}분기)는 아직 조회할 날이 없습니다 — 표시 구간 ${from} ~ ${to}는 지난 분기입니다`;
  return { quarter, days, truncated: daysInQuarter > REVENUE_MAX_DAYS, from, to, rangeLabel };
}

function quarterOf(iso?: string): string {
  if (!iso) return "?";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "?";
  return `${d.getFullYear()} ${Math.floor(d.getMonth() / 3) + 1}분기`;
}

export function taxOf(rows: readonly RevenueItem[]) {
  const byQ = new Map<string, { sales: number; fee: number; feeVat: number; rows: number }>();
  for (const r of rows) {
    const q = quarterOf(r.recognitionDate);
    const cur = byQ.get(q) ?? { sales: 0, fee: 0, feeVat: 0, rows: 0 };
    cur.sales += saleOf(r);
    cur.fee += r.serviceFee ?? 0;
    cur.feeVat += r.serviceFeeVat ?? 0;
    cur.rows += 1;
    byQ.set(q, cur);
  }
  const quarters = [...byQ.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([quarter, v]) => ({ quarter, ...v }));
  const totalSales = quarters.reduce((n, q) => n + q.sales, 0);
  return { quarters, totalSales, salesVat: Math.round(totalSales / 11), inputVat: quarters.reduce((n, q) => n + q.feeVat, 0) };
}
