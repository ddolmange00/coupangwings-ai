import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CoupangResult } from "../lib/coupang.ts";
import type { OrderSheet, ReturnRequest, RevenueItem } from "../lib/coupangOps.ts";
import type { ApprovalRecord } from "../lib/approvalsLog.ts";
import type { CostBook } from "../lib/costs.ts";
import type { Listing } from "../lib/listings.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import {
  aggregateOps,
  buildProductLinks,
  draftLineage,
  ensureOpsLedger,
  loadOpsScreen,
  periodKey,
  readLedger,
  readRunState,
  registrationsFromLog,
  runOpsSnapshot,
  snapshotOpsLedger,
  sortGroups,
  type OpsLedger,
  type OpsSnapshotDeps,
} from "../lib/opsLedger.ts";

/**
 * 가짜 쿠팡 응답으로만 돈다 — 실호출·실 DB 쓰기 없음(DB 는 :memory: 또는 임시 폴더).
 * 수저통(옵션 111)은 등록 장부·등록 기록·카테고리·원가가 다 있는 상품,
 * 선풍기(옵션 222)는 등록 장부에 없는 상품(연결 안 됨 + 원가 미등록)이다.
 */

const STATUSES = ["ACCEPT", "INSTRUCT", "DEPARTURE", "DELIVERING", "FINAL_DELIVERY"];
const NOW = new Date("2026-09-23T09:00:00Z");

const spoonItem = { vendorItemId: 111, sellerProductName: "스텐 수저통", vendorItemName: "스텐 수저통 1개", shippingCount: 2, salesPrice: 10_000 };
const fanItem = { vendorItemId: 222, sellerProductName: "무선 선풍기", vendorItemName: "무선 선풍기 화이트", shippingCount: 1, salesPrice: 30_000 };

const order1001 = (status: string): OrderSheet => ({ orderId: 1001, shipmentBoxId: 5001, orderedAt: "2026-09-14T10:00:00", status, orderItems: [spoonItem] });
const order1002: OrderSheet = { orderId: 1002, shipmentBoxId: 5002, orderedAt: "2026-09-15T09:00:00", status: "INSTRUCT", orderItems: [spoonItem] };
const order1003: OrderSheet = { orderId: 1003, shipmentBoxId: 5003, orderedAt: "2026-09-21T09:00:00", status: "INSTRUCT", orderItems: [fanItem] };
/** 곧 취소되는 주문 — 수저통 1개 */
const order1004: OrderSheet = { orderId: 1004, shipmentBoxId: 5004, orderedAt: "2026-09-16T09:00:00", status: "ACCEPT", orderItems: [{ ...spoonItem, shippingCount: 1 }] };
/** 주문번호가 없는 발주서 — 적재하지 않고 사유를 남겨야 한다 */
const brokenSheet: OrderSheet = { shipmentBoxId: 5999, orderedAt: "2026-09-14T11:00:00", status: "ACCEPT", orderItems: [spoonItem] };

/** 반품 품목 — 명세의 cancelCount(접수 수량)·vendorItemId 는 타입에 없어 넓혀 쓴다 */
type Item = NonNullable<ReturnRequest["returnItems"]>[number] & { cancelCount?: number; vendorItemId?: number };
const RETURNS: ReturnRequest[] = [
  // 2개 주문 중 1개 반품 — 반품 수량은 cancelCount(1)로 센다
  { receiptId: 9001, orderId: 1001, createdAt: "2026-09-16T11:00", receiptType: "RETURN", receiptStatus: "RETURNS_UNCHECKED", reasonCode: "CHANGEMIND", returnItems: [{ vendorItemName: "스텐 수저통 1개", purchaseCount: 2, cancelCount: 1 } as Item] },
  // 원장에 없는 주문의 반품 — 어느 상품인지 모르고 판매 분모도 없다. cancelCount 가 없어 purchaseCount 로 센다
  { receiptId: 9002, orderId: 7777, createdAt: "2026-09-22T08:00", receiptType: "RETURN", receiptStatus: "RETURNS_UNCHECKED", returnItems: [{ vendorItemName: "모르는 상품", purchaseCount: 1 }] },
  // 취소 — 품목명이 주문과 달라도 그 주문의 상품이 하나뿐이면 잇는다
  { receiptId: 9003, orderId: 1004, createdAt: "2026-09-17T08:00", receiptType: "CANCEL", receiptStatus: "CANCEL_REQUEST", returnItems: [{ vendorItemName: "다른 이름", purchaseCount: 1, cancelCount: 1 } as Item] },
];

