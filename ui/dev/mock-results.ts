import type { OpsGroupBy, OpsGroupRow, OpsMetrics, OpsSeriesPoint, SalesRes, SettlementRes, TaxRes } from "../src/lib/api/contract/results.ts";

/** 가짜 S12 응답(dev:mock 전용) */
const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
let loaded = true;

function metrics(sales: number, qty: number, ret: number, margin: number | null, missing = 0): OpsMetrics {
  const ordered = qty + Math.round(qty * 0.05);
  return {
    orders: Math.max(1, Math.round(qty * 0.9)), orderedQuantity: ordered, cancelQuantity: ordered - qty, quantity: qty, sales,
    returnQuantity: ret, returnRate: qty > 0 ? ret / qty : null, cancelRate: ordered > 0 ? (ordered - qty) / ordered : null,
    settlement: Math.round(sales * 0.88), margin, marginSales: margin === null ? 0 : Math.round(sales * 0.8), marginRate: margin === null ? null : margin / Math.round(sales * 0.8),
    costMissing: { rows: missing, quantity: missing * 2, settlement: missing * 14000 }, incomplete: { orders: 0, receipts: missing ? 1 : 0, revenue: 0 },
  };
}
const row = (key: string, label: string, sales: number, qty: number, ret: number, margin: number | null, products: number, unlinked = false): OpsGroupRow => ({
  ...metrics(sales, qty, ret, margin, unlinked ? 3 : 0), key, label, unlinked, products,
  reasons: unlinked ? [{ reason: "카테고리 코드 없음", products: 2 }, { reason: "쿠팡 목록에 없음", products: 1 }] : [],
});
const GROUPS: Record<OpsGroupBy, OpsGroupRow[]> = {
  top: [row("1", "주방용품", 1_842_000, 142, 4, 351_000, 6), row("2", "생활용품", 1_220_500, 98, 7, 188_000, 4), row("3", "스포츠/레저", 684_000, 36, 3, -12_000, 2), row("u", "연결 안 됨", 214_000, 18, 1, null, 3, true)],
  mid: [row("11", "수납/정리", 1_120_000, 88, 2, 240_000, 3), row("12", "욕실용품", 830_000, 61, 5, 122_000, 3), row("13", "요가/필라테스", 684_000, 36, 3, -12_000, 2), row("u", "연결 안 됨", 214_000, 18, 1, null, 3, true)],
  keyword: [row("수저통", "수저통", 980_000, 80, 1, 210_000, 2), row("요가매트", "요가매트", 684_000, 36, 3, -12_000, 2), row("u", "연결 안 됨", 214_000, 18, 1, null, 3, true)],
  mode: [row("pb", "사입(위탁)", 3_200_000, 250, 12, 510_000, 10), row("u", "연결 안 됨", 214_000, 18, 1, null, 3, true)],
  product: [row("15000500", "스텐 수저통 3구", 980_000, 80, 1, 210_000, 1), row("15000510", "TPE 요가매트 8mm", 684_000, 36, 3, -12_000, 1), row("15000520", "규조토 발매트", 520_000, 44, 6, 61_000, 1)],
};
function series(period: "week" | "month"): OpsSeriesPoint[] {
  const out: OpsSeriesPoint[] = [];
  const n = period === "week" ? 12 : 6;
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * (period === "week" ? 7 : 30) * 86_400_000);
    if (period === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const key = period === "week" ? d.toISOString().slice(0, 10) : d.toISOString().slice(0, 7);
    const sales = Math.round((220_000 + ((n - i) * 37_000) % 180_000) * (period === "week" ? 1 : 4));
    out.push({ period: key, orders: Math.round(sales / 14_000), quantity: Math.round(sales / 12_500), cancelQuantity: 1, sales, returnQuantity: i % 3, margin: i === 0 ? null : Math.round(sales * 0.14) });
  }
  return out;
}

