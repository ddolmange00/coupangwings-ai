import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CoupangResult } from "./coupang.ts";
import {
  fetchOrders,
  fetchReturns,
  fetchRevenue,
  ORDER_STATUS,
  type OrderSheet,
  type ReturnRequest,
  type RevenueItem,
} from "./coupangOps.ts";
import { costsFileIssue, readCosts, type CostBook, type CostEntry } from "./costs.ts";
import { listingsFileIssue, readListings, type Listing } from "./listings.ts";
import { readApprovalLog, type ApprovalRecord } from "./approvalsLog.ts";
import { dataPath } from "./paths.ts";
import { indexCategoryPaths, parseCategoryTree } from "./sourcingSeeds.ts";

/**
 * 운영 원장 — 쿠팡 주문·반품/취소·매출 인식을 **날마다 쌓아 두는** 표와 그 집계.
 *
 * 대표님 지시(2026-09-23): "판매 데이터 누적되면서 어떤 카테고리, 어떤 상품군이 잘 팔리고 마진이
 * 좋았는지, 반품률은 뭐가 제일 낮은지 등등 운영하면서 필요한 데이터 누적되면서 차트식으로 기록이 되고
 * 더 효율적인 운영을 위한 내용이 들어가야 함."
 *
 * 🔴 지금까지 주문·반품·정산 화면은 그때그때 조회만 하고 **아무것도 남기지 않았다.** 쿠팡 조회 창(7일·30일)을
 *    벗어난 판매는 사라졌다. 여기가 그 생산자다 — 적재는 runOpsSnapshot, 소비는 aggregateOps(app/ops/page.tsx).
 *
 * 🔴 열은 lib/coupangOps.ts 타입과 **공식 명세에서 확인한 필드만** 뽑는다(지어내지 않는다). 행마다 원문 JSON(raw)을
 *    남겨 스키마가 드러나면 다시 뽑을 수 있게 한다. raw 는 **그 행의 원소**(orderItems[i] · returnItems[i] · 매출 품목)다.
 *    발주서·반품 머리(주문자·수취인이 들어오는 자리)는 타입에 있는 열만 남기고 통째로 보관하지 않는다.
 */

// --- 표 -------------------------------------------------------------------

function columnsOf(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as unknown as { name: string }[]).map((c) => c.name),
  );
}