/** 선풍기 매출은 공식 명세 모양(품목 중첩), 나머지는 평평한 타입 모양 — 둘 다 받아야 한다 */
const fanNested = {
  orderId: 1003,
  saleType: "SALE",
  recognitionDate: "2026-09-22",
  items: [{ vendorItemId: 222, productName: "무선 선풍기", quantity: 1, salePrice: 30_000, saleAmount: 30_000, serviceFee: 3_000, serviceFeeVat: 300, settlementAmount: 26_700 }],
} as unknown as RevenueItem;
const REVENUE: RevenueItem[] = [
  { recognitionDate: "2026-09-17", orderId: 1001, vendorItemId: 111, productName: "스텐 수저통", quantity: 2, salePrice: 10_000, saleAmount: 20_000, serviceFee: 2_000, serviceFeeVat: 200, settlementAmount: 17_800, saleType: "SALE" },
  fanNested,
  // 1001 전량 환불 — 원가를 또 빼면 실마진이 −24,000 이 된다(검수 지적 S1 재현값)
  { recognitionDate: "2026-09-24", orderId: 1001, vendorItemId: 111, quantity: 2, saleAmount: -20_000, settlementAmount: -17_800, saleType: "REFUND" },
];

function ok<T>(rows: T[], truncated?: string): CoupangResult<{ data: T[]; truncated?: string }> {
  return { ok: true, data: truncated ? { data: rows, truncated } : { data: rows } };
}

function depsFor(db: DatabaseSync, orders: Record<string, OrderSheet[]>, over: Partial<OpsSnapshotDeps> = {}): OpsSnapshotDeps {
  return {
    db,
    fetchOrders: async (status) => ok(orders[status] ?? []),
    // 명세 기본값(cancelType=RETURN)은 반품만 준다 — 취소는 CANCEL 로 따로 불러야 나온다.
    fetchReturns: async (_days, cancelType) =>
      ok(RETURNS.filter((row) => (cancelType === "CANCEL") === (row.receiptType === "CANCEL"))),
    fetchRevenue: async () => ok(REVENUE),
    orderStatuses: STATUSES,
    pause: async () => {},
    now: () => NOW,
    ...over,
  };
}

const FIRST: Record<string, OrderSheet[]> = { ACCEPT: [order1001("ACCEPT"), order1004, brokenSheet], INSTRUCT: [order1002, order1003] };
/** 다음 조회 — 1001 이 상품준비중으로 넘어갔다. 같은 주문이 다른 상태 목록에서 다시 나온다. */
const SECOND: Record<string, OrderSheet[]> = { ACCEPT: [order1004], INSTRUCT: [order1001("INSTRUCT"), order1002, order1003] };

