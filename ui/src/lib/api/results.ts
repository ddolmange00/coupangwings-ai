import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { OpsGroupBy, OpsPeriod, SalesRes, SettlementRes, SnapshotRes, TaxRes } from "./contract/results";

/** S12 호출 — #49~#52 */

export function fetchSales(period: OpsPeriod, group: OpsGroupBy, at: string | null, fetcher?: Fetcher): Promise<SalesRes | CallFail> {
  const sp = new URLSearchParams({ period, group });
  if (at) sp.set("at", at);
  return getJson<SalesRes>(`/api/v2/results/sales?${sp.toString()}`, { fetcher });
}
export function snapshotSales(): Promise<SnapshotRes | CallFail> {
  return sendJson<SnapshotRes>("POST", "/api/v2/results/sales/snapshot", undefined);
}
export function fetchSettlement(fetcher?: Fetcher): Promise<SettlementRes | CallFail> {
  return getJson<SettlementRes>("/api/v2/results/settlement", { fetcher });
}
export function fetchTax(fetcher?: Fetcher): Promise<TaxRes | CallFail> {
  return getJson<TaxRes>("/api/v2/results/tax", { fetcher });
}
