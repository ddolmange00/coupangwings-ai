import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { InvoiceRow, OverseasTask } from "../ui/src/lib/api/contract/orders.ts";
import { ensureOpsLedger } from "../lib/opsLedger.ts";
import { stockKeyOf } from "../ui/src/lib/api/contract/operations.ts";
import { overseasTaskOf, sheetItemOf } from "../app/api/v2/_lib/orders.ts";
import {
  addStockLot,
  buildModeSummaries,
  buildProxyTasks,
  buildStockRows,
  dueOf,
  ensureOperationsSchema,
  listingStockKey,
  proxyKeyOf,
  readLots,
  readProxyProgress,
  readStockSettings,
  recentOrderLines,
  recordShipped,
  saveProxyProgress,
  setReorderAt,
} from "../lib/operations.ts";

/** 실 DB·쿠팡 호출 없음 — 전부 :memory: 와 가짜 발주서 행 */

const NOW = new Date("2026-10-10T09:00:00Z");
const fresh = () => {
  const db = new DatabaseSync(":memory:");
  ensureOperationsSchema(db);
  return db;
};

const proxyTask = (over: Partial<OverseasTask> = {}): OverseasTask => ({
  mode: "overseas_proxy",
  platform: "1688",
  itemId: "123456",
  url: "https://detail.1688.com/offer/123456.html",
  urlNote: null,
  optionKey: null,
  optionLabel: null,
  qty: 2,
  qtyNote: "쿠팡 주문 2개",
  customs: { pcc: "P123", oneTimePccc: null, recipientName: "홍길동", phone: "+82-10-1111-2222", postCode: "04524", address: "서울" },
  warnings: [],
  note: "",
  ...over,
});

const inv = (over: Partial<InvoiceRow>): InvoiceRow => ({
  shipmentBoxId: 1,
  orderId: 11,
  vendorItemId: 77,
  productName: "상품",
  vendorSku: null,
  qty: 1,
  orderedAt: "2026-10-09T10:00:00",
  purchase: null,
  receiver: null,
  overseasTask: null,
  ...over,
});

test("표 만들기는 두 번 불러도 같다(추가만)", () => {
  const db = fresh();
  ensureOperationsSchema(db);
  assert.deepEqual(readLots(db), []);
  assert.equal(readProxyProgress(db).size, 0);
});

test("읽기 전용으로 연 옛 DB(표 없음)도 빈 기록으로 읽는다", () => {
  const db = new DatabaseSync(":memory:");
  assert.deepEqual(readLots(db), []);
  assert.equal(readProxyProgress(db).size, 0);
  assert.equal(readStockSettings(db).size, 0);
});

test("주문 아이템 키 — 옵션ID 가 없으면 키를 만들지 않는다", () => {
  assert.equal(proxyKeyOf(123, 77), "123:77");
  assert.equal(proxyKeyOf(123, null), null);
  assert.equal(proxyKeyOf(0, 77), null);
});

test("구매대행 할 일 — 구매대행만, 옵션ID 없는 주문은 사유로 빼고, 진행 기록을 붙인다", () => {
  const db = fresh();
  const rows = [
    inv({ shipmentBoxId: 1, vendorItemId: 77, vendorSku: "OVS-P-1688-123456", overseasTask: proxyTask(), orderedAt: "2026-10-09T10:00:00" }),
    inv({ shipmentBoxId: 2, vendorItemId: null, orderId: 12, productName: "옵션ID 없는 주문", overseasTask: proxyTask() }),
    inv({ shipmentBoxId: 3, vendorItemId: 78, overseasTask: proxyTask({ mode: "overseas_stock", customs: null }) }),
    inv({ shipmentBoxId: 4, vendorItemId: 79, purchase: { domeNo: "1", market: "supply", url: "", optionKey: null, optionLabel: null, qty: 1, qtyNote: "" } }),
    inv({ shipmentBoxId: 5, vendorItemId: 80, overseasTask: proxyTask(), orderedAt: "2026-09-28T10:00:00" }),
  ];
  const saved = saveProxyProgress(db, { key: "1:77", stage: "bought", overseasOrderNo: " 1688-ABC ", paidKrw: 23_400 }, "민수", NOW);
  assert.ok(saved.ok);
  const r = buildProxyTasks(rows, readProxyProgress(db), NOW);
  assert.deepEqual(r.rows.map((x) => x.key), ["5:80", "1:77"], "기한 지난 주문이 먼저");
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0]!, /옵션ID/);
  assert.ok(!r.rows.some((x) => x.key.includes("null")));
  const bought = r.rows.find((x) => x.key === "1:77")!;
  assert.deepEqual([bought.stage, bought.overseasOrderNo, bought.paidKrw, bought.updatedBy], ["bought", "1688-ABC", 23_400, "민수"]);
  assert.equal(bought.customs?.pcc, "P123", "통관 정보는 발주서에서(응답에만)");
  const late = r.rows.find((x) => x.key === "5:80")!;
  assert.equal(late.stage, "todo");
  assert.equal(late.due, "over");
  assert.match(late.warnings[0]!, /가정/);
  assert.deepEqual(r.counts, { todo: 1, bought: 1, warehouse: 0, shipped: 0, canceled: 0 });
});