const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test("재적재해도 행이 늘지 않고 상태만 최신으로 바뀐다(upsert) · 조회 기간은 마지막 성공 이후", async () => {
  const db = new DatabaseSync(":memory:");
  let pauses = 0;
  const asked: number[] = [];
  const first = await runOpsSnapshot(
    depsFor(db, FIRST, {
      pause: async () => void (pauses += 1),
      fetchOrders: async (status, days) => {
        asked.push(days);
        return ok(FIRST[status] ?? []);
      },
    }),
  );
  assert.equal(first.ordersUpserted, 4);
  assert.equal(first.returnsUpserted, 3);
  assert.equal(first.revenueUpserted, 3, "명세 모양(품목 중첩) 매출도 품목마다 한 행");
  assert.equal(pauses, 7, "발주서 5상태 + 반품 + 취소 + 매출 = 8회 호출, 사이 대기 7회");
  assert.deepEqual(first.windows, { orders: 30, returns: 30, revenue: 30 }, "성공 기록이 없으면 조회 상한만큼");
  assert.ok(asked.every((d) => d === 30));
  assert.ok(first.failures.some((f) => /주문번호\(orderId\)가 없어/.test(f)), "주문번호 없는 발주서는 사유로 남는다");

  const second = await runOpsSnapshot(depsFor(db, SECOND));
  assert.deepEqual(second.windows, { orders: 7, returns: 7, revenue: 30 }, "방금 성공했으면 하한(첫 판 기간)만큼");
  assert.deepEqual(second.failures, []);

  assert.equal(count(db, "ops_order_line"), 4, "같은 주문을 다시 적재해도 중복 행이 없다");
  assert.equal(count(db, "ops_return_line"), 3);
  assert.equal(count(db, "ops_revenue_line"), 3);
  assert.equal(count(db, "ops_snapshot_run"), 2);
  const row = db.prepare("SELECT status, raw FROM ops_order_line WHERE order_id='1001'").get() as { status: string; raw: string };
  assert.equal(row.status, "INSTRUCT", "상태는 최신 조회로 갱신된다");
  assert.equal(JSON.parse(row.raw).vendorItemId, 111, "원문 JSON 을 행마다 보관한다");
  const fan = db.prepare("SELECT product_name, settlement_amount, raw FROM ops_revenue_line WHERE vendor_item_id='222'").get() as {
    product_name: string;
    settlement_amount: number;
    raw: string;
  };
  assert.equal(fan.product_name, "무선 선풍기");
  assert.equal(fan.settlement_amount, 26_700);
  assert.equal(JSON.parse(fan.raw).head.saleType, "SALE", "중첩 모양은 머리(주문·유형·인식일)와 품목을 함께 보관");
  const cancel = db.prepare("SELECT receipt_type, cancel_count, quantity FROM ops_return_line WHERE receipt_id='9003'").get() as {
    receipt_type: string;
    cancel_count: number;
    quantity: number;
  };
  assert.deepEqual({ ...cancel }, { receipt_type: "CANCEL", cancel_count: 1, quantity: 1 });
  db.close();
});

test("조회 일부가 실패·잘려도 나머지는 적재하고 사유를 남기며, 그 종류는 성공으로 적지 않는다", async () => {
  const db = new DatabaseSync(":memory:");
  const result = await runOpsSnapshot(
    depsFor(db, FIRST, {
      fetchReturns: async () => ({ ok: false, status: 429, reason: "Too Many Requests" }),
      fetchOrders: async (status) => {
        if (status === "DELIVERING") throw new Error("socket hang up");
        return ok(FIRST[status] ?? []);
      },
      fetchRevenue: async () => ok(REVENUE.slice(0, 1), "3쪽 조회 실패(429 Too Many Requests) — 100행 이후 미조회"),
    }),
  );
  assert.equal(result.returnsUpserted, 0);
  assert.equal(result.ordersUpserted, 4, "다른 상태의 발주서는 적재된다");
  assert.equal(result.revenueUpserted, 1, "잘렸어도 받은 만큼은 적재된다");
  const joined = result.failures.join(" | ");
  assert.match(joined, /반품 조회 실패 — 429 Too Many Requests/);
  assert.match(joined, /취소 조회 실패 — 429 Too Many Requests/);
  assert.match(joined, /발주서\(DELIVERING\) 조회 실패 — socket hang up/);
  assert.match(joined, /매출 인식 잘림 — 3쪽 조회 실패.*100행 이후 미조회/, "첫 페이지만 보고 전량 성공인 척하지 않는다");
  const run = db.prepare("SELECT finished_at, orders_ok, returns_ok, revenue_ok, failures_json FROM ops_snapshot_run").get() as {
    finished_at: string | null;
    orders_ok: number;
    returns_ok: number;
    revenue_ok: number;
    failures_json: string;
  };
  assert.ok(run.finished_at, "실행 기록이 닫힌다");
  assert.deepEqual([run.orders_ok, run.returns_ok, run.revenue_ok], [0, 0, 0], "실패·잘림은 다음 조회 기간의 기준점이 되지 않는다");
  assert.deepEqual(JSON.parse(run.failures_json), result.failures);

  // 성공 응답인데 data 배열이 없으면 "0건"이 아니라 실패다
  const odd = await runOpsSnapshot(
    depsFor(db, {}, { fetchRevenue: async () => ({ ok: true, data: { code: "200" } as unknown as { data: RevenueItem[] } }) }),
  );
  assert.equal(odd.revenueUpserted, 0);
  assert.equal(odd.windows.orders, 30, "앞 적재가 성공으로 안 적혔으니 다시 상한만큼 본다");
  assert.ok(odd.failures.some((f) => /매출 인식 응답에 data 배열이 없습니다\(최상위 키: code\)/.test(f)), odd.failures.join(" | "));
  db.close();
});