/** 표는 이 모듈 한 곳에서만 만든다(lib/sourcingSchema.ts 는 소싱 작업자 소유). */
export function ensureOpsLedger(db: DatabaseSync): void {
  db.exec(`
    -- 발주서 품목 한 줄. 같은 주문이 상태를 옮겨 다시 조회돼도 한 행으로 갱신된다.
    CREATE TABLE IF NOT EXISTS ops_order_line (
      order_id TEXT NOT NULL,
      shipment_box_id TEXT NOT NULL DEFAULT '',
      -- 옵션ID(vendorItemId). 없으면 '#순번'. 같은 박스에서 겹치면 '#순번'을 덧붙인다.
      line_key TEXT NOT NULL,
      ordered_at TEXT,
      -- orderedAt 앞 10자(달력일). 형식이 다르면 NULL.
      order_date TEXT,
      vendor_item_id TEXT,
      seller_product_name TEXT,
      vendor_item_name TEXT,
      -- shippingCount
      quantity INTEGER,
      -- salesPrice — 단가로 쓴다(app/orders/page.tsx 의 실마진 계산과 같은 해석)
      sales_price INTEGER,
      status TEXT,
      raw TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (order_id, shipment_box_id, line_key)
    );
    CREATE INDEX IF NOT EXISTS idx_ops_order_date ON ops_order_line(order_date);

    -- 반품·취소 접수 품목 한 줄. receipt_type 으로 반품(RETURN)과 취소(CANCEL)를 가른다(공식 명세의 두 값).
    CREATE TABLE IF NOT EXISTS ops_return_line (
      receipt_id TEXT NOT NULL,
      -- returnItems[].vendorItemName. 없으면 '#순번', 품목이 없으면 '*'.
      line_key TEXT NOT NULL,
      order_id TEXT,
      created_at TEXT,
      receipt_date TEXT,
      receipt_type TEXT,
      receipt_status TEXT,
      reason_code TEXT,
      reason_category TEXT,
      vendor_item_name TEXT,
      -- purchaseCount(주문 수량)
      quantity INTEGER,
      -- returnItems[].vendorItemId(옵션ID) — 명세 필드
      vendor_item_id TEXT,
      -- returnItems[].cancelCount(접수 수량) — 명세 필드. 반품·취소 수량은 이것으로 센다
      cancel_count INTEGER,
      raw TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (receipt_id, line_key)
    );
    CREATE INDEX IF NOT EXISTS idx_ops_return_order ON ops_return_line(order_id);

    -- 매출 인식 한 줄(revenue-history 품목). 정산 예정액·수수료가 여기서 온다.
    CREATE TABLE IF NOT EXISTS ops_revenue_line (
      order_id TEXT NOT NULL,
      vendor_item_id TEXT NOT NULL,
      -- SALE(판매) · REFUND(환불) — 명세의 두 값. 금액 부호는 이것으로 맞춘다
      sale_type TEXT NOT NULL DEFAULT '',
      recognition_date TEXT NOT NULL,
      product_name TEXT,
      quantity INTEGER,
      sale_price INTEGER,
      sale_amount INTEGER,
      service_fee INTEGER,
      service_fee_vat INTEGER,
      settlement_amount INTEGER,
      raw TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (order_id, vendor_item_id, sale_type, recognition_date)
    );
    CREATE INDEX IF NOT EXISTS idx_ops_revenue_date ON ops_revenue_line(recognition_date);

    -- 적재 실행 기록 — 화면의 "마지막 적재·실패 사유·못 메운 구간"과 다음 조회 기간이 여기서 나온다.
    CREATE TABLE IF NOT EXISTS ops_snapshot_run (
      run_id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      trigger TEXT NOT NULL,
      orders_upserted INTEGER NOT NULL DEFAULT 0,
      returns_upserted INTEGER NOT NULL DEFAULT 0,
      revenue_upserted INTEGER NOT NULL DEFAULT 0,
      failures_json TEXT NOT NULL DEFAULT '[]',
      -- 종류별로 기간 전체를 빠짐없이 받아 적재했나(1) — 다음 조회 기간의 기준점
      orders_ok INTEGER,
      returns_ok INTEGER,
      revenue_ok INTEGER,
      windows_json TEXT NOT NULL DEFAULT '{}',
      gaps_json TEXT NOT NULL DEFAULT '[]'
    );
  `);
  // 첫 판(2026-09-23 오전)으로 만든 원장에는 아래 열이 없다 — 있으면 건너뛴다.
  const add = (table: string, name: string, declaration: string) => {
    if (!columnsOf(db, table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
  };
  add("ops_return_line", "vendor_item_id", "TEXT");
  add("ops_return_line", "cancel_count", "INTEGER");
  add("ops_snapshot_run", "orders_ok", "INTEGER");
  add("ops_snapshot_run", "returns_ok", "INTEGER");
  add("ops_snapshot_run", "revenue_ok", "INTEGER");
  add("ops_snapshot_run", "windows_json", "TEXT NOT NULL DEFAULT '{}'");
  add("ops_snapshot_run", "gaps_json", "TEXT NOT NULL DEFAULT '[]'");
}

// --- 적재 -----------------------------------------------------------------

const DAY_MS = 86_400_000;
const text = (value: unknown): string | null =>
  value == null || String(value).trim() === "" ? null : String(value).trim();
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const dayOf = (value: unknown): string | null => {
  const head = typeof value === "string" ? value.slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(head) ? head : null;
};
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 같은 부모 안에서 키가 겹치면 순번을 덧붙인다 — 한 번의 적재에서 행이 서로를 덮지 않게. */
function uniqueKey(base: string, index: number, used: Set<string>): string {
  const key = used.has(base) ? `${base}#${index}` : base;
  used.add(key);
  return key;
}

interface WriteOutcome {
  written: number;
  notes: string[];
}

function writeOrders(db: DatabaseSync, sheets: OrderSheet[], at: string): WriteOutcome {
  const stmt = db.prepare(
    `INSERT INTO ops_order_line(order_id, shipment_box_id, line_key, ordered_at, order_date, vendor_item_id,
       seller_product_name, vendor_item_name, quantity, sales_price, status, raw, first_seen_at, last_seen_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(order_id, shipment_box_id, line_key) DO UPDATE SET
       ordered_at=excluded.ordered_at, order_date=excluded.order_date, vendor_item_id=excluded.vendor_item_id,
       seller_product_name=excluded.seller_product_name, vendor_item_name=excluded.vendor_item_name,
       quantity=excluded.quantity, sales_price=excluded.sales_price, status=excluded.status,
       raw=excluded.raw, last_seen_at=excluded.last_seen_at`,
  );
  let written = 0;
  let noOrderId = 0;
  let noItems = 0;
  for (const sheet of sheets) {
    const orderId = text(sheet.orderId);
    if (!orderId) {
      noOrderId += 1;
      continue;
    }
    const items = sheet.orderItems ?? [];
    if (items.length === 0) {
      noItems += 1;
      continue;
    }
    const box = text(sheet.shipmentBoxId) ?? "";
    const used = new Set<string>();
    items.forEach((item, index) => {
      const vendorItemId = text(item.vendorItemId);
      stmt.run(
        orderId,
        box,
        uniqueKey(vendorItemId ?? `#${index}`, index, used),
        text(sheet.orderedAt),
        dayOf(sheet.orderedAt),
        vendorItemId,
        text(item.sellerProductName),
        text(item.vendorItemName),
        num(item.shippingCount),
        num(item.salesPrice),
        text(sheet.status),
        JSON.stringify(item),
        at,
        at,
      );
      written += 1;
    });
  }
  const notes: string[] = [];
  if (noOrderId > 0) notes.push(`발주서 ${noOrderId}건은 주문번호(orderId)가 없어 적재하지 않았습니다`);
  if (noItems > 0) notes.push(`발주서 ${noItems}건은 품목(orderItems)이 없어 적재하지 않았습니다`);
  return { written, notes };
}

/**
 * 반품 품목. 타입(ReturnRequest.returnItems)에는 품목명·주문 수량만 있지만 공식 명세
 * (developers.coupang.com return-cancellation-request-list-query, 2026-09-23 확인)에는
 * vendorItemId(옵션ID)·cancelCount(접수 수량)도 있다. 명세에 있는 이 둘만 더 읽는다.
 */
type ReturnItemDoc = NonNullable<ReturnRequest["returnItems"]>[number] & { vendorItemId?: number; cancelCount?: number };

function writeReturns(db: DatabaseSync, requests: ReturnRequest[], at: string): WriteOutcome {
  const stmt = db.prepare(
    `INSERT INTO ops_return_line(receipt_id, line_key, order_id, created_at, receipt_date, receipt_type, receipt_status,
       reason_code, reason_category, vendor_item_name, quantity, vendor_item_id, cancel_count, raw, first_seen_at, last_seen_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(receipt_id, line_key) DO UPDATE SET
       order_id=excluded.order_id, created_at=excluded.created_at, receipt_date=excluded.receipt_date,
       receipt_type=excluded.receipt_type, receipt_status=excluded.receipt_status, reason_code=excluded.reason_code,
       reason_category=excluded.reason_category, vendor_item_name=excluded.vendor_item_name,
       quantity=excluded.quantity, vendor_item_id=excluded.vendor_item_id, cancel_count=excluded.cancel_count,
       raw=excluded.raw, last_seen_at=excluded.last_seen_at`,
  );
  let written = 0;
  let noReceipt = 0;
  for (const request of requests) {
    const receiptId = text(request.receiptId);
    if (!receiptId) {
      noReceipt += 1;
      continue;
    }
    const head = [
      text(request.orderId),
      text(request.createdAt),
      dayOf(request.createdAt),
      text(request.receiptType),
      text(request.receiptStatus),
      text(request.reasonCode),
      text(request.cancelReasonCategory1),
    ] as const;
    const items = (request.returnItems ?? []) as ReturnItemDoc[];
    if (items.length === 0) {
      // 품목 없는 접수도 접수 사실은 남긴다 — 수량을 모르므로 NULL(0 으로 섞지 않는다).
      stmt.run(receiptId, "*", ...head, null, null, null, null, JSON.stringify({}), at, at);
      written += 1;
      continue;
    }
    const used = new Set<string>();
    items.forEach((item, index) => {
      const name = text(item.vendorItemName);
      stmt.run(
        receiptId,
        uniqueKey(name ?? `#${index}`, index, used),
        ...head,
        name,
        num(item.purchaseCount),
        text(item.vendorItemId),
        num(item.cancelCount),
        JSON.stringify(item),
        at,
        at,
      );
      written += 1;
    });
  }
  return {
    written,
    notes: noReceipt > 0 ? [`반품·취소 ${noReceipt}건은 접수번호(receiptId)가 없어 적재하지 않았습니다`] : [],
  };
}

/**
 * 매출내역 품목. 공식 명세(developers.coupang.com 360033922413, 2026-09-23 확인)는 data[] 한 건이
 * { orderId, saleType, recognitionDate, …, items[]: { vendorItemId, productName, vendorItemName, quantity, salePrice,
 *   saleAmount, serviceFee, serviceFeeVat, settlementAmount } } 로 **품목이 중첩**돼 있다.
 * lib/coupangOps.ts 의 RevenueItem 타입은 평평한 모양이다(실응답 미확인) — 두 모양을 다 받는다:
 * items 배열이 있으면 품목마다 한 행, 없으면 그 건 자체를 한 행으로.
 */
interface RevenueDocItem {
  vendorItemId?: number;
  productName?: string;
  vendorItemName?: string;
  quantity?: number;
  salePrice?: number;
  saleAmount?: number;
  serviceFee?: number;
  serviceFeeVat?: number;
  settlementAmount?: number;
}
type RevenueEntry = RevenueItem & { items?: RevenueDocItem[] };

function writeRevenue(db: DatabaseSync, entries: RevenueItem[], at: string): WriteOutcome {
  const stmt = db.prepare(
    `INSERT INTO ops_revenue_line(order_id, vendor_item_id, sale_type, recognition_date, product_name, quantity,
       sale_price, sale_amount, service_fee, service_fee_vat, settlement_amount, raw, first_seen_at, last_seen_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(order_id, vendor_item_id, sale_type, recognition_date) DO UPDATE SET
       product_name=excluded.product_name, quantity=excluded.quantity, sale_price=excluded.sale_price,
       sale_amount=excluded.sale_amount, service_fee=excluded.service_fee, service_fee_vat=excluded.service_fee_vat,
       settlement_amount=excluded.settlement_amount, raw=excluded.raw, last_seen_at=excluded.last_seen_at`,
  );
  let written = 0;
  let noKey = 0;
  let noItems = 0;
  let collided = 0;
  const seen = new Set<string>();
  for (const entry of entries as RevenueEntry[]) {
    const { items, ...head } = entry;
    const lines: { item: RevenueDocItem; raw: string }[] = Array.isArray(items)
      ? items.map((item) => ({ item, raw: JSON.stringify({ head, item }) }))
      : [{ item: entry, raw: JSON.stringify(entry) }];
    if (lines.length === 0) {
      noItems += 1;
      continue;
    }
    for (const { item, raw } of lines) {
      const orderId = text(head.orderId);
      const vendorItemId = text(item.vendorItemId);
      const date = dayOf(head.recognitionDate);
      if (!orderId || !vendorItemId || !date) {
        noKey += 1;
        continue;
      }
      const saleType = text(head.saleType) ?? "";
      const key = [orderId, vendorItemId, saleType, date].join("\u0000");
      if (seen.has(key)) collided += 1;
      seen.add(key);
      stmt.run(
        orderId,
        vendorItemId,
        saleType,
        date,
        text(item.productName) ?? text((item as RevenueDocItem).vendorItemName),
        num(item.quantity),
        num(item.salePrice),
        num(item.saleAmount),
        num(item.serviceFee),
        num(item.serviceFeeVat),
        num(item.settlementAmount),
        raw,
        at,
        at,
      );
      written += 1;
    }
  }
  const notes: string[] = [];
  if (noKey > 0) {
    notes.push(`매출 ${noKey}행은 주문번호·옵션ID·인식일 중 하나가 없어 적재하지 않았습니다 — 응답 형식 확인 필요`);
  }
  if (noItems > 0) notes.push(`매출 ${noItems}건은 품목(items)이 비어 적재할 행이 없었습니다`);
  if (collided > 0) {
    notes.push(`매출 ${collided}행이 같은 키(주문·옵션·유형·인식일)로 겹쳐 마지막 값만 남았습니다`);
  }
  return { written, notes };
}

function inTransaction(db: DatabaseSync, work: () => WriteOutcome): WriteOutcome {
  db.exec("BEGIN");
  try {
    const out = work();
    db.exec("COMMIT");
    return out;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** 조회 결과 — 다음 페이지를 끝까지 못 따라갔으면 truncated 에 사유가 온다(lib/coupangOps.ts followPages) */
type ListResult<T> = CoupangResult<{ data: T[]; truncated?: string }>;

export type OpsKind = "orders" | "returns" | "revenue";
const KIND_LABEL: Record<OpsKind, string> = { orders: "주문", returns: "반품·취소", revenue: "매출" };

/**
 * 조회 기간 규칙.
 * - 공식 명세상 발주서·반품·매출 모두 조회 기간은 최대 31일이다. 시작일과 끝일을 모두 세므로 30일로 둔다.
 * - "마지막으로 **빠짐없이** 받은 적재" 이후를 본다(하루 겹침). 그보다 짧게는 안 본다 — 최근 주문의 상태 변화와
 *   늦게 잡히는 반품을 다시 받기 위해 첫 판의 기간(주문·반품 7일, 매출 30일)을 하한으로 남긴다.
 * - 한 번도 성공한 적이 없으면 상한(30일)만큼 거슬러 받는다.
 * - 마지막 성공이 상한보다 오래됐으면 그 사이는 못 메운다 — gaps 에 구간을 남겨 화면이 말하게 한다.
 */
export const WINDOW_POLICY = {
  capDays: 30,
  minDays: { orders: 7, returns: 7, revenue: 30 } as Record<OpsKind, number>,
} as const;

function windowFor(db: DatabaseSync, kind: OpsKind, now: Date): { days: number; gap: string | null } {
  const last = db
    .prepare(`SELECT started_at FROM ops_snapshot_run WHERE ${kind}_ok = 1 ORDER BY run_id DESC LIMIT 1`)
    .get() as { started_at: string } | undefined;
  const cap = WINDOW_POLICY.capDays;
  if (!last) return { days: cap, gap: null };
  const since = Date.parse(last.started_at);
  const need = Math.ceil((now.getTime() - since) / DAY_MS) + 1;
  if (need <= cap) return { days: Math.max(need, WINDOW_POLICY.minDays[kind]), gap: null };
  return {
    days: cap,
    gap: `${KIND_LABEL[kind]} ${ymd(since)} ~ ${ymd(now.getTime() - cap * DAY_MS)} — 마지막 성공 적재가 조회 상한(${cap}일)보다 오래돼 못 메웠습니다`,
  };
}

export interface OpsSnapshotDeps {
  db: DatabaseSync;
  fetchOrders: (status: string, days: number) => Promise<ListResult<OrderSheet>>;
  /** cancelType 생략 = 반품(명세 기본값). 취소는 CANCEL 로 따로 부른다 */
  fetchReturns: (days: number, cancelType?: "RETURN" | "CANCEL") => Promise<ListResult<ReturnRequest>>;
  fetchRevenue: (days: number) => Promise<ListResult<RevenueItem>>;
  /** 조회할 발주서 상태 코드 — 실배선은 ORDER_STATUS 전부 */
  orderStatuses: readonly string[];
  /** 연속 호출 사이 대기 — 같은 엔드포인트 연타는 429(app/orders/page.tsx:31). 테스트는 즉시 */
  pause: () => Promise<void>;
  now: () => Date;
}

export interface OpsSnapshotOptions {
  /** 누가 돌렸나 — manual(화면 버튼) · collection(키워드 수집이 끝난 뒤) 등. 화면은 이 값을 그대로 보인다 */
  trigger?: string;
}

export interface OpsSnapshotResult {
  runId: number;
  ordersUpserted: number;
  returnsUpserted: number;
  revenueUpserted: number;
  /** 조회 실패·잘림·적재 제외 사유. 비어 있어야 전량 성공이다 */
  failures: string[];
  /** 종류별로 이번에 조회한 기간(일) */
  windows: Record<OpsKind, number>;
  /** 조회 상한 때문에 못 메운 구간 */
  gaps: string[];
  startedAt: string;
  finishedAt: string;
}

/**
 * 원장을 적재한다 — 종류별로 "마지막 성공 이후"(WINDOW_POLICY)를 조회한다.
 *
 * 🔴 조회 하나가 실패해도 나머지는 적재한다. 실패·잘림은 삼키지 않고 failures 에 사유로 남긴다 —
 *    "반품 조회가 429 로 실패"와 "반품 0건"은 다른 사실이다. 잘렸거나 실패한 종류는 성공(ok)으로 적지 않아
 *    다음 적재가 그 기간을 다시 본다.
 * 🔴 기본키로 upsert 한다. 같은 기간을 다시 적재해도 행이 늘지 않고 상태·금액만 최신으로 바뀐다.
 */
export async function runOpsSnapshot(deps: OpsSnapshotDeps, options: OpsSnapshotOptions = {}): Promise<OpsSnapshotResult> {
  const { db } = deps;
  ensureOpsLedger(db);
  const startedAt = deps.now().toISOString();
  const windowPlan = {
    orders: windowFor(db, "orders", deps.now()),
    returns: windowFor(db, "returns", deps.now()),
    revenue: windowFor(db, "revenue", deps.now()),
  };
  const windows = { orders: windowPlan.orders.days, returns: windowPlan.returns.days, revenue: windowPlan.revenue.days };
  const gaps = [windowPlan.orders.gap, windowPlan.returns.gap, windowPlan.revenue.gap].filter((g): g is string => Boolean(g));
  const runId = Number(
    db
      .prepare("INSERT INTO ops_snapshot_run(started_at, trigger, windows_json, gaps_json) VALUES(?, ?, ?, ?)")
      .run(startedAt, options.trigger ?? "manual", JSON.stringify(windows), JSON.stringify(gaps)).lastInsertRowid,
  );
  const failures: string[] = [];
  const counts = { orders: 0, returns: 0, revenue: 0 };
  const ok = { orders: false, returns: false, revenue: false };

  let calls = 0;
  /** rows=null 이면 못 받음. complete=false 면 일부만 받음(잘림) */
  const call = async <T>(label: string, fetch: () => Promise<ListResult<T>>): Promise<{ rows: T[] | null; complete: boolean }> => {
    if (calls > 0) await deps.pause();
    calls += 1;
    let result: ListResult<T>;
    try {
      result = await fetch();
    } catch (error) {
      failures.push(`${label} 조회 실패 — ${message(error)}`);
      return { rows: null, complete: false };
    }
    if (!result.ok) {
      failures.push(`${label} 조회 실패 — ${result.status ?? "-"} ${result.reason}`);
      return { rows: null, complete: false };
    }
    const list = (result.data as { data?: unknown } | null)?.data;
    if (!Array.isArray(list)) {
      const keys = Object.keys((result.data as object | null) ?? {}).join(", ") || "없음";
      failures.push(`${label} 응답에 data 배열이 없습니다(최상위 키: ${keys})`);
      return { rows: null, complete: false };
    }
    const truncated = result.data.truncated;
    if (truncated) failures.push(`${label} 잘림 — ${truncated}`);
    return { rows: list as T[], complete: !truncated };
  };
  const write = (label: string, work: () => WriteOutcome): number | null => {
    try {
      const out = inTransaction(db, work);
      failures.push(...out.notes);
      return out.written;
    } catch (error) {
      failures.push(`${label} 적재 실패 — ${message(error)}`);
      return null;
    }
  };
  const at = () => deps.now().toISOString();

  let finishedAt = startedAt;
  try {
    const sheets: OrderSheet[] = [];
    let fetchedAny = false;
    let fetchedAll = true;
    for (const status of deps.orderStatuses) {
      const got = await call(`발주서(${status})`, () => deps.fetchOrders(status, windows.orders));
      if (got.rows) {
        fetchedAny = true;
        sheets.push(...got.rows);
      }
      if (!got.rows || !got.complete) fetchedAll = false;
    }
    if (fetchedAny) {
      const written = write("발주서", () => writeOrders(db, sheets, at()));
      counts.orders = written ?? 0;
      ok.orders = fetchedAll && written != null;
    }

    // 🔴 반품과 취소는 **따로 불러야** 둘 다 나온다(명세 기본값 cancelType=RETURN). 취소 응답에 접수 유형이
    //    비어 있으면 반품으로 세어지므로, 취소 조회분은 유형을 CANCEL 로 못 박는다.
    const returns = await call("반품", () => deps.fetchReturns(windows.returns, "RETURN"));
    const cancels = await call("취소", () => deps.fetchReturns(windows.returns, "CANCEL"));
    if (returns.rows || cancels.rows) {
      const rows = [
        ...(returns.rows ?? []),
        ...(cancels.rows ?? []).map((row) => ({ ...row, receiptType: row.receiptType || "CANCEL" })),
      ];
      const written = write("반품·취소", () => writeReturns(db, rows, at()));
      counts.returns = written ?? 0;
      ok.returns = Boolean(returns.rows && cancels.rows && returns.complete && cancels.complete) && written != null;
    }

    const revenue = await call("매출 인식", () => deps.fetchRevenue(windows.revenue));
    if (revenue.rows) {
      const rows = revenue.rows;
      const written = write("매출 인식", () => writeRevenue(db, rows, at()));
      counts.revenue = written ?? 0;
      ok.revenue = revenue.complete && written != null;
    }
  } finally {
    // 중간에 예상 못 한 예외가 나도 실행 기록은 닫는다 — "끝나지 않은 적재"가 영원히 남지 않게.
    finishedAt = deps.now().toISOString();
    db.prepare(
      `UPDATE ops_snapshot_run SET finished_at=?, orders_upserted=?, returns_upserted=?, revenue_upserted=?, failures_json=?,
         orders_ok=?, returns_ok=?, revenue_ok=?
       WHERE run_id=?`,
    ).run(
      finishedAt,
      counts.orders,
      counts.returns,
      counts.revenue,
      JSON.stringify(failures),
      ok.orders ? 1 : 0,
      ok.returns ? 1 : 0,
      ok.revenue ? 1 : 0,
      runId,
    );
  }
  return {
    runId,
    ordersUpserted: counts.orders,
    returnsUpserted: counts.returns,
    revenueUpserted: counts.revenue,
    failures,
    windows,
    gaps,
    startedAt,
    finishedAt,
  };
}

// --- 실배선 ---------------------------------------------------------------

const CALL_GAP_MS = 250;

/** 실쿠팡 조회 + 실저장소. 테스트는 snapshotOpsLedger 의 두 번째 인자로 가짜를 준다. */
function realOpsDeps(): OpsSnapshotDeps {
  const file = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=5000");
  return {
    db,
    fetchOrders,
    fetchReturns,
    fetchRevenue,
    orderStatuses: ORDER_STATUS.map((s) => s.code),
    pause: () => new Promise<void>((resolve) => setTimeout(resolve, CALL_GAP_MS)),
    now: () => new Date(),
  };
}

/**
 * 🔴 진행 중인 적재는 프로세스에 하나만 — 화면 버튼과 수집 사슬이 겹치면 쿠팡을 두 배로 때려 429 가 난다.
 *    Next 는 페이지·라우트 번들을 따로 만들므로 모듈 변수가 아니라 globalThis 에 매단다(lib/coupangCache.ts 와 같은 이유).
 */
const FLIGHT_KEY = Symbol.for("coupangwings.opsSnapshot");
interface Flight {
  promise: Promise<OpsSnapshotResult> | null;
}
const flightBag = globalThis as unknown as Record<symbol, Flight | undefined>;
const flight: Flight = (flightBag[FLIGHT_KEY] ??= { promise: null });

/** 지금 이 프로세스에서 적재가 도는 중인가 — 상태 띠(GET /api/v2/status)가 읽는다. 읽기만 한다. */
export function opsSnapshotInFlight(): boolean {
  return flight.promise !== null;
}

/** 원장을 적재한다. 이미 도는 중이면 새로 부르지 않고 그 결과를 함께 받는다(joined). */
export async function snapshotOpsLedger(
  trigger: string,
  makeDeps: () => OpsSnapshotDeps = realOpsDeps,
): Promise<OpsSnapshotResult & { joined: boolean }> {
  if (flight.promise) return { ...(await flight.promise), joined: true };
  const run = (async () => {
    const deps = makeDeps();
    try {
      return await runOpsSnapshot(deps, { trigger });
    } finally {
      deps.db.close();
    }
  })();
  flight.promise = run;
  try {
    return { ...(await run), joined: false };
  } finally {
    flight.promise = null;
  }
}

// --- 원장 읽기 --------------------------------------------------------------

export interface OrderLineRow {
  order_id: string;
  shipment_box_id: string;
  line_key: string;
  order_date: string | null;
  vendor_item_id: string | null;
  seller_product_name: string | null;
  vendor_item_name: string | null;
  quantity: number | null;
  sales_price: number | null;
  status: string | null;
}

export interface ReturnLineRow {
  receipt_id: string;
  line_key: string;
  order_id: string | null;
  receipt_date: string | null;
  receipt_type: string | null;
  receipt_status: string | null;
  reason_code: string | null;
  reason_category: string | null;
  vendor_item_name: string | null;
  /** purchaseCount(주문 수량) */
  quantity: number | null;
  vendor_item_id: string | null;
  /** cancelCount(접수 수량) */
  cancel_count: number | null;
}

export interface RevenueLineRow {
  order_id: string;
  vendor_item_id: string;
  sale_type: string;
  recognition_date: string;
  product_name: string | null;
  quantity: number | null;
  sale_price: number | null;
  sale_amount: number | null;
  service_fee: number | null;
  service_fee_vat: number | null;
  settlement_amount: number | null;
}

export interface OpsLedger {
  orders: OrderLineRow[];
  returns: ReturnLineRow[];
  revenue: RevenueLineRow[];
}

/** 읽기 전용으로 연 옛 원장(열 추가 전)도 읽히게 — 없는 열은 NULL 로 읽는다. */
function col(have: Set<string>, name: string): string {
  return have.has(name) ? name : `NULL AS ${name}`;
}

export function readLedger(db: DatabaseSync): OpsLedger {
  const ret = columnsOf(db, "ops_return_line");
  return {
    orders: db
      .prepare(
        `SELECT order_id, shipment_box_id, line_key, order_date, vendor_item_id, seller_product_name, vendor_item_name,
                quantity, sales_price, status FROM ops_order_line`,
      )
      .all() as unknown as OrderLineRow[],
    returns: db
      .prepare(
        `SELECT receipt_id, line_key, order_id, receipt_date, receipt_type, receipt_status, reason_code, reason_category,
                vendor_item_name, quantity, ${col(ret, "vendor_item_id")}, ${col(ret, "cancel_count")} FROM ops_return_line`,
      )
      .all() as unknown as ReturnLineRow[],
    revenue: db
      .prepare(
        `SELECT order_id, vendor_item_id, sale_type, recognition_date, product_name, quantity, sale_price, sale_amount,
                service_fee, service_fee_vat, settlement_amount FROM ops_revenue_line`,
      )
      .all() as unknown as RevenueLineRow[],
  };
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
  /** 마지막으로 **끝난** 적재(성공·실패 무관). 한 번도 안 끝났으면 null */
  lastFinished: SnapshotRunRow | null;
  /** 가장 최근 적재가 끝나지 않았으면 그 행(진행 중이거나 앱 종료로 중단) */
  unfinished: SnapshotRunRow | null;
  /** 종류별로 기간 전체를 빠짐없이 받은 마지막 적재의 시작 시각. 없으면 null */
  lastOk: Record<OpsKind, string | null>;
  /** 지금까지 기록된 못 메운 구간(중복 제거, 오래된 것부터) */
  gaps: string[];
}

interface RunRowRaw {
  run_id: number;
  started_at: string;
  finished_at: string | null;
  trigger: string;
  orders_upserted: number;
  returns_upserted: number;
  revenue_upserted: number;
  failures_json: string;
}

const toRun = (r: RunRowRaw): SnapshotRunRow => ({
  runId: r.run_id,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  trigger: r.trigger,
  ordersUpserted: r.orders_upserted,
  returnsUpserted: r.returns_upserted,
  revenueUpserted: r.revenue_upserted,
  failures: JSON.parse(r.failures_json) as string[],
});

/**
 * 실행 기록 요약. 🔴 "마지막 끝난 적재"는 최근 몇 건에서 고르지 않고 따로 조회한다 —
 *    최근 실행이 모두 미종료여도 예전 성공 기록이 사라지지 않게.
 */
export function readRunState(db: DatabaseSync): RunState {
  const have = columnsOf(db, "ops_snapshot_run");
  const base = "SELECT run_id, started_at, finished_at, trigger, orders_upserted, returns_upserted, revenue_upserted, failures_json FROM ops_snapshot_run";
  const finished = db.prepare(`${base} WHERE finished_at IS NOT NULL ORDER BY run_id DESC LIMIT 1`).get() as RunRowRaw | undefined;
  const latest = db.prepare(`${base} ORDER BY run_id DESC LIMIT 1`).get() as RunRowRaw | undefined;
  const lastOk = { orders: null, returns: null, revenue: null } as Record<OpsKind, string | null>;
  for (const kind of ["orders", "returns", "revenue"] as const) {
    if (!have.has(`${kind}_ok`)) continue;
    const row = db
      .prepare(`SELECT started_at FROM ops_snapshot_run WHERE ${kind}_ok = 1 ORDER BY run_id DESC LIMIT 1`)
      .get() as { started_at: string } | undefined;
    lastOk[kind] = row?.started_at ?? null;
  }
  const gaps: string[] = [];
  if (have.has("gaps_json")) {
    for (const row of db.prepare("SELECT gaps_json FROM ops_snapshot_run ORDER BY run_id").all() as { gaps_json: string }[]) {
      for (const gap of JSON.parse(row.gaps_json) as string[]) if (!gaps.includes(gap)) gaps.push(gap);
    }
  }
  return {
    lastFinished: finished ? toRun(finished) : null,
    unfinished: latest && !latest.finished_at ? toRun(latest) : null,
    lastOk,
    gaps,
  };
}

// --- 상품 ↔ 카테고리·판매 방식·원가 연결 ---------------------------------------

export type SalesMode = "위탁" | "사입";

export interface Registration {
  /** 검수를 거친 초안 id. 초안 없이 등록했으면 null */
  draftId: string | null;
  /** 등록에 쓴 쿠팡 전시카테고리 코드. 이 필드를 남기기 전 등록분이면 null */
  categoryCode: string | null;
}

/**
 * 등록 성공 기록(approvals.log · action product-create · result ok)에서 상품ID → 초안 id·카테고리 코드.
 * create 라우트(app/api/products/create/route.ts)가 before.draftId·before.categoryCode 와 extra.sellerProductId 를
 * 한 줄에 남긴다. 같은 상품ID 가 여러 번이면 뒤의 기록(재등록)이 이긴다.
 */
export function registrationsFromLog(records: ApprovalRecord[]): Map<string, Registration> {
  const out = new Map<string, Registration>();
  for (const record of records) {
    if (record.action !== "product-create" || record.result !== "ok") continue;
    const id = record.extra?.sellerProductId;
    if (typeof id !== "string" && typeof id !== "number") continue;
    const before = record.before as { draftId?: unknown; categoryCode?: unknown } | null | undefined;
    out.set(String(id), {
      draftId: typeof before?.draftId === "string" && before.draftId ? before.draftId : null,
      categoryCode: typeof before?.categoryCode === "number" || typeof before?.categoryCode === "string" ? text(before.categoryCode) : null,
    });
  }
  return out;
}

export interface DraftLineage {
  keyword: string;
  top: string | null;
  mid: string | null;
  /** predict = 쿠팡 카테고리 추천(keyword_category_predict) · seed = 발굴 시드 계보 · null = 둘 다 없음 */
  source: "predict" | "seed" | null;
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/**
 * 초안 키워드 → 카테고리(상위·중위). 추천 화면과 **같은 기준**을 쓴다(2026-09-23):
 *   ① 쿠팡 카테고리 추천으로 판정한 실제 카테고리(keyword_category_predict, status='ok') — 추천 표의 상위›중위와 같다
 *   ② 그게 없으면 발굴 시드의 큐레이션 계보(keyword_daily.seed → seed_universe)
 * 🔴 키워드 분류(keyword_category.cat_path)는 쓰지 않는다 — 오분류 실측이 있다(lib/sourcingRun.ts:452).
 * ⚠️ ② 의 keyword_daily 조회는 keyword 인덱스가 없어 표 전체를 훑는다(EXPLAIN QUERY PLAN 실측, 2026-09-23) —
 *    인덱스는 표 소유자(lib/sourcingCollector.ts)에 제안만 했다. 초안 수만큼만 돈다.
 */
export function draftLineage(db: DatabaseSync, draftIds: string[]): { byDraft: Map<string, DraftLineage>; issues: string[] } {
  const byDraft = new Map<string, DraftLineage>();
  const issues: string[] = [];
  const ids = [...new Set(draftIds)];
  if (ids.length === 0) return { byDraft, issues };
  if (!hasTable(db, "product_draft")) {
    issues.push("초안 표(product_draft)가 없어 등록 상품의 키워드 계보를 잇지 못했습니다");
    return { byDraft, issues };
  }
  const canTrace = hasTable(db, "keyword_daily") && hasTable(db, "seed_universe");
  if (!canTrace) issues.push("수집 표(keyword_daily·seed_universe)가 없어 초안 키워드의 카테고리 계보를 잇지 못했습니다");
  const draftStmt = db.prepare("SELECT keyword FROM product_draft WHERE id=?");
  const traceStmt = canTrace
    ? db.prepare(
        `SELECT su.cat1 AS top, su.cat2 AS mid
           FROM keyword_daily d JOIN seed_universe su ON su.seed = d.seed
          WHERE d.keyword = ? AND d.seed <> ''
          ORDER BY d.snapshot_date DESC LIMIT 1`,
      )
    : null;
  const predictStmt = hasTable(db, "keyword_category_predict")
    ? db.prepare("SELECT category_path FROM keyword_category_predict WHERE keyword = ? AND status = 'ok'")
    : null;
  for (const id of ids) {
    const draft = draftStmt.get(id) as { keyword: string } | undefined;
    if (!draft) continue;
    const predicted = (predictStmt?.get(draft.keyword) as { category_path: string | null } | undefined)?.category_path;
    const parts = predicted ? predicted.split(" > ").map((part) => part.trim()).filter(Boolean) : [];
    if (parts.length >= 2) {
      byDraft.set(id, { keyword: draft.keyword, top: parts[0], mid: parts[1], source: "predict" });
      continue;
    }
    const trace = traceStmt?.get(draft.keyword) as { top: string | null; mid: string | null } | undefined;
    const top = text(trace?.top);
    byDraft.set(id, { keyword: draft.keyword, top, mid: text(trace?.mid), source: top ? "seed" : null });
  }
  return { byDraft, issues };
}

export interface LinkSources {
  listings: Listing[];
  costs: CostBook;
  /** registrationsFromLog 결과 */
  registrations: Map<string, Registration>;
  /** draftLineage(...).byDraft */
  lineage: Map<string, DraftLineage>;
  /** 쿠팡 전시카테고리 코드 → 경로(indexCategoryPaths). 캐시가 없으면 빈 Map */
  categoryPaths: Map<string, string[]>;
}

export type CategorySource = "coupang" | "predict" | "seed";

export interface ProductLink {
  /** 집계 키 — 옵션ID(vendorItemId). 발주서에 옵션ID 가 없으면 `name:상품명` */
  key: string;
  vendorItemId: string | null;
  name: string;
  sellerProductId: string | null;
  mode: SalesMode | null;
  keyword: string | null;
  top: string | null;
  mid: string | null;
  /** 카테고리를 어디서 읽었나 — coupang(등록 카테고리 코드) > predict(키워드 추천) > seed(시드 계보) */
  categorySource: CategorySource | null;
  /** 1개당 원가 = 매입가 + 셀러부담 배송비(costs.json). 장부에 없으면 null — 추정하지 않는다 */
  unitCost: number | null;
  /** 원가를 못 찾은 이유. null = 찾음 */
  costIssue: string | null;
  /** 카테고리(상위)까지 못 이은 이유. null = 이어짐 */
  linkIssue: string | null;
}

export function orderProductKey(row: OrderLineRow): string {
  return row.vendor_item_id ?? `name:${row.seller_product_name ?? row.vendor_item_name ?? "?"}`;
}

const MODE: Record<string, SalesMode> = { supply: "위탁", dome: "사입" };

function unitCostOf(entry: CostEntry): number | null {
  const cost = num(entry.cost);
  return cost == null ? null : cost + (num(entry.shipping) ?? 0);
}

/**
 * 원가 장부의 키는 쓰는 곳마다 다르다 — 그 규약을 그대로 따라 찾는다(새 규약을 만들지 않는다).
 *   ① vendorItemId(lib/costs.ts 주석) ② sellerProductId(등록 라우트 create/route.ts:586)
 *   ③ 상품명 — 키가 상품명이거나(app/orders/page.tsx:75) 메모 name 이 상품명(app/profit/page.tsx:56). 딱 한 건일 때만.
 */
function costFor(
  costs: CostBook,
  vendorItemId: string | null,
  sellerProductId: string | null,
  names: string[],
): { unitCost: number | null; costIssue: string | null } {
  for (const key of [vendorItemId, sellerProductId]) {
    if (key && costs[key]) {
      const unitCost = unitCostOf(costs[key]);
      return unitCost == null
        ? { unitCost: null, costIssue: "원가 장부 항목에 매입가 숫자가 없습니다" }
        : { unitCost, costIssue: null };
    }
  }
  const byName = Object.entries(costs).filter(
    ([key, entry]) => names.includes(key.trim()) || names.includes((entry.name ?? "").trim()),
  );
  if (byName.length === 1) {
    const unitCost = unitCostOf(byName[0][1]);
    return unitCost == null
      ? { unitCost: null, costIssue: "원가 장부 항목에 매입가 숫자가 없습니다" }
      : { unitCost, costIssue: null };
  }
  return {
    unitCost: null,
    costIssue: byName.length > 1 ? "원가 장부에 같은 이름이 여러 건이라 고르지 않았습니다" : "원가 미등록",
  };
}

/**
 * 원장에 나온 상품마다 등록 장부·등록 기록·카테고리·원가 장부를 잇는다.
 *
 * 발주서·매출 행에는 상품ID(sellerProductId)가 타입에 없다. 그래서 **상품명**으로 등록 장부(listings.json)를 찾는다 —
 * 등록 라우트가 sellerProductName 으로 title.slice(0,100) 을 보낸다(create/route.ts:472). 같은 이름이 여럿이면 고르지 않는다.
 * 카테고리는 ① 등록에 쓴 쿠팡 카테고리 코드 → 경로 ② 초안 키워드의 쿠팡 추천 ③ 초안 키워드의 시드 계보 순으로 읽는다.
 * 🔴 못 이은 상품은 linkIssue 에 사유를 담아 "연결 안 됨"으로 따로 센다. 카테고리를 추정해 채우지 않는다.
 */
export function buildProductLinks(ledger: OpsLedger, sources: LinkSources): Map<string, ProductLink> {
  const found = new Map<string, { vendorItemId: string | null; names: string[] }>();
  const note = (key: string, vendorItemId: string | null, names: (string | null)[]) => {
    const cur = found.get(key) ?? { vendorItemId, names: [] };
    for (const name of names) {
      const trimmed = name?.trim();
      if (trimmed && !cur.names.includes(trimmed)) cur.names.push(trimmed);
    }
    found.set(key, cur);
  };
  for (const row of ledger.orders) note(orderProductKey(row), row.vendor_item_id, [row.seller_product_name, row.vendor_item_name]);
  for (const row of ledger.revenue) note(row.vendor_item_id, row.vendor_item_id, [row.product_name]);

  const links = new Map<string, ProductLink>();
  for (const [key, { vendorItemId, names }] of found) {
    const matches = sources.listings.filter((listing) => {
      const full = listing.name.trim();
      return names.includes(full) || names.includes(full.slice(0, 100).trim());
    });
    const listing = matches.length === 1 ? matches[0] : null;
    const sellerProductId = listing?.coupang_product_id ?? null;
    let keyword: string | null = null;
    let top: string | null = null;
    let mid: string | null = null;
    let categorySource: CategorySource | null = null;
    let linkIssue: string | null = null;
    if (matches.length === 0) {
      linkIssue = "등록 장부(listings.json)에 같은 이름의 상품이 없습니다";
    } else if (!listing) {
      linkIssue = `등록 장부에 같은 이름이 ${matches.length}건이라 하나로 정하지 못했습니다`;
    } else if (!sources.registrations.has(listing.coupang_product_id)) {
      linkIssue = "등록 기록(approvals.log)에 이 상품ID 의 등록 성공 줄이 없습니다";
    } else {
      const reg = sources.registrations.get(listing.coupang_product_id)!;
      const lineage = reg.draftId ? sources.lineage.get(reg.draftId) : undefined;
      keyword = lineage?.keyword ?? null;
      const coupangPath = reg.categoryCode ? sources.categoryPaths.get(reg.categoryCode) : undefined;
      if (coupangPath && coupangPath.length > 0) {
        top = coupangPath[0];
        mid = coupangPath[1] ?? null;
        categorySource = "coupang";
      } else {
        const codeNote = reg.categoryCode ? `등록 카테고리 코드 ${reg.categoryCode}를 카테고리 캐시에서 찾지 못했고, ` : "";
        if (!reg.draftId) linkIssue = `${codeNote}초안 없이 등록된 상품이라 키워드 계보가 없습니다`;
        else if (!lineage) linkIssue = `${codeNote}초안(${reg.draftId})을 DB 에서 찾지 못했습니다`;
        else if (!lineage.top) linkIssue = `${codeNote}초안 키워드 "${lineage.keyword}"의 카테고리(추천·수집 계보)가 없습니다`;
        else {
          top = lineage.top;
          mid = lineage.mid;
          categorySource = lineage.source;
        }
      }
    }
    links.set(key, {
      key,
      vendorItemId,
      name: names[0] ?? key,
      sellerProductId,
      mode: listing ? (MODE[listing.market] ?? null) : null,
      keyword,
      top,
      mid,
      categorySource,
      ...costFor(sources.costs, vendorItemId, sellerProductId, names),
      linkIssue,
    });
  }
  return links;
}

/**
 * 반품·취소 줄 → 같은 주문의 주문 줄. 🔴 주문 줄이 원장에 없으면 null(주문 기록 없는 접수) —
 * 그 판매가 분모에 없으므로 반품률·취소율에 넣지 않고 따로 센다.
 *   ① 옵션ID(명세 필드)가 있으면 같은 옵션의 줄
 *   ② 없으면 품목명이 같은 줄
 *   ③ 그래도 없으면 그 주문의 상품이 **하나뿐일 때** 이름이 달라도 그 줄(옵션ID 가 다르다고 밝혀진 경우는 제외)
 */
function matchReceipts(ledger: OpsLedger): Map<ReturnLineRow, OrderLineRow | null> {
  const byOrder = new Map<string, OrderLineRow[]>();
  for (const row of ledger.orders) {
    const list = byOrder.get(row.order_id) ?? [];
    list.push(row);
    byOrder.set(row.order_id, list);
  }
  const out = new Map<ReturnLineRow, OrderLineRow | null>();
  for (const ret of ledger.returns) {
    const lines = ret.order_id ? (byOrder.get(ret.order_id) ?? []) : [];
    const name = ret.vendor_item_name?.trim();
    let candidates = ret.vendor_item_id
      ? lines.filter((l) => l.vendor_item_id === ret.vendor_item_id)
      : name
        ? lines.filter((l) => l.vendor_item_name?.trim() === name || l.seller_product_name?.trim() === name)
        : [];
    if (candidates.length === 0 && !ret.vendor_item_id && new Set(lines.map(orderProductKey)).size === 1) candidates = lines;
    const keys = new Set(candidates.map(orderProductKey));
    out.set(ret, keys.size === 1 ? candidates[0] : null);
  }
  return out;
}

// --- 집계 -----------------------------------------------------------------

export type OpsPeriod = "week" | "month";
export type OpsGroupBy = "top" | "mid" | "keyword" | "mode" | "product";
export type OpsSort = "sales" | "margin" | "returnRate";

/** 주 = 월요일 시작(그 월요일 날짜) · 월 = YYYY-MM. 날짜 형식이 아니면 null */
export function periodKey(date: string | null, period: OpsPeriod): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (period === "month") return date.slice(0, 7);
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** 매출 행이 판매인가 — 명세 값은 SALE·REFUND. 유형이 비어 있으면(평평한 타입 모양) 판매로 본다 */
const isSale = (saleType: string) => saleType === "" || saleType === "SALE";
/** 접수가 취소인가 — 명세 값은 RETURN·CANCEL. 취소 조회분은 적재 때 CANCEL 로 못 박는다(비어 있으면 반품) */
const isCancel = (receiptType: string | null) => receiptType === "CANCEL";

export interface OpsMetrics {
  /** 주문 수 — 주문번호 중복 제거 */
  orders: number;
  /** 주문 수량 — 발주서 shippingCount 합 */
  orderedQuantity: number;
  /** 취소 수량 — 취소 접수(CANCEL)를 그 주문의 주문일에 돌려 뺀다 */
  cancelQuantity: number;
  /** 순판매 수량 = 주문 수량 − 취소 수량 */
  quantity: number;
  /** 순매출 = 판매가 × 주문 수량 − 판매가 × 취소 수량(주문일 기준) */
  sales: number;
  /** 반품 수량(RETURN, 접수일 기준) */
  returnQuantity: number;
  /** 반품 수량 ÷ 순판매 수량. 순판매 0 이하면 null */
  returnRate: number | null;
  /** 취소 수량 ÷ 주문 수량. 주문 0 이면 null */
  cancelRate: number | null;
  /** 정산 예정액 합(환불은 음수로 맞춤) — 매출 인식일 기준 */
  settlement: number;
  /** 실마진 = 정산액 − 원가 × 수량(환불은 판매와 상계). 원가를 아는 매출 행만. 그런 행이 없으면 null */
  margin: number | null;
  /** 실마진을 낸 행의 매출(환불은 음수) — 마진율 분모 */
  marginSales: number;
  /** margin ÷ marginSales. 분모가 0 이하면 null */
  marginRate: number | null;
  /** 원가 미등록 매출 행 — 실마진에 섞지 않고 따로 센다(환불은 음수) */
  costMissing: { rows: number; quantity: number; settlement: number };
  /** 값(수량·판매가·정산액)이 비어 합계에서 뺀 행 수 — 종류별 */
  incomplete: { orders: number; receipts: number; revenue: number };
}

export interface OpsGroupRow extends OpsMetrics {
  key: string;
  label: string;
  /** "연결 안 됨" 묶음 — 카테고리가 아니다. 정렬과 상관없이 맨 뒤 */
  unlinked: boolean;
  products: number;
  /** 연결 안 된 이유별 상품 수(unlinked 일 때) */
  reasons: { reason: string; products: number }[];
}

export interface OpsSeriesPoint {
  period: string;
  orders: number;
  quantity: number;
  cancelQuantity: number;
  sales: number;
  returnQuantity: number;
  /** 원가를 아는 매출 행의 실마진. 그 기간에 그런 행이 없으면 null */
  margin: number | null;
}

type Count = { lines: number; quantity: number };

export interface OpsReport {
  period: OpsPeriod;
  groupBy: OpsGroupBy;
  /** 표를 한 기간으로 좁혔으면 그 기간 키 */
  at: string | null;
  totals: OpsMetrics;
  groups: OpsGroupRow[];
  /** 기간 오름차순(날짜 없는 행 제외) */
  series: OpsSeriesPoint[];
  products: { total: number; linked: number; unlinked: number; reasons: { reason: string; products: number }[] };
  /** 원가를 못 찾은 상품 — 사유별 상품 수 */
  costIssues: { reason: string; products: number }[];
  /** 카테고리를 읽은 근거별 상품 수 */
  categorySources: Record<CategorySource, number>;
  /** 주문 기록과 못 이은 반품·취소 — 판매 분모가 없어 묶음·합계 비율에 넣지 않는다 */
  orphanReceipts: { returns: Count; cancels: Count };
  /** 접수 수량(cancelCount)이 없어 주문 수량(purchaseCount)으로 센 반품·취소 줄 수 */
  receiptsCountedByPurchase: number;
}

interface Acc {
  orders: Set<string>;
  orderedQuantity: number;
  orderedSales: number;
  cancelQuantity: number;
  cancelSales: number;
  returnQuantity: number;
  settlement: number;
  margin: number;
  marginRows: number;
  marginSales: number;
  costMissing: { rows: number; quantity: number; settlement: number };
  incomplete: { orders: number; receipts: number; revenue: number };
  products: Set<string>;
}

const newAcc = (): Acc => ({
  orders: new Set(),
  orderedQuantity: 0,
  orderedSales: 0,
  cancelQuantity: 0,
  cancelSales: 0,
  returnQuantity: 0,
  settlement: 0,
  margin: 0,
  marginRows: 0,
  marginSales: 0,
  costMissing: { rows: 0, quantity: 0, settlement: 0 },
  incomplete: { orders: 0, receipts: 0, revenue: 0 },
  products: new Set(),
});

function finish(acc: Acc): OpsMetrics {
  const quantity = acc.orderedQuantity - acc.cancelQuantity;
  return {
    orders: acc.orders.size,
    orderedQuantity: acc.orderedQuantity,
    cancelQuantity: acc.cancelQuantity,
    quantity,
    sales: acc.orderedSales - acc.cancelSales,
    returnQuantity: acc.returnQuantity,
    returnRate: quantity > 0 ? acc.returnQuantity / quantity : null,
    cancelRate: acc.orderedQuantity > 0 ? acc.cancelQuantity / acc.orderedQuantity : null,
    settlement: acc.settlement,
    margin: acc.marginRows > 0 ? acc.margin : null,
    marginSales: acc.marginSales,
    marginRate: acc.marginRows > 0 && acc.marginSales > 0 ? acc.margin / acc.marginSales : null,
    costMissing: { ...acc.costMissing },
    incomplete: { ...acc.incomplete },
  };
}

function groupOf(link: ProductLink, groupBy: OpsGroupBy): { key: string; label: string } | null {
  switch (groupBy) {
    case "top":
      return link.top ? { key: link.top, label: link.top } : null;
    case "mid":
      return link.top && link.mid ? { key: `${link.top}\u0000${link.mid}`, label: `${link.top} › ${link.mid}` } : null;
    case "keyword":
      return link.keyword ? { key: link.keyword, label: link.keyword } : null;
    case "mode":
      return link.mode ? { key: link.mode, label: link.mode } : null;
    case "product":
      return { key: link.key, label: link.sellerProductId ? `${link.name} (${link.sellerProductId})` : link.name };
  }
}

const UNLINKED = "\u0000unlinked";

/** 이 묶음 기준으로 못 이은 이유 — 판매 방식·중위·상품군은 카테고리 연결과 막히는 자리가 다르다. */
function unlinkedReason(link: ProductLink | undefined, groupBy: OpsGroupBy): string {
  if (!link) return "원장에 없는 상품 키입니다";
  if (groupBy === "mode" && link.sellerProductId) return "등록 장부의 시장 구분(market)을 판매 방식으로 읽지 못했습니다";
  if (groupBy === "mid" && link.top && !link.mid) return "카테고리 경로에 중위가 없습니다";
  if (groupBy === "keyword" && !link.keyword && !link.linkIssue) return "초안 키워드가 없습니다(카테고리는 등록 코드로 읽음)";
  return link.linkIssue ?? "연결 사유 미상";
}

interface RevenueCalc {
  row: RevenueLineRow;
  /** 부호를 맞춘 수량·정산액·매출(환불은 음수) */
  quantity: number | null;
  settlement: number | null;
  saleAmount: number | null;
  unitCost: number | null;
  /** 이 행의 실마진 기여. 원가·정산액을 모르면 null */
  margin: number | null;
}

/**
 * 매출 행마다 부호를 맞추고 실마진 기여를 정한다.
 * 🔴 환불 부호는 응답에서 확인되지 않았다 → sale_type 으로 판단해 판매는 +|값|, 판매가 아닌 행은 −|값| 으로 맞춘다.
 * 🔴 환불에는 원가를 또 빼지 않는다. 같은 주문·옵션의 판매와 상계한다 — 판매 때 뺀 원가를 환불 수량만큼
 *    되돌린다(되돌릴 판매가 원장에 없으면 되돌리지 않는다). 그래서 전량 환불된 주문·옵션의 실마진 합은 0 이다.
 *    가정: 반품 상품의 원가는 회수된다. 회수 못 한 손실은 원장에 근거가 없어 반영하지 않는다.
 * 원가 단위 수량은 수익·정산 화면(app/profit/page.tsx:78)과 같은 규약 — 수량이 없거나 0이면 1개.
 */
function revenueCalcs(ledger: OpsLedger, links: Map<string, ProductLink>): RevenueCalc[] {
  const ordered = [...ledger.revenue].sort(
    (a, b) =>
      a.recognition_date.localeCompare(b.recognition_date) || Number(isSale(b.sale_type)) - Number(isSale(a.sale_type)),
  );
  const sold = new Map<string, number>();
  return ordered.map((row) => {
    const sign = isSale(row.sale_type) ? 1 : -1;
    const signed = (value: number | null) => (value == null ? null : sign * Math.abs(value));
    const settlement = signed(row.settlement_amount);
    const saleAmount = signed(
      row.sale_amount ?? (row.sale_price != null && row.quantity != null ? row.sale_price * row.quantity : null),
    );
    const unitCost = links.get(row.vendor_item_id)?.unitCost ?? null;
    let margin: number | null = null;
    if (settlement != null && unitCost != null) {
      const key = `${row.order_id}\u0000${row.vendor_item_id}`;
      const units = Math.max(Math.abs(row.quantity ?? 0), 1);
      if (sign > 0) {
        margin = settlement - unitCost * units;
        sold.set(key, (sold.get(key) ?? 0) + units);
      } else {
        const back = Math.min(units, sold.get(key) ?? 0);
        margin = settlement + unitCost * back;
        sold.set(key, (sold.get(key) ?? 0) - back);
      }
    }
    return { row, quantity: signed(row.quantity), settlement, saleAmount, unitCost, margin };
  });
}

/**
 * 기간 × 묶음 집계.
 *
 * 🔴 기준일이 지표마다 다르다 — 주문·순매출은 주문일(취소도 그 주문의 주문일로 돌려 뺀다), 반품은 접수일,
 *    정산·실마진은 매출 인식일. 쿠팡이 매출을 배송 뒤에 인식하므로 같은 주의 순매출과 실마진은 서로 다른 주문의 것일 수 있다.
 */
export function aggregateOps(
  ledger: OpsLedger,
  links: Map<string, ProductLink>,
  options: { period: OpsPeriod; groupBy: OpsGroupBy; at?: string | null },
): OpsReport {
  const { period, groupBy } = options;
  const at = options.at ?? null;
  const inWindow = (date: string | null) => at == null || periodKey(date, period) === at;

  const totals = newAcc();
  const groups = new Map<string, { label: string; acc: Acc; reasons: Map<string, Set<string>> }>();
  const series = new Map<string, Acc>();
  const orphanReceipts = { returns: { lines: 0, quantity: 0 }, cancels: { lines: 0, quantity: 0 } };
  let receiptsCountedByPurchase = 0;

  const bucket = (productKey: string) => {
    const link = links.get(productKey);
    const group = link ? groupOf(link, groupBy) : null;
    const key = group?.key ?? UNLINKED;
    const cur = groups.get(key) ?? { label: group?.label ?? "연결 안 됨", acc: newAcc(), reasons: new Map() };
    cur.acc.products.add(productKey);
    if (!group) {
      const reason = unlinkedReason(link, groupBy);
      const set = cur.reasons.get(reason) ?? new Set<string>();
      set.add(productKey);
      cur.reasons.set(reason, set);
    }
    groups.set(key, cur);
    return cur.acc;
  };
  const targetsFor = (date: string | null, productKey: string): Acc[] => {
    const targets: Acc[] = [];
    if (inWindow(date)) targets.push(totals, bucket(productKey));
    const key = periodKey(date, period);
    if (key) {
      const acc = series.get(key) ?? newAcc();
      series.set(key, acc);
      targets.push(acc);
    }
    return targets;
  };

  for (const row of ledger.orders) {
    const complete = row.quantity != null && row.sales_price != null;
    for (const acc of targetsFor(row.order_date, orderProductKey(row))) {
      acc.orders.add(row.order_id);
      if (row.quantity != null) acc.orderedQuantity += row.quantity;
      if (complete) acc.orderedSales += row.quantity! * row.sales_price!;
      else acc.incomplete.orders += 1;
    }
  }

  const matches = matchReceipts(ledger);
  for (const row of ledger.returns) {
    const cancel = isCancel(row.receipt_type);
    const quantity = row.cancel_count ?? row.quantity;
    if (row.cancel_count == null && row.quantity != null) receiptsCountedByPurchase += 1;
    const line = matches.get(row) ?? null;
    if (!line) {
      if (inWindow(row.receipt_date)) {
        const bin = cancel ? orphanReceipts.cancels : orphanReceipts.returns;
        bin.lines += 1;
        bin.quantity += quantity ?? 0;
      }
      continue;
    }
    // 취소는 그 주문의 주문일로 돌려 순매출에서 뺀다 — 반품은 접수일에 센다.
    for (const acc of targetsFor(cancel ? line.order_date : row.receipt_date, orderProductKey(line))) {
      if (quantity == null) {
        acc.incomplete.receipts += 1;
        continue;
      }
      if (!cancel) {
        acc.returnQuantity += quantity;
        continue;
      }
      acc.cancelQuantity += quantity;
      if (line.sales_price != null) acc.cancelSales += quantity * line.sales_price;
      else acc.incomplete.receipts += 1;
    }
  }

  for (const calc of revenueCalcs(ledger, links)) {
    for (const acc of targetsFor(calc.row.recognition_date, calc.row.vendor_item_id)) {
      if (calc.settlement == null) {
        acc.incomplete.revenue += 1;
        continue;
      }
      acc.settlement += calc.settlement;
      if (calc.margin != null) {
        acc.margin += calc.margin;
        acc.marginRows += 1;
        if (calc.saleAmount != null) acc.marginSales += calc.saleAmount;
      } else {
        acc.costMissing.rows += 1;
        acc.costMissing.quantity += calc.quantity ?? 0;
        acc.costMissing.settlement += calc.settlement;
      }
    }
  }

  const productLinks = [...links.values()];
  const tally = (values: (string | null)[]) => {
    const counts = new Map<string, number>();
    for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts.entries()].map(([reason, products]) => ({ reason, products })).sort((a, b) => b.products - a.products);
  };
  const categorySources: Record<CategorySource, number> = { coupang: 0, predict: 0, seed: 0 };
  for (const link of productLinks) if (link.categorySource) categorySources[link.categorySource] += 1;

  return {
    period,
    groupBy,
    at,
    totals: finish(totals),
    groups: [...groups.entries()].map(([key, g]) => ({
      ...finish(g.acc),
      key,
      label: g.label,
      unlinked: key === UNLINKED,
      products: g.acc.products.size,
      reasons: [...g.reasons.entries()]
        .map(([reason, set]) => ({ reason, products: set.size }))
        .sort((a, b) => b.products - a.products),
    })),
    series: [...series.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, acc]) => {
        const m = finish(acc);
        return {
          period: key,
          orders: m.orders,
          quantity: m.quantity,
          cancelQuantity: m.cancelQuantity,
          sales: m.sales,
          returnQuantity: m.returnQuantity,
          margin: m.margin,
        };
      }),
    products: {
      total: productLinks.length,
      linked: productLinks.filter((l) => !l.linkIssue).length,
      unlinked: productLinks.filter((l) => l.linkIssue).length,
      reasons: tally(productLinks.map((l) => l.linkIssue)),
    },
    costIssues: tally(productLinks.map((l) => l.costIssue)),
    categorySources,
    orphanReceipts,
    receiptsCountedByPurchase,
  };
}

/**
 * 정렬 — 매출 큰 순 · 마진율 높은 순 · 반품률 낮은 순. 값이 없는(null) 묶음은 뒤로.
 * "연결 안 됨"은 카테고리가 아니므로 어느 정렬에서도 맨 뒤다.
 */
export function sortGroups(rows: OpsGroupRow[], sort: OpsSort): OpsGroupRow[] {
  const nullsLast = (a: number | null, b: number | null, direction: 1 | -1) => {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return (a - b) * direction;
  };
  const compare = (a: OpsGroupRow, b: OpsGroupRow) => {
    if (sort === "margin") return nullsLast(a.marginRate, b.marginRate, -1) || nullsLast(a.margin, b.margin, -1);
    if (sort === "returnRate") return nullsLast(a.returnRate, b.returnRate, 1) || b.quantity - a.quantity;
    return b.sales - a.sales || b.settlement - a.settlement;
  };
  return [...rows.filter((r) => !r.unlinked).sort(compare), ...rows.filter((r) => r.unlinked)];
}

// --- 화면 적재 -------------------------------------------------------------

export interface OpsScreen {
  /** 실행 기록 요약. 원장 표가 아직 없으면 null(한 번도 적재하지 않음) */
  runs: RunState | null;
  /** 원장에 쌓인 행 수 */
  ledgerRows: { orders: number; returns: number; revenue: number };
  report: OpsReport;
  /** 연결 재료(등록 장부·원가 장부·등록 기록·카테고리 캐시·초안 계보)를 읽다가 생긴 문제 — 화면에 그대로 띄운다 */
  issues: string[];
}

/**
 * 쿠팡 카테고리 캐시(coupang_categories.json) → 코드별 경로.
 * 캐시 읽기는 lib/sourcingCategoryTree.ts readCache 와 같은 방식이다(그 함수는 비공개라 같은 두 줄을 쓴다).
 * 캐시가 없거나 깨지면 빈 색인 + 사유 — 화면을 죽이지 않고 "연결 안 됨" 사유로 남긴다.
 */
function readCategoryPaths(): { paths: Map<string, string[]>; issue: string | null } {
  const file = dataPath("coupang_categories.json");
  if (!fs.existsSync(file)) {
    return { paths: new Map(), issue: "쿠팡 카테고리 캐시(coupang_categories.json)가 없어 등록 카테고리 코드를 경로로 바꾸지 못했습니다" };
  }
  try {
    return { paths: indexCategoryPaths(parseCategoryTree(JSON.parse(fs.readFileSync(file, "utf-8")) as unknown)), issue: null };
  } catch (error) {
    return { paths: new Map(), issue: `쿠팡 카테고리 캐시를 읽지 못했습니다 — ${message(error)}` };
  }
}

/**
 * 운영 화면 한 장에 필요한 것을 읽는다 — 원장은 읽기 전용으로 연다.
 * 저장소 파일이나 원장 표가 아직 없으면 "한 번도 적재하지 않은 상태"로 돌려준다(그게 실제 상태다).
 * DB 를 열거나 읽다 실패하면 예외를 그대로 올린다 — 화면이 조회 실패로 보여 준다.
 */
export function loadOpsScreen(options: { period: OpsPeriod; groupBy: OpsGroupBy; at?: string | null }): OpsScreen {
  const file = dataPath("sourcing.db");
  let ledger: OpsLedger = { orders: [], returns: [], revenue: [] };
  let runs: RunState | null = null;
  let lineage = new Map<string, DraftLineage>();
  const issues: string[] = [];

  for (const issue of [listingsFileIssue(), costsFileIssue()]) if (issue) issues.push(issue);
  const log = readApprovalLog();
  issues.push(...log.issues);
  const registrations = registrationsFromLog(log.records);
  const needsPaths = [...registrations.values()].some((r) => r.categoryCode);
  const category = needsPaths ? readCategoryPaths() : { paths: new Map<string, string[]>(), issue: null };
  if (category.issue) issues.push(category.issue);

  if (fs.existsSync(file)) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (hasTable(db, "ops_snapshot_run")) {
        ledger = readLedger(db);
        runs = readRunState(db);
      }
      const traced = draftLineage(
        db,
        [...registrations.values()].map((r) => r.draftId).filter((id): id is string => Boolean(id)),
      );
      lineage = traced.byDraft;
      issues.push(...traced.issues);
    } finally {
      db.close();
    }
  }

  const links = buildProductLinks(ledger, {
    listings: readListings(),
    costs: readCosts(),
    registrations,
    lineage,
    categoryPaths: category.paths,
  });
  return {
    runs,
    ledgerRows: { orders: ledger.orders.length, returns: ledger.returns.length, revenue: ledger.revenue.length },
    report: aggregateOps(ledger, links, options),
    issues,
  };
}