test("진행 기록 — 안 보낸 칸은 유지, null 은 지움, 잘못된 값은 사유", () => {
  const db = fresh();
  assert.ok(saveProxyProgress(db, { key: "9:9", stage: "bought", overseasOrderNo: "A1", forwarderTracking: "T1", paidKrw: 1000 }, null, NOW).ok);
  assert.ok(saveProxyProgress(db, { key: "9:9", stage: "warehouse" }, "대표", NOW).ok);
  let p = readProxyProgress(db).get("9:9")!;
  assert.deepEqual([p.stage, p.overseasOrderNo, p.forwarderTracking, p.paidKrw, p.updatedBy], ["warehouse", "A1", "T1", 1000, "대표"]);
  assert.ok(saveProxyProgress(db, { key: "9:9", stage: "warehouse", forwarderTracking: null }, "대표", NOW).ok);
  p = readProxyProgress(db).get("9:9")!;
  assert.equal(p.forwarderTracking, null);
  const bad = [
    { key: "9:null", stage: "todo" },
    { key: "9:9", stage: "done" },
    { key: "9:9", stage: "todo", paidKrw: -1 },
    { key: "9:9", stage: "todo", paidKrw: 1.5 },
    { key: "9:9", stage: "todo", overseasOrderNo: "a\u0007b" },
  ];
  for (const b of bad) assert.equal(saveProxyProgress(db, b, null, NOW).ok, false, JSON.stringify(b));
});

test("출고 기한 — 발송·취소는 경고 없음, 7일째 임박, 10일째 지남", () => {
  assert.equal(dueOf("todo", 6), "ok");
  assert.equal(dueOf("todo", 7), "soon");
  assert.equal(dueOf("warehouse", 10), "over");
  assert.equal(dueOf("shipped", 30), "ok");
  assert.equal(dueOf("canceled", 30), "ok");
});

test("재고 — 입고 + 조정 − 출고, 발주는 오는 중, 발주를 입고로 받으면 닫힌다", () => {
  const db = fresh();
  const sku = "OVS-S-taobao-9";
  const ordered = addStockLot(db, { vendorSku: `${sku}@2`, kind: "ordered", qty: 50, unitCost: 3000 }, "대표", NOW);
  assert.ok(ordered.ok);
  assert.equal(ordered.value.lot.vendorSku, sku, "묶음 @N 은 떼고 같은 재고로");
  let rows = buildStockRows({ listings: [], lots: readLots(db), settings: new Map(), orderLines: null });
  assert.deepEqual([rows[0]!.onHand, rows[0]!.inbound, rows[0]!.status], [null, 50, "unknown"]);

  const got = addStockLot(db, { vendorSku: sku, kind: "received", qty: 48, fromLotId: ordered.value.lot.id }, "민수", NOW);
  assert.ok(got.ok);
  assert.equal(got.value.lot.unitCost, 3000, "원가는 발주에서 이어받는다");
  assert.match(got.value.lot.note ?? "", /발주 50개 중 48개 입고/);
  assert.equal(addStockLot(db, { vendorSku: sku, kind: "received", qty: 1, fromLotId: ordered.value.lot.id }, null, NOW).ok, false, "닫힌 발주는 다시 못 받는다");

  assert.ok(recordShipped(db, { ref: "100:7", vendorSku: `${sku}@2`, qty: 4 }, "민수", NOW).ok);
  const again = recordShipped(db, { ref: "100:7", vendorSku: sku, qty: 4 }, "민수", NOW);
  assert.ok(again.ok && again.value.inserted === false, "같은 주문은 두 번 빼지 않는다");
  assert.ok(addStockLot(db, { vendorSku: sku, kind: "adjust", qty: -2, note: "파손" }, "대표", NOW).ok);
  assert.ok(addStockLot(db, { vendorSku: sku, kind: "received", qty: 10, unitCost: 4500 }, "대표", NOW).ok);

  rows = buildStockRows({ listings: [], lots: readLots(db), settings: new Map(), orderLines: null });
  const r = rows[0]!;
  assert.equal(r.onHand, 48 - 4 - 2 + 10);
  assert.equal(r.inbound, 0);
  assert.equal(r.unitCost, Math.round((48 * 3000 + 10 * 4500) / 58), "입고 수량 가중 평균");
  assert.equal(r.capital, Math.round(52 * r.unitCost!));
  assert.equal(r.status, "ok", "기준을 안 정하면 부족 판정 없음");
  assert.equal(r.reorderAtSet, false);

  assert.ok(setReorderAt(db, { vendorSku: sku, reorderAt: 60 }, "대표", NOW).ok);
  rows = buildStockRows({ listings: [], lots: readLots(db), settings: readStockSettings(db), orderLines: null });
  assert.deepEqual([rows[0]!.status, rows[0]!.reorderAt, rows[0]!.reorderAtSet], ["low", 60, true]);
});