test("🔴 취소는 따로 불러야 나온다 — 취소 조회분은 접수 유형이 비어 있어도 취소로 적재한다", async () => {
  const db = new DatabaseSync(":memory:");
  const asked: (string | undefined)[] = [];
  const cancelWithoutType: ReturnRequest = {
    receiptId: 9100, orderId: 1001, createdAt: "2026-09-18T09:00", receiptStatus: "CANCEL_REQUEST",
    returnItems: [{ vendorItemName: "스텐 수저통 1개", purchaseCount: 1 }],
  };
  const result = await runOpsSnapshot(
    depsFor(db, {}, {
      fetchReturns: async (_days, cancelType) => {
        asked.push(cancelType);
        return ok(cancelType === "CANCEL" ? [cancelWithoutType] : []);
      },
    }),
  );
  assert.deepEqual(asked, ["RETURN", "CANCEL"], "반품과 취소를 각각 한 번씩 부른다");
  assert.equal(result.returnsUpserted, 1);
  const row = db.prepare("SELECT receipt_type FROM ops_return_line WHERE receipt_id = '9100'").get() as { receipt_type: string };
  assert.equal(row.receipt_type, "CANCEL");
});

test("조회 기간 — 마지막 성공 이후를 보고, 상한을 넘은 구간은 못 메운 구간으로 남긴다", async () => {
  const db = new DatabaseSync(":memory:");
  ensureOpsLedger(db);
  const seedRun = (startedAt: string) =>
    db
      .prepare("INSERT INTO ops_snapshot_run(started_at, finished_at, trigger, orders_ok, returns_ok, revenue_ok) VALUES(?, ?, 'manual', 1, 1, 1)")
      .run(startedAt, startedAt);

  seedRun("2026-09-13T09:00:00Z");
  const tenDays = await runOpsSnapshot(depsFor(db, FIRST));
  assert.deepEqual(tenDays.windows, { orders: 11, returns: 11, revenue: 30 }, "10일 전 성공 → 하루 겹쳐 11일");
  assert.deepEqual(tenDays.gaps, []);

  const old = new DatabaseSync(":memory:");
  ensureOpsLedger(old);
  old.prepare("INSERT INTO ops_snapshot_run(started_at, finished_at, trigger, orders_ok, returns_ok, revenue_ok) VALUES(?, ?, 'manual', 1, 1, 1)")
    .run("2026-08-10T09:00:00Z", "2026-08-10T09:10:00Z");
  const late = await runOpsSnapshot(depsFor(old, FIRST));
  assert.deepEqual(late.windows, { orders: 30, returns: 30, revenue: 30 });
  assert.equal(late.gaps.length, 3);
  assert.match(late.gaps[0], /^주문 2026-08-10 ~ 2026-08-24 — /);
  assert.deepEqual(readRunState(old).gaps, late.gaps, "화면이 읽는 실행 기록에도 구간이 남는다");
  db.close();
  old.close();
});

