import type { StockLot, StockLotReq, StockRow } from "../api/contract/operations";

/** 사입 재고 화면 — 표기·검사 순수 함수(시험 대상) */

export const STATUS_LABEL: Readonly<Record<StockRow["status"], string>> = {
  out: "없음",
  low: "부족",
  ok: "충분",
  unknown: "모름",
};

export type StockFilter = "all" | StockRow["status"];

export function filterRows(rows: readonly StockRow[], f: StockFilter): StockRow[] {
  return f === "all" ? [...rows] : rows.filter((r) => r.status === f);
}

export interface StockSummary {
  skus: number;
  /** 묶인 돈 합 — 원가를 모르는 상품은 빼고, 몇 개 뺐는지 같이 */
  capital: number;
  capitalUnknown: number;
  inbound: number;
  counts: Record<StockRow["status"], number>;
}

export function summarize(rows: readonly StockRow[]): StockSummary {
  const counts = { out: 0, low: 0, ok: 0, unknown: 0 };
  let capital = 0;
  let capitalUnknown = 0;
  let inbound = 0;
  for (const r of rows) {
    counts[r.status] += 1;
    inbound += r.inbound;
    if (r.capital === null) capitalUnknown += 1;
    else capital += r.capital;
  }
  return { skus: rows.length, capital, capitalUnknown, inbound, counts };
}

export const won = (n: number | null) => (n === null ? "모름" : `${Math.round(n).toLocaleString("ko-KR")}원`);

/** 하루 판매 — 0.05 처럼 작은 값은 "30일에 n개"로 읽히게 */
export function salesText(daily: number | null): string {
  if (daily === null) return "모름";
  if (daily === 0) return "30일 판매 없음";
  if (daily < 1) return `30일 ${Math.round(daily * 30)}개`;
  return `하루 ${daily.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}개`;
}

export function daysText(r: Pick<StockRow, "daysLeft" | "onHand" | "dailySales">): string {
  if (r.onHand !== null && r.onHand <= 0) return "0일";
  if (r.daysLeft === null) return r.dailySales === 0 ? "판매 없음" : "모름";
  return `${r.daysLeft.toLocaleString("ko-KR")}일`;
}

/** 이 상품의 아직 안 들어온 발주 — 오래된 것부터(먼저 시킨 것이 먼저 온다) */
export function openOrders(lots: readonly StockLot[], sku: string): StockLot[] {
  return lots.filter((l) => l.vendorSku === sku && l.kind === "ordered" && !l.closedAt).sort((a, b) => a.at.localeCompare(b.at));
}

export function lotsOf(lots: readonly StockLot[], sku: string): StockLot[] {
  return lots.filter((l) => l.vendorSku === sku);
}

/** 재고를 바꾸는 방향 — 발주는 재고를 바꾸지 않는다(오는 중) */
export function signedQty(l: StockLot): number | null {
  if (l.kind === "ordered") return null;
  return l.kind === "shipped" ? -l.qty : l.qty;
}

export type LotKindInput = StockLotReq["kind"];

export interface LotDraft {
  kind: LotKindInput;
  qty: string;
  unitCost: string;
  note: string;
  fromLotId: number | null;
}

const digits = (s: string) => s.replace(/[\s,원₩개]/g, "");

/** 서버와 같은 한도로 먼저 본다 — 첫 문제 하나만 */
export function checkLot(sku: string, d: LotDraft): { ok: true; req: StockLotReq } | { ok: false; reason: string } {
  const q = digits(d.qty);
  if (!q) return { ok: false, reason: "수량을 넣으십시오" };
  if (d.kind === "adjust" ? !/^[+-]?\d+$/.test(q) : !/^\d+$/.test(q)) return { ok: false, reason: d.kind === "adjust" ? "조정 수량은 정수입니다(빼려면 -)" : "수량은 숫자만 됩니다" };
  const qty = Number(q);
  if (d.kind === "adjust" && qty === 0) return { ok: false, reason: "조정 수량은 0 이 아니어야 합니다" };
  if (d.kind !== "adjust" && qty < 1) return { ok: false, reason: "수량은 1 이상입니다" };
  if (Math.abs(qty) > 100_000) return { ok: false, reason: "수량이 너무 큽니다(10만 개 이하)" };
  let unitCost: number | null = null;
  const c = digits(d.unitCost);
  if (c && d.kind !== "adjust") {
    if (!/^\d+$/.test(c)) return { ok: false, reason: "개당 원가는 숫자(원)만 됩니다" };
    unitCost = Number(c);
    if (unitCost > 10_000_000) return { ok: false, reason: "개당 원가가 1천만 원을 넘습니다" };
  }
  const note = d.note.trim();
  if (d.kind === "adjust" && !note) return { ok: false, reason: "조정 사유를 적으십시오(분실·불량·실사 등)" };
  if (note.length > 200) return { ok: false, reason: "메모는 200자 이하입니다" };
  return {
    ok: true,
    req: {
      vendorSku: sku,
      kind: d.kind,
      qty,
      unitCost,
      note: note || null,
      ...(d.kind === "received" && d.fromLotId !== null ? { fromLotId: d.fromLotId } : {}),
    },
  };
}

export function checkReorder(raw: string): { ok: true; value: number } | { ok: false; reason: string } {
  const v = digits(raw);
  if (!/^\d+$/.test(v)) return { ok: false, reason: "다시 주문할 수량은 0 이상의 정수입니다" };
  const n = Number(v);
  if (n > 100_000) return { ok: false, reason: "10만 개 이하로 정하십시오" };
  return { ok: true, value: n };
}

/** 기록 날짜 "MM.DD" — 저장은 UTC(ISO), 화면은 한국 날짜(운영 원장 order_date 와 같은 기준) */
export function kstDay(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 9 * 3600_000).toISOString();
  return `${d.slice(5, 7)}.${d.slice(8, 10)}`;
}