test("재고 기록 검사 — 출고는 손으로 못 적고, 조정은 사유·0 아님, 사입 코드만", () => {
  const db = fresh();
  const sku = "OVS-S-1688-1";
  const no = [
    { vendorSku: sku, kind: "shipped", qty: 1 },
    { vendorSku: "OVS-P-1688-1", kind: "received", qty: 1 },
    { vendorSku: sku, kind: "adjust", qty: 0, note: "x" },
    { vendorSku: sku, kind: "adjust", qty: -1 },
    { vendorSku: sku, kind: "received", qty: 0 },
    { vendorSku: sku, kind: "ordered", qty: 1, fromLotId: 1 },
    { vendorSku: sku, kind: "adjust", qty: 1, unitCost: 10, note: "x" },
  ];
  for (const b of no) assert.equal(addStockLot(db, b, null, NOW).ok, false, JSON.stringify(b));
  assert.equal(recordShipped(db, { ref: "1:null", vendorSku: sku, qty: 1 }, null, NOW).ok, false);
});

test("재고 행 — 등록 장부의 사입 상품은 기록이 없어도 보이고, 하루 판매·버틸 날·쿠팡 대조", () => {
  const db = fresh();
  const listing = { coupang_product_id: "900", name: "실리콘 주걱", sourcingMode: "overseas_stock" as const, sourcePlatform: "1688", sourceItemId: "555", unitsPerSale: 1 };
  const domestic = { coupang_product_id: "901", name: "수저통" };
  let rows = buildStockRows({ listings: [listing, domestic], lots: [], settings: new Map(), orderLines: null });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.vendorSku, rows[0]!.status, rows[0]!.coupangProductId], ["OVS-S-1688-555", "unknown", "900"]);
  assert.match(rows[0]!.reason ?? "", /입고/);

  addStockLot(db, { vendorSku: "OVS-S-1688-555", kind: "received", qty: 30 }, null, new Date("2026-09-20T00:00:00Z"));
  recordShipped(db, { ref: "1:1", vendorSku: "OVS-S-1688-555", qty: 2 }, null, NOW);
  const orderLines = [
    { orderId: "o1", ref: "1:1", orderDate: "2026-10-01", qty: 1, salesPrice: 9900, status: "DELIVERING", vendorSku: "OVS-S-1688-555@2" },
    { orderId: "o2", ref: "2:1", orderDate: "2026-10-02", qty: 2, salesPrice: 9900, status: "FINAL_DELIVERY", vendorSku: "OVS-S-1688-555" },
    { orderId: "o3", ref: "3:1", orderDate: "2026-10-03", qty: 1, salesPrice: 9900, status: "INSTRUCT", vendorSku: "OVS-S-1688-555" },
    { orderId: "o4", ref: "4:1", orderDate: "2026-10-03", qty: 5, salesPrice: 100, status: "DELIVERING", vendorSku: "OVS-P-1688-1" },
  ];
  rows = buildStockRows({ listings: [listing], lots: readLots(db), settings: new Map(), orderLines });
  const r = rows[0]!;
  assert.equal(r.onHand, 28);
  assert.equal(r.dailySales, Math.round(((1 * 2 + 2 + 1) / 30) * 100) / 100, "묶음 @2 는 2개로 센다");
  assert.equal(r.daysLeft, Math.floor(28 / r.dailySales!));
  assert.match(r.reason ?? "", /출고된 주문 1건\(2개\)/, "앱 밖에서 송장 올린 주문(2:1)만 대조 사유");
  assert.equal(r.capital, null, "원가 없는 입고는 묶인 돈 모름");
});