test("중복 실행 방지 — 도는 중에 또 부르면 새로 조회하지 않고 같은 결과를 받는다", async () => {
  let made = 0;
  let orderCalls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const factory = () => {
    made += 1;
    return depsFor(new DatabaseSync(":memory:"), FIRST, {
      fetchOrders: async (status) => {
        orderCalls += 1;
        await gate;
        return ok(FIRST[status] ?? []);
      },
    });
  };
  const a = snapshotOpsLedger("manual", factory);
  const b = snapshotOpsLedger("collection", factory);
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(made, 1, "저장소·조회는 한 벌만");
  assert.equal(orderCalls, STATUSES.length);
  assert.equal(ra.joined, false);
  assert.equal(rb.joined, true);
  assert.equal(ra.runId, rb.runId);
  const rc = await snapshotOpsLedger("manual", factory);
  assert.equal(made, 2, "끝난 뒤에는 새로 돈다");
  assert.equal(rc.joined, false);
});

/** 적재 + 계보 재료가 다 든 DB 와 연결 재료 */
async function fixture(opts: { categoryCode?: string; predictPath?: string } = {}) {
  const db = new DatabaseSync(":memory:");
  await runOpsSnapshot(depsFor(db, SECOND));
  ensureSourcingSchema(db);
  db.exec(`
    CREATE TABLE keyword_daily (snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL, seed TEXT NOT NULL DEFAULT '', PRIMARY KEY (snapshot_date, keyword));
    CREATE TABLE seed_universe (seed TEXT PRIMARY KEY, cat1 TEXT, cat2 TEXT);
    CREATE TABLE keyword_category_predict (keyword TEXT PRIMARY KEY, category_id TEXT, category_path TEXT, predicted_at TEXT, status TEXT, reason TEXT);
    INSERT INTO keyword_daily VALUES ('2026-09-01', '수저통', '주방수납'), ('2026-09-08', '수저통', '수저통');
    INSERT INTO seed_universe VALUES ('주방수납', '주방용품', '주방수납'), ('수저통', '주방용품', '수저/커트러리');
    INSERT INTO product_draft(id, keyword, title, supply_source, supply_no, supply_url, supply_cost, price_basis,
      price_low, price_mid, price_high, price_floor, evidence_json, created_at, updated_at)
    VALUES ('D1@2026-09-10', '수저통', '스텐 수저통', '도매매', 'D1', 'https://example.test/D1', 6000, 'band',
      9000, 10000, 11000, 7500, '{}', '2026-09-10T00:00:00Z', '2026-09-10T00:00:00Z');
  `);
  if (opts.predictPath) {
    db.prepare("INSERT INTO keyword_category_predict VALUES ('수저통', '777', ?, '2026-09-22', 'ok', NULL)").run(opts.predictPath);
  }
  const listings: Listing[] = [
    { coupang_product_id: "SP-1", dome_no: "D1", market: "supply", name: "스텐 수저통", registered_at: "2026-09-10T01:00:00Z" },
  ];
  const before = { draftId: "D1@2026-09-10", ...(opts.categoryCode ? { categoryCode: Number(opts.categoryCode) } : {}) };
  const records: ApprovalRecord[] = [
    { at: "2026-09-10T00:59:00Z", action: "product-create", target: "D1", result: "attempt", before },
    { at: "2026-09-10T01:00:00Z", action: "product-create", target: "D1", result: "ok", before, extra: { sellerProductId: "SP-1" } },
  ];
  const costs: CostBook = { "SP-1": { cost: 6_000, shipping: 0, name: "스텐 수저통", updatedAt: "2026-09-10T01:00:00Z" } };
  const registrations = registrationsFromLog(records);
  const { byDraft, issues } = draftLineage(db, [...registrations.values()].map((r) => r.draftId).filter((v): v is string => Boolean(v)));
  const ledger = readLedger(db);
  const categoryPaths = new Map([["80001", ["주방용품", "수저/커트러리", "수저통"]]]);
  const links = buildProductLinks(ledger, { listings, costs, registrations, lineage: byDraft, categoryPaths });
  return { db, ledger, links, issues, registrations };
}

