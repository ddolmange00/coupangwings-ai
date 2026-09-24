/**
 * S12 성과 — Node 어댑터(`app/api/v2/results/**`).
 *   #49 GET  /api/v2/results/sales?period=week|month&group=top|mid|keyword|mode|product&at=   운영 원장 집계(읽기 전용, 외부 호출 0)
 *   #50 POST /api/v2/results/sales/snapshot                                                   지금 적재(쿠팡 조회 3종 → 원장 쓰기)
 *   #51 GET  /api/v2/results/settlement                                                       지급 예정(3개월) · 30일 매출·수수료
 *   #52 GET  /api/v2/results/tax                                                              이번 분기 부가세(30일 상한 표기)
 *
 * 원본 타입: lib/opsLedger.ts(OpsMetrics·OpsGroupRow·OpsSeriesPoint·OpsReport·RunState·OpsSnapshotResult) — 복사본이다.
 * 🔴 모든 비율 옆에 분모. 원가 미등록은 실마진에 섞지 않고 따로 센다. "상품별 실마진 30일 표"는 없다(판매 기록 "상품" 묶음과 같은 산식).
 */
import type { Res } from "./common";

export type OpsPeriod = "week" | "month";
export type OpsGroupBy = "top" | "mid" | "keyword" | "mode" | "product";
export type OpsKind = "orders" | "returns" | "revenue";

export interface OpsMetrics {
  orders: number;
  orderedQuantity: number;
  cancelQuantity: number;
  quantity: number;
  sales: number;
  returnQuantity: number;
  returnRate: number | null;
  cancelRate: number | null;
  settlement: number;
  margin: number | null;
  marginSales: number;
  marginRate: number | null;
  costMissing: { rows: number; quantity: number; settlement: number };
  incomplete: { orders: number; receipts: number; revenue: number };
}

export interface OpsGroupRow extends OpsMetrics {
  key: string;
  label: string;
  unlinked: boolean;
  products: number;
  reasons: { reason: string; products: number }[];
}

export interface OpsSeriesPoint {
  period: string;
  orders: number;
  quantity: number;
  cancelQuantity: number;
  sales: number;
  returnQuantity: number;
  margin: number | null;
}

type Count = { lines: number; quantity: number };

export interface OpsReport {
  period: OpsPeriod;
  groupBy: OpsGroupBy;
  at: string | null;
  totals: OpsMetrics;
  groups: OpsGroupRow[];
  series: OpsSeriesPoint[];
  products: { total: number; linked: number; unlinked: number; reasons: { reason: string; products: number }[] };
  costIssues: { reason: string; products: number }[];
  categorySources: Record<"coupang" | "predict" | "seed", number>;
  orphanReceipts: { returns: Count; cancels: Count };
  receiptsCountedByPurchase: number;
}

export interface SnapshotRunRow {
  runId: number;
  startedAt: string;
  finishedAt: string | null;
  trigger: string;
  ordersUpserted: number;
  returnsUpserted: number;
  revenueUpserted: number;
  failures: string[];
}

export interface RunState {
  lastFinished: SnapshotRunRow | null;
  unfinished: SnapshotRunRow | null;
  lastOk: Record<OpsKind, string | null>;
  gaps: string[];
}

export type SalesRes = Res<{
  /** null = 한 번도 적재하지 않음 */
  runs: RunState | null;
  ledgerRows: { orders: number; returns: number; revenue: number };
  report: OpsReport;
  issues: string[];
}>;

export type SnapshotRes = Res<{
  runId: number;
  ordersUpserted: number;
  returnsUpserted: number;
  revenueUpserted: number;
  failures: string[];
  windows: Record<OpsKind, number>;
  gaps: string[];
  startedAt: string;
  finishedAt: string;
  /** 이미 도는 적재에 합류했다 */
  joined: boolean;
}>;

export interface PayoutRow {
  month: string | null;
  settlementDate: string | null;
  paymentDate: string | null;
  type: string | null;
  sale: number | null;
  fee: number | null;
  amount: number | null;
  /** 지급 완료 · 지급 예정 · 원문 */
  status: string;
}

export type SettlementRes = Res<{
  payouts: { rows: PayoutRow[]; reason: string | null; partial: string | null };
  /** 최근 30일 매출 인식 기준 */
  last30: {
    sales: number;
    fee: number;
    feeVat: number;
    settlement: number;
    /** (수수료+수수료 부가세) ÷ 매출. 매출 0 이면 null */
    feeRate: number | null;
    rows: number;
  } | null;
  last30Reason: string | null;
  vendorMissing: string | null;
}>;

export type TaxRes = Res<{
  quarter: number;
  /** 조회 구간 — 쿠팡 정산 조회는 31일 상한, 어제까지 */
  from: string;
  to: string;
  /** 분기 시작이 30일보다 이전이라 앞부분을 못 봤다 */
  truncated: boolean;
  rangeLabel: string;
  quarters: { quarter: string; sales: number; fee: number; feeVat: number; rows: number }[];
  totalSales: number;
  /** 매출 부가세 = 매출(공급대가) ÷ 11 */
  salesVat: number;
  /** 매입세액 = 쿠팡 수수료 세금계산서 부가세 */
  inputVat: number;
  reason: string | null;
  vendorMissing: string | null;
}>;