test("홈 요약 — 원장 적재가 없으면 모름(null), 적재가 있고 0건이면 0", () => {
  const db = new DatabaseSync(":memory:");
  let lines = recentOrderLines(db, NOW);
  assert.equal(lines.lines, null);
  assert.match(lines.reason ?? "", /적재/);
  ensureOpsLedger(db);
  db.prepare("INSERT INTO ops_snapshot_run(started_at, trigger, orders_ok) VALUES(?, 'collection', 1)").run("2026-10-10T08:00:00Z");
  lines = recentOrderLines(db, NOW);
  assert.deepEqual(lines.lines, []);
  assert.equal(lines.asOf, "2026-10-10T08:00:00Z");

  const base = {
    listings: [{ coupang_product_id: "1", name: "a" }, { coupang_product_id: "2", name: "b", sourcingMode: "overseas_proxy" as const }],
    proxyProgress: new Map(),
    stockRows: [],
    domesticAlerts: 2,
    watchReason: null,
    now: NOW,
  };
  const zero = buildModeSummaries({ ...base, orderLines: [], ordersReason: null, ordersAsOf: lines.asOf, invoice: [], invoiceReason: null });
  assert.deepEqual(zero.map((m) => [m.mode, m.listed, m.orders30d, m.sales30d, m.todo]), [
    ["domestic", 1, 0, 0, 0],
    ["overseas_proxy", 1, 0, 0, 0],
    ["overseas_stock", 0, 0, 0, 0],
  ]);
  const unknown = buildModeSummaries({ ...base, orderLines: null, ordersReason: "적재 없음", ordersAsOf: null, invoice: null, invoiceReason: "429" });
  assert.deepEqual(unknown.map((m) => [m.orders30d, m.todo]), [[null, null], [null, null], [null, null]]);
  assert.match(unknown[0]!.reason ?? "", /적재 없음/);
});

test("홈 요약 — 방식은 판매자 상품코드로, 모르는 코드는 어느 방식에도 안 센다", () => {
  const orderLines = [
    { orderId: "A", ref: "1:1", orderDate: "2026-10-01", qty: 2, salesPrice: 10_000, status: "INSTRUCT", vendorSku: "DOMEGGOOK-1" },
    { orderId: "B", ref: "2:1", orderDate: "2026-10-01", qty: 1, salesPrice: 30_000, status: "INSTRUCT", vendorSku: "OVS-P-1688-1" },
    { orderId: "C", ref: "3:1", orderDate: "2026-10-01", qty: 1, salesPrice: 5_000, status: "INSTRUCT", vendorSku: "MY-OWN" },
  ];
  const invoice = [
    inv({ shipmentBoxId: 1, vendorItemId: 1, vendorSku: "DOMEGGOOK-1" }),
    inv({ shipmentBoxId: 2, vendorItemId: 1, vendorSku: "OVS-P-1688-1", overseasTask: proxyTask(), orderedAt: "2026-10-02T00:00:00" }),
    inv({ shipmentBoxId: 3, vendorItemId: 1, vendorSku: "OVS-S-1688-2", overseasTask: proxyTask({ mode: "overseas_stock" }) }),
  ];
  const s = buildModeSummaries({
    listings: [],
    orderLines,
    ordersReason: null,
    ordersAsOf: "x",
    invoice,
    invoiceReason: null,
    proxyProgress: new Map(),
    stockRows: [{ status: "out" }, { status: "low" }, { status: "ok" }] as never,
    domesticAlerts: null,
    watchReason: "감시 표 없음",
    now: NOW,
  });
  const by = Object.fromEntries(s.map((m) => [m.mode, m]));
  assert.deepEqual([by.domestic!.orders30d, by.domestic!.sales30d, by.domestic!.todo, by.domestic!.alerts], [1, 20_000, 1, null]);
  assert.deepEqual([by.overseas_proxy!.orders30d, by.overseas_proxy!.sales30d, by.overseas_proxy!.todo, by.overseas_proxy!.alerts], [1, 30_000, 1, 1]);
  assert.deepEqual([by.overseas_stock!.todo, by.overseas_stock!.alerts], [1, 2]);
});