export function handleResults(method: string, url: URL): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (method === "GET" && p === "/api/v2/results/sales") {
    const period = url.searchParams.get("period") === "month" ? "month" : "week";
    const group = (url.searchParams.get("group") ?? "top") as OpsGroupBy;
    const at = url.searchParams.get("at");
    const groups = (GROUPS[group] ?? GROUPS.top).map((g) => (at ? { ...g, sales: Math.round(g.sales / 6), quantity: Math.max(1, Math.round(g.quantity / 6)) } : g));
    const total = metrics(groups.reduce((s, g) => s + g.sales, 0), groups.reduce((s, g) => s + g.quantity, 0), 15, at ? 90_000 : 527_000, 3);
    const res: SalesRes = {
      ok: true, asOf: now(),
      runs: loaded ? {
        lastFinished: { runId: 12, startedAt: ago(3.1), finishedAt: ago(3), trigger: "manual", ordersUpserted: 42, returnsUpserted: 5, revenueUpserted: 61, failures: ["매출 조회 2026-09-01~09-03 — 쿠팡 429(요청 한도), 다음 적재에서 이어 받습니다"] },
        unfinished: null, lastOk: { orders: ago(3), returns: ago(3), revenue: ago(27) }, gaps: [],
      } : null,
      ledgerRows: loaded ? { orders: 912, returns: 44, revenue: 1203 } : { orders: 0, returns: 0, revenue: 0 },
      report: {
        period, groupBy: group, at, totals: total, groups, series: series(period),
        products: { total: 15, linked: 12, unlinked: 3, reasons: [{ reason: "카테고리 코드 없음", products: 2 }, { reason: "쿠팡 목록에 없음", products: 1 }] },
        costIssues: [{ reason: "원가 장부에 없음", products: 3 }], categorySources: { coupang: 9, predict: 2, seed: 1 },
        orphanReceipts: { returns: { lines: 2, quantity: 2 }, cancels: { lines: 0, quantity: 0 } }, receiptsCountedByPurchase: 1,
      },
      issues: [],
    };
    return { status: 200, body: res };
  }
  if (method === "POST" && p === "/api/v2/results/sales/snapshot") {
    loaded = true;
    return { status: 200, body: { ok: true, asOf: now(), runId: 13, ordersUpserted: 7, returnsUpserted: 1, revenueUpserted: 9, failures: [], windows: { orders: 1, returns: 1, revenue: 1 }, gaps: [], startedAt: ago(0.01), finishedAt: now(), joined: false } };
  }
  if (method === "GET" && p === "/api/v2/results/settlement") {
    const res: SettlementRes = {
      ok: true, asOf: now(),
      payouts: {
        rows: [
          { month: "2026-09", settlementDate: "2026-09-30", paymentDate: "2026-10-15", type: "WEEKLY", sale: 1_120_000, fee: 121_000, amount: 985_000, status: "지급 예정" },
          { month: "2026-08", settlementDate: "2026-08-31", paymentDate: "2026-09-15", type: "MONTHLY", sale: 2_430_000, fee: 262_000, amount: 2_140_000, status: "지급 완료" },
          { month: "2026-07", settlementDate: "2026-07-31", paymentDate: "2026-08-14", type: "MONTHLY", sale: 1_980_000, fee: 214_000, amount: 1_742_000, status: "지급 완료" },
        ],
        reason: null, partial: null,
      },
      last30: { sales: 2_612_000, fee: 282_000, feeVat: 28_200, settlement: 2_301_800, feeRate: 310_200 / 2_612_000, rows: 188 },
      last30Reason: null, vendorMissing: null,
    };
    return { status: 200, body: res };
  }
  if (method === "GET" && p === "/api/v2/results/tax") {
    const res: TaxRes = {
      ok: true, asOf: now(), quarter: 3, from: "2026-08-25", to: "2026-09-23", truncated: true, rangeLabel: "이번 분기(3분기) 집계 — 2026-08-25 ~ 2026-09-23",
      quarters: [{ quarter: "2026 3분기", sales: 2_612_000, fee: 282_000, feeVat: 28_200, rows: 188 }],
      totalSales: 2_612_000, salesVat: Math.round(2_612_000 / 11), inputVat: 28_200, reason: null, vendorMissing: null,
    };
    return { status: 200, body: res };
  }
  return null;
}