test("상품 연결 — 카테고리는 등록 코드 > 키워드 추천 > 시드 계보, 못 이은 상품은 따로 센다", async () => {
  const seed = await fixture();
  assert.deepEqual(seed.issues, []);
  const spoon = seed.links.get("111");
  assert.ok(spoon);
  assert.equal(spoon.sellerProductId, "SP-1");
  assert.equal(spoon.mode, "위탁");
  assert.equal(spoon.keyword, "수저통");
  assert.deepEqual([spoon.top, spoon.mid, spoon.categorySource], ["주방용품", "수저/커트러리", "seed"], "가장 최근 스냅샷의 시드 계보");
  assert.equal(spoon.unitCost, 6_000);
  assert.equal(spoon.linkIssue, null);

  const fan = seed.links.get("222");
  assert.ok(fan);
  assert.equal(fan.top, null);
  assert.equal(fan.mode, null);
  assert.equal(fan.costIssue, "원가 미등록");
  assert.match(fan.linkIssue ?? "", /등록 장부\(listings\.json\)에 같은 이름의 상품이 없습니다/);
  seed.db.close();

  const predicted = await fixture({ predictPath: "주방용품 > 주방수납 > 수저통" });
  const byPredict = predicted.links.get("111");
  assert.deepEqual([byPredict?.top, byPredict?.mid, byPredict?.categorySource], ["주방용품", "주방수납", "predict"], "추천 표가 시드 계보보다 먼저");
  predicted.db.close();

  const coded = await fixture({ categoryCode: "80001", predictPath: "주방용품 > 주방수납 > 수저통" });
  assert.equal(coded.registrations.get("SP-1")?.categoryCode, "80001");
  const byCode = coded.links.get("111");
  assert.deepEqual([byCode?.top, byCode?.mid, byCode?.categorySource], ["주방용품", "수저/커트러리", "coupang"], "등록 카테고리 코드가 1순위");
  assert.equal(byCode?.keyword, "수저통", "상품군(키워드)은 초안에서 계속 읽는다");

  // 같은 이름이 둘이면 고르지 않는다
  const twin: Listing = { coupang_product_id: "SP-9", dome_no: "D9", market: "dome", name: "스텐 수저통", registered_at: "2026-09-11T00:00:00Z" };
  const ambiguous = buildProductLinks(coded.ledger, {
    listings: [{ coupang_product_id: "SP-1", dome_no: "D1", market: "supply", name: "스텐 수저통", registered_at: "x" }, twin],
    costs: {},
    registrations: new Map(),
    lineage: new Map(),
    categoryPaths: new Map(),
  });
  assert.match(ambiguous.get("111")?.linkIssue ?? "", /같은 이름이 2건/);
  coded.db.close();
});