test("옛 stock_lot(ref·from_lot_id·closed_at 열 없음)에도 표 보장이 깨지지 않고 열·색인을 더한다", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE stock_lot (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_sku TEXT NOT NULL, kind TEXT NOT NULL, qty INTEGER NOT NULL, unit_cost INTEGER, note TEXT, at TEXT NOT NULL, created_by TEXT)");
  assert.doesNotThrow(() => ensureOperationsSchema(db));
  const cols = (db.prepare("PRAGMA table_info(stock_lot)").all() as { name: string }[]).map((c) => c.name);
  assert.ok(["ref", "from_lot_id", "closed_at"].every((c) => cols.includes(c)));
  assert.ok(recordShipped(db, { ref: "5:5", vendorSku: "OVS-S-1688-1", qty: 1 }, null, NOW).ok);
  const again = recordShipped(db, { ref: "5:5", vendorSku: "OVS-S-1688-1", qty: 1 }, null, NOW);
  assert.ok(again.ok && !again.value.inserted, "유일 색인이 걸렸다");
});

test("재고 키 — 옵션 키·묶음을 떼고 상품 단위, 등록 장부 키와 같다", () => {
  assert.equal(stockKeyOf("OVS-S-1688-123-01@2"), "OVS-S-1688-123");
  assert.equal(stockKeyOf("OVS-S-1688-123-01"), "OVS-S-1688-123");
  assert.equal(stockKeyOf("OVS-S-Taobao-9@3"), "OVS-S-taobao-9");
  assert.equal(stockKeyOf("OVS-P-1688-123"), null);
  const listing = { coupang_product_id: "1", name: "x", sourcingMode: "overseas_stock" as const, sourcePlatform: "1688", sourceItemId: "123" };
  assert.equal(listingStockKey(listing), stockKeyOf("OVS-S-1688-123-01@2"));
});

test("여러 품목 박스 — (박스, 옵션ID) 가 맞는 품목만 고르고 그 품목의 코드·수량을 쓴다", () => {
  const sheet = {
    shipmentBoxId: 70,
    orderItems: [
      { vendorItemId: 1, externalVendorSkuCode: "DOMEGGOOK-5", shippingCount: 1 },
      { vendorItemId: 2, externalVendorSkuCode: "OVS-S-1688-9@3", shippingCount: 2 },
    ],
  };
  const hit = sheetItemOf([sheet], 70, 2);
  assert.equal(hit?.item.externalVendorSkuCode, "OVS-S-1688-9@3");
  assert.equal(overseasTaskOf(hit!.sheet, [], hit!.item)?.qty, 6, "2건 × 3개 묶음");
  assert.equal(sheetItemOf([sheet], 70, 3), null, "없는 옵션ID 는 첫 품목으로 바꿔 치지 않는다");
  assert.equal(sheetItemOf([sheet], 71, 2), null);
});

test("입고로 발주 닫기 — 이미 닫힌 발주면 되돌리고 입고 줄도 남기지 않는다", () => {
  const db = fresh();
  const o = addStockLot(db, { vendorSku: "OVS-S-1688-1", kind: "ordered", qty: 5 }, null, NOW);
  assert.ok(o.ok);
  db.prepare("UPDATE stock_lot SET closed_at = 'x' WHERE id = ?").run(o.value.lot.id);
  const r = addStockLot(db, { vendorSku: "OVS-S-1688-1", kind: "received", qty: 5, fromLotId: o.value.lot.id }, null, NOW);
  assert.equal(r.ok, false);
  assert.equal(readLots(db).filter((l) => l.kind === "received").length, 0);
});

test("30일 주문 수 — 품목 줄이 아니라 주문번호로 센다", () => {
  const lines = [
    { orderId: "A", ref: "1:1", orderDate: "2026-10-01", qty: 1, salesPrice: 1000, status: "INSTRUCT", vendorSku: "DOMEGGOOK-1" },
    { orderId: "A", ref: "1:2", orderDate: "2026-10-01", qty: 1, salesPrice: 2000, status: "INSTRUCT", vendorSku: "DOMEGGOOK-2" },
  ];
  const s = buildModeSummaries({ listings: [], orderLines: lines, ordersReason: null, ordersAsOf: "x", invoice: [], invoiceReason: null, proxyProgress: new Map(), stockRows: [], domesticAlerts: 0, watchReason: null, now: NOW });
  assert.deepEqual([s[0]!.orders30d, s[0]!.sales30d], [1, 3000]);
});