test("집계 — 환불 상계·부호 정규화, 반품/취소 분리, 원가 미등록 분리, 기간·정렬", async () => {
  const { db, ledger, links } = await fixture();
  const report = aggregateOps(ledger, links, { period: "week", groupBy: "top" });

  const kitchen = report.groups.find((g) => g.label === "주방용품");
  assert.ok(kitchen);
  assert.equal(kitchen.orders, 3);
  assert.equal(kitchen.orderedQuantity, 5);
  assert.equal(kitchen.cancelQuantity, 1, "품목명이 달라도 상품 하나뿐인 주문의 취소는 잇는다");
  assert.equal(kitchen.quantity, 4, "순판매 = 주문 5 − 취소 1");
  assert.equal(kitchen.sales, 40_000, "취소된 주문은 순매출에서 빠진다");
  assert.equal(kitchen.returnQuantity, 1, "반품 수량은 접수 수량(cancelCount)");
  assert.equal(kitchen.returnRate, 0.25, "반품 1 ÷ 순판매 4");
  assert.equal(kitchen.cancelRate, 0.2, "취소 1 ÷ 주문 5");
  assert.equal(kitchen.settlement, 0, "판매 17,800 + 환불 −17,800");
  assert.equal(kitchen.margin, 0, "환불은 판매와 상계 — 원가를 또 빼면 −24,000 이 된다");
  assert.equal(kitchen.marginRate, null, "상계 뒤 매출 0 이면 마진율 없음");
  assert.equal(kitchen.costMissing.rows, 0);

  // 환불 금액이 양수로 와도 같은 답(sale_type 으로 부호를 맞춘다)
  const positiveRefund: OpsLedger = {
    ...ledger,
    revenue: ledger.revenue.map((r) =>
      r.sale_type === "REFUND"
        ? { ...r, sale_amount: Math.abs(r.sale_amount ?? 0), settlement_amount: Math.abs(r.settlement_amount ?? 0) }
        : r,
    ),
  };
  const flipped = aggregateOps(positiveRefund, links, { period: "week", groupBy: "top" }).groups.find((g) => g.label === "주방용품");
  assert.deepEqual([flipped?.settlement, flipped?.margin], [0, 0]);

  const unlinked = report.groups.find((g) => g.unlinked);
  assert.ok(unlinked, "못 이은 상품은 '연결 안 됨' 묶음으로 따로 간다");
  assert.equal(unlinked.label, "연결 안 됨");
  assert.equal(unlinked.sales, 30_000);
  assert.equal(unlinked.margin, null, "원가를 모르면 실마진을 내지 않는다");
  assert.deepEqual(unlinked.costMissing, { rows: 1, quantity: 1, settlement: 26_700 });

  assert.equal(report.totals.quantity, 5);
  assert.equal(report.totals.returnQuantity, 1, "주문 기록 없는 반품은 비율에 넣지 않는다");
  assert.equal(report.totals.margin, 0, "합계 실마진도 원가 아는 행만");
  assert.deepEqual(report.totals.incomplete, { orders: 0, receipts: 0, revenue: 0 });
  assert.deepEqual(report.orphanReceipts, { returns: { lines: 1, quantity: 1 }, cancels: { lines: 0, quantity: 0 } });
  assert.equal(report.receiptsCountedByPurchase, 1, "cancelCount 없는 줄은 주문 수량으로 셌다고 센다");
  assert.deepEqual(report.costIssues, [{ reason: "원가 미등록", products: 1 }]);
  assert.deepEqual(report.categorySources, { coupang: 0, predict: 0, seed: 1 });
  assert.deepEqual(report.products.reasons, [{ reason: "등록 장부(listings.json)에 같은 이름의 상품이 없습니다", products: 1 }]);

  // 주 = 월요일 시작
  assert.equal(periodKey("2026-09-20", "week"), "2026-09-14");
  assert.equal(periodKey("2026-09-21", "week"), "2026-09-21");
  assert.equal(periodKey("2026-09-20", "month"), "2026-09");
  assert.equal(periodKey(null, "week"), null);
  assert.deepEqual(
    report.series.map((p) => [p.period, p.sales, p.quantity, p.cancelQuantity, p.returnQuantity, p.margin]),
    [
      ["2026-09-14", 40_000, 4, 1, 1, 5_800],
      ["2026-09-21", 30_000, 1, 0, 0, -5_800],
    ],
    "환불 주에는 판매 때 뺀 원가를 되돌린 만큼만 음수",
  );

  // 반품률 낮은 순이어도 '연결 안 됨'(반품률 0)은 맨 뒤
  const byReturn = sortGroups(report.groups, "returnRate");
  assert.equal(byReturn[byReturn.length - 1].unlinked, true);
  assert.equal(byReturn[0].label, "주방용품");

  // 한 기간으로 좁히면 그 주의 행만 묶인다(환불이 인식된 주에는 주방용품도 나온다)
  const week = aggregateOps(ledger, links, { period: "week", groupBy: "top", at: "2026-09-21" });
  assert.deepEqual(week.groups.map((g) => g.label).sort(), ["연결 안 됨", "주방용품"]);
  assert.equal(week.groups.find((g) => g.label === "주방용품")?.margin, -5_800);
  assert.equal(week.totals.quantity, 1);

  const byMode = aggregateOps(ledger, links, { period: "month", groupBy: "mode" });
  assert.deepEqual(byMode.groups.map((g) => g.label).sort(), ["연결 안 됨", "위탁"]);
  db.close();
});

test("화면 적재(loadOpsScreen) — 실파일 경로에서 원장·실행 기록·장부 손상을 읽는다", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-ledger-"));
  const previous = process.env.KAIBRA_DATA_DIR;
  process.env.KAIBRA_DATA_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.KAIBRA_DATA_DIR;
    else process.env.KAIBRA_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 한 번도 적재하지 않은 상태 — 저장소 파일이 없다
  const blank = loadOpsScreen({ period: "week", groupBy: "top" });
  assert.equal(blank.runs, null);
  assert.deepEqual(blank.ledgerRows, { orders: 0, returns: 0, revenue: 0 });

  const db = new DatabaseSync(path.join(dir, "sourcing.db"));
  await runOpsSnapshot(depsFor(db, SECOND));
  ensureSourcingSchema(db);
  db.exec(`CREATE TABLE keyword_daily (snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL, seed TEXT NOT NULL DEFAULT '', PRIMARY KEY (snapshot_date, keyword));
    CREATE TABLE seed_universe (seed TEXT PRIMARY KEY, cat1 TEXT, cat2 TEXT);
    INSERT INTO product_draft(id, keyword, title, supply_source, supply_no, supply_url, supply_cost, price_basis,
      price_low, price_mid, price_high, price_floor, evidence_json, created_at, updated_at)
    VALUES ('D1@2026-09-10', '수저통', '스텐 수저통', '도매매', 'D1', 'u', 6000, 'band', 9000, 10000, 11000, 7500, '{}', 'x', 'x')`);
  db.close();
  fs.writeFileSync(
    path.join(dir, "listings.json"),
    JSON.stringify([{ coupang_product_id: "SP-1", dome_no: "D1", market: "supply", name: "스텐 수저통", registered_at: "x" }]),
  );
  fs.writeFileSync(path.join(dir, "costs.json"), JSON.stringify({ "SP-1": { cost: 6000, shipping: 0, name: "스텐 수저통", updatedAt: "x" } }));
  fs.writeFileSync(
    path.join(dir, "approvals.log"),
    `${JSON.stringify({ at: "x", action: "product-create", target: "D1", result: "ok", before: { draftId: "D1@2026-09-10", categoryCode: 80001 }, extra: { sellerProductId: "SP-1" } })}\n`,
  );
  fs.writeFileSync(
    path.join(dir, "coupang_categories.json"),
    JSON.stringify({ displayItemCategoryCode: 0, name: "ROOT", child: [{ displayItemCategoryCode: 1001, name: "주방용품", child: [{ displayItemCategoryCode: 80001, name: "수저/커트러리" }] }] }),
  );

  const screen = loadOpsScreen({ period: "week", groupBy: "top" });
  assert.deepEqual(screen.issues, []);
  assert.deepEqual(screen.ledgerRows, { orders: 4, returns: 3, revenue: 3 });
  assert.ok(screen.runs?.lastFinished, "마지막 끝난 적재를 따로 조회한다");
  assert.equal(screen.runs?.lastOk.orders, NOW.toISOString());
  assert.equal(screen.runs?.unfinished, null);
  assert.deepEqual(screen.report.categorySources, { coupang: 1, predict: 0, seed: 0 }, "등록 카테고리 코드 → 캐시 경로");
  assert.equal(screen.report.groups.find((g) => g.label === "주방용품")?.margin, 0);

  // 원가 장부가 깨지면 "원가 미등록"으로 뭉개지 않고 손상 사유를 올린다
  fs.writeFileSync(path.join(dir, "costs.json"), "{ 깨진");
  const broken = loadOpsScreen({ period: "week", groupBy: "top" });
  assert.ok(broken.issues.some((i) => /costs\.json 을 읽지 못했습니다/.test(i)), broken.issues.join(" | "));
  assert.deepEqual(broken.report.costIssues, [{ reason: "원가 미등록", products: 2 }]);
});
