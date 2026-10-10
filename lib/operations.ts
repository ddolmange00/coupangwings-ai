import type { DatabaseSync } from "node:sqlite";
import type { InvoiceRow } from "../ui/src/lib/api/contract/orders.ts";
import { DEFAULT_OUTBOUND_DAYS } from "../ui/src/lib/api/contract/overseas.ts";
import {
  MODE_LABEL,
  modeOfListing,
  modeOfVendorSku,
  stockKeyOf,
  type ModeSummary,
  type ProxyStage,
  type ProxyTaskRow,
  type ProxyTaskUpdateReq,
  type SourcingMode,
  type StockLot,
  type StockLotKind,
  type StockLotReq,
  type StockRow,
  type StockSettingReq,
} from "../ui/src/lib/api/contract/operations.ts";

/**
 * 매입 방식별 운영(대표님 2026-10-10 "이 방식들로 자유롭게 운영 가능하게") — 순수 계산 + sourcing.db 기록.
 *
 *   해외 구매대행: 쿠팡 주문 아이템마다 사람이 해외에서 사서 배대지로 보내는 진행(proxy_task).
 *   해외 사입:     재고 장부(stock_lot) — 발주(ordered) · 입고(received) · 출고(shipped, 송장 등록 때 자동) · 조정(adjust).
 *   홈 요약:       방식별 상품 수 · 30일 주문 · 할 일 · 경고.
 *
 * 🔴 구매·결제는 자동화하지 않는다 — 이 모듈은 사람이 한 일을 적고 센다.
 * 🔴 재고는 쿠팡 이력으로 세지 않는다. 발주서 조회(lib/coupangOps.ts fetchOrders)는 상태별·최대 31일 창이고(공식 명세),
 *    운영 원장(ops_order_line)도 그 창을 날마다 쌓은 것이라 시작 전 출고를 모른다. 그래서 재고 = 이 앱 장부이고,
 *    쿠팡 기록은 하루 판매(dailySales)와 "앱 밖에서 출고된 주문" 대조 사유에만 쓴다.
 * 🔴 표는 이 모듈에서만 만든다(ensureOperationsSchema). GET 은 읽기 전용 DB 로 열고 표가 없으면 "기록 없음"으로 읽는다.
 */

const DAY_MS = 86_400_000;

// --- 표 -------------------------------------------------------------------

function columnsOf(db: DatabaseSync, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as unknown as { name: string }[]).map((c) => c.name));
}

export function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

/** 쓰기 라우트만 부른다. 있는 표·열은 건너뛴다(추가만). */
export function ensureOperationsSchema(db: DatabaseSync): void {
  db.exec(`
    -- 해외 구매대행 진행 — 쿠팡 주문 아이템 1개당 1행. 키 = shipmentBoxId:vendorItemId
    CREATE TABLE IF NOT EXISTS proxy_task (
      task_key TEXT PRIMARY KEY,
      stage TEXT NOT NULL,
      overseas_order_no TEXT,
      forwarder_tracking TEXT,
      paid_krw INTEGER,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );

    -- 사입 재고 장부. vendor_sku = 재고 키(OVS-S-{플랫폼}-{상품ID}, 묶음 @N 뗀 값)
    CREATE TABLE IF NOT EXISTS stock_lot (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_sku TEXT NOT NULL,
      -- ordered · received · shipped · adjust
      kind TEXT NOT NULL,
      qty INTEGER NOT NULL,
      -- 개당 원가(원, 관부가세·운송 포함) — ordered·received 만
      unit_cost INTEGER,
      note TEXT,
      at TEXT NOT NULL,
      created_by TEXT,
      -- received 가 받은 발주(ordered)의 id
      from_lot_id INTEGER,
      -- ordered 가 입고로 닫힌 시각
      closed_at TEXT,
      -- shipped 의 쿠팡 주문 아이템 키 — 같은 주문을 두 번 빼지 않는다(아래 유일 색인)
      ref TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_stock_lot_sku ON stock_lot(vendor_sku);

    -- 사입 상품별 설정 — 다시 주문할 수량 기준
    CREATE TABLE IF NOT EXISTS stock_setting (
      vendor_sku TEXT PRIMARY KEY,
      reorder_at INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
  `);
  // 나중에 열이 늘면 여기에 add(...) — 있는 열은 건너뛴다
  const add = (table: string, name: string, declaration: string) => {
    if (!columnsOf(db, table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
  };
  add("stock_lot", "from_lot_id", "INTEGER");
  add("stock_lot", "closed_at", "TEXT");
  add("stock_lot", "ref", "TEXT");
  // 열을 보장한 **뒤에** 색인 — 열 없는 옛 표에서 색인부터 만들면 "no such column" 으로 깨진다
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_lot_shipped_ref ON stock_lot(ref) WHERE kind = 'shipped'");
}

// --- 입력 검사 ------------------------------------------------------------

type Check<T> = { ok: true; value: T } | { ok: false; reason: string };

const CONTROL = /\p{Cc}/u;

function cleanText(raw: unknown, label: string, max: number): Check<string | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, reason: `${label}은(는) 글자로 보내야 합니다` };
  const v = raw.trim();
  if (!v) return { ok: true, value: null };
  if (CONTROL.test(v)) return { ok: false, reason: `${label}에 제어문자가 있습니다` };
  if ([...v].length > max) return { ok: false, reason: `${label}은(는) ${max}자 이하여야 합니다` };
  return { ok: true, value: v };
}

function intIn(raw: unknown, label: string, min: number, max: number): Check<number> {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(n)) return { ok: false, reason: `${label}은(는) 정수여야 합니다` };
  if (n < min || n > max) return { ok: false, reason: `${label}은(는) ${min.toLocaleString("ko-KR")}~${max.toLocaleString("ko-KR")} 사이여야 합니다` };
  return { ok: true, value: n };
}

const PROXY_STAGES: readonly ProxyStage[] = ["todo", "bought", "warehouse", "shipped", "canceled"];
export const PROXY_KEY = /^\d{1,20}:\d{1,20}$/;

/** 쿠팡 주문 아이템 키 — 옵션ID 가 없으면 null(키를 지어내지 않는다: "123:null" 금지) */
export function proxyKeyOf(shipmentBoxId: number | null | undefined, vendorItemId: number | null | undefined): string | null {
  if (shipmentBoxId == null || vendorItemId == null || !Number.isFinite(shipmentBoxId) || !Number.isFinite(vendorItemId)) return null;
  if (shipmentBoxId <= 0 || vendorItemId <= 0) return null;
  return `${shipmentBoxId}:${vendorItemId}`;
}

// --- 해외 구매대행 진행 ----------------------------------------------------

export interface ProxyProgress {
  key: string;
  stage: ProxyStage;
  overseasOrderNo: string | null;
  forwarderTracking: string | null;
  paidKrw: number | null;
  updatedAt: string;
  updatedBy: string | null;
}

interface ProxyRaw {
  task_key: string;
  stage: string;
  overseas_order_no: string | null;
  forwarder_tracking: string | null;
  paid_krw: number | null;
  updated_at: string;
  updated_by: string | null;
}

const toProgress = (r: ProxyRaw): ProxyProgress => ({
  key: r.task_key,
  stage: (PROXY_STAGES as readonly string[]).includes(r.stage) ? (r.stage as ProxyStage) : "todo",
  overseasOrderNo: r.overseas_order_no,
  forwarderTracking: r.forwarder_tracking,
  paidKrw: r.paid_krw,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

/** 표가 없으면(아직 한 번도 안 적음) 빈 Map */
export function readProxyProgress(db: DatabaseSync): Map<string, ProxyProgress> {
  if (!tableExists(db, "proxy_task")) return new Map();
  const rows = db.prepare("SELECT task_key, stage, overseas_order_no, forwarder_tracking, paid_krw, updated_at, updated_by FROM proxy_task").all() as unknown as ProxyRaw[];
  return new Map(rows.map((r) => [r.task_key, toProgress(r)]));
}

/**
 * 진행 기록 — 보내지 않은 칸(undefined)은 그대로 두고, null 은 지운다.
 * 🔴 통관 정보(이름·부호·전화)는 받지도 적지도 않는다.
 */
export function saveProxyProgress(db: DatabaseSync, raw: unknown, worker: string | null, now = new Date()): Check<ProxyProgress> {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "JSON 본문이 필요합니다" };
  const req = raw as Partial<Record<keyof ProxyTaskUpdateReq, unknown>>;
  const key = typeof req.key === "string" ? req.key.trim() : "";
  if (!PROXY_KEY.test(key)) return { ok: false, reason: "key 는 shipmentBoxId:vendorItemId(숫자:숫자)여야 합니다" };
  if (!(PROXY_STAGES as readonly unknown[]).includes(req.stage)) return { ok: false, reason: `stage 는 ${PROXY_STAGES.join(" · ")} 중 하나여야 합니다` };
  const orderNo = cleanText(req.overseasOrderNo, "해외 주문번호", 80);
  if (!orderNo.ok) return orderNo;
  const tracking = cleanText(req.forwarderTracking, "배대지 송장", 60);
  if (!tracking.ok) return tracking;
  let paid: number | null | undefined;
  if (req.paidKrw === undefined) paid = undefined;
  else if (req.paidKrw === null || req.paidKrw === "") paid = null;
  else {
    const p = intIn(req.paidKrw, "실결제액(원)", 0, 100_000_000);
    if (!p.ok) return p;
    paid = p.value;
  }
  const before = readProxyProgress(db).get(key);
  const next: ProxyProgress = {
    key,
    stage: req.stage as ProxyStage,
    overseasOrderNo: req.overseasOrderNo === undefined ? (before?.overseasOrderNo ?? null) : orderNo.value,
    forwarderTracking: req.forwarderTracking === undefined ? (before?.forwarderTracking ?? null) : tracking.value,
    paidKrw: paid === undefined ? (before?.paidKrw ?? null) : paid,
    updatedAt: now.toISOString(),
    updatedBy: worker,
  };
  db.prepare(
    `INSERT INTO proxy_task(task_key, stage, overseas_order_no, forwarder_tracking, paid_krw, updated_at, updated_by)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(task_key) DO UPDATE SET stage=excluded.stage, overseas_order_no=excluded.overseas_order_no,
       forwarder_tracking=excluded.forwarder_tracking, paid_krw=excluded.paid_krw, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
  ).run(next.key, next.stage, next.overseasOrderNo, next.forwarderTracking, next.paidKrw, next.updatedAt, next.updatedBy);
  return { ok: true, value: next };
}

/** 출고 기한(일) — 등록 장부에 출고 소요일이 없어 기본값(가정)을 쓴다 */
export const PROXY_DEADLINE_DAYS = DEFAULT_OUTBOUND_DAYS.overseas_proxy;
/** 기한 며칠 전부터 "임박" */
export const PROXY_SOON_DAYS = 3;

export function ageDaysOf(orderedAt: string | null, now: Date): number | null {
  if (!orderedAt) return null;
  const t = Date.parse(orderedAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

export function dueOf(stage: ProxyStage, ageDays: number, deadline = PROXY_DEADLINE_DAYS): ProxyTaskRow["due"] {
  if (stage === "shipped" || stage === "canceled") return "ok";
  if (ageDays >= deadline) return "over";
  if (ageDays >= deadline - PROXY_SOON_DAYS) return "soon";
  return "ok";
}

const STAGE_ORDER: Record<ProxyStage, number> = { todo: 0, bought: 1, warehouse: 2, shipped: 3, canceled: 4 };
const DUE_ORDER = { over: 0, soon: 1, ok: 2 } as const;

/**
 * 송장 대기 주문(invoiceRows) 중 구매대행 → 할 일 행. 진행 기록을 붙이고, 키를 못 만드는 주문은 skipped 에 사유로.
 * 정렬: 기한 지남 → 임박 → 여유, 같은 묶음 안에서는 오래된 주문 먼저.
 */
export function buildProxyTasks(
  rows: readonly InvoiceRow[],
  progress: ReadonlyMap<string, ProxyProgress>,
  now = new Date(),
): { rows: ProxyTaskRow[]; counts: Record<ProxyStage, number>; skipped: string[] } {
  const out: ProxyTaskRow[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    const t = r.overseasTask;
    if (!t || t.mode !== "overseas_proxy") continue;
    const key = proxyKeyOf(r.shipmentBoxId, r.vendorItemId);
    if (!key) {
      skipped.push(`주문 ${r.orderId ?? "—"} · ${r.productName} — 발주서에 옵션ID(vendorItemId)가 없어 진행을 기록할 수 없습니다. 쿠팡 Wing 에서 확인하십시오`);
      continue;
    }
    const saved = progress.get(key);
    const stage = saved?.stage ?? "todo";
    const age = ageDaysOf(r.orderedAt, now);
    const ageDays = age ?? 0;
    const due = age === null ? "ok" : dueOf(stage, ageDays);
    const warnings: string[] = [];
    if (age === null) warnings.push("발주서에 주문 시각이 없어 출고 기한을 셀 수 없습니다");
    else if (due === "over") warnings.push(`주문 ${ageDays}일째 — 출고 기한(${PROXY_DEADLINE_DAYS}일, 기본 출고 소요일 가정)을 넘겼습니다. 늦으면 판매자 점수가 깎입니다`);
    else if (due === "soon") warnings.push(`주문 ${ageDays}일째 — 출고 기한(${PROXY_DEADLINE_DAYS}일, 기본 출고 소요일 가정)까지 ${PROXY_DEADLINE_DAYS - ageDays}일 남았습니다`);
    warnings.push(...t.warnings);
    out.push({
      key,
      shipmentBoxId: r.shipmentBoxId,
      vendorItemId: r.vendorItemId!,
      orderId: r.orderId != null ? String(r.orderId) : "",
      orderedAt: r.orderedAt ?? "",
      productName: r.productName,
      platform: t.platform,
      itemId: t.itemId,
      url: t.url,
      urlNote: t.urlNote,
      optionLabel: t.optionLabel,
      qty: t.qty,
      qtyNote: t.qtyNote,
      customs: t.customs,
      stage,
      overseasOrderNo: saved?.overseasOrderNo ?? null,
      forwarderTracking: saved?.forwarderTracking ?? null,
      paidKrw: saved?.paidKrw ?? null,
      ageDays,
      deadlineDays: PROXY_DEADLINE_DAYS,
      due,
      warnings,
      updatedAt: saved?.updatedAt ?? null,
      updatedBy: saved?.updatedBy ?? null,
    });
  }
  out.sort((a, b) => DUE_ORDER[a.due] - DUE_ORDER[b.due] || STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || b.ageDays - a.ageDays);
  const counts: Record<ProxyStage, number> = { todo: 0, bought: 0, warehouse: 0, shipped: 0, canceled: 0 };
  for (const r of out) counts[r.stage] += 1;
  return { rows: out, counts, skipped };
}

// --- 사입 재고 장부 ---------------------------------------------------------

interface LotRaw {
  id: number;
  vendor_sku: string;
  kind: string;
  qty: number;
  unit_cost: number | null;
  note: string | null;
  at: string;
  created_by: string | null;
  from_lot_id: number | null;
  closed_at: string | null;
  ref: string | null;
}

const LOT_KINDS: readonly StockLotKind[] = ["ordered", "received", "shipped", "adjust"];

const toLot = (r: LotRaw): StockLot => ({
  id: r.id,
  vendorSku: r.vendor_sku,
  kind: (LOT_KINDS as readonly string[]).includes(r.kind) ? (r.kind as StockLotKind) : "adjust",
  qty: r.qty,
  unitCost: r.unit_cost,
  note: r.note,
  at: r.at,
  by: r.created_by,
  fromLotId: r.from_lot_id,
  closedAt: r.closed_at,
  ref: r.ref,
});

const LOT_COLS = "id, vendor_sku, kind, qty, unit_cost, note, at, created_by, from_lot_id, closed_at, ref";

/** 새것부터. 표가 없으면 [] */
export function readLots(db: DatabaseSync): StockLot[] {
  if (!tableExists(db, "stock_lot")) return [];
  // 읽기 전용으로 연 옛 표(열 추가 전)도 읽히게 — 없는 열은 NULL 로
  const have = columnsOf(db, "stock_lot");
  const cols = LOT_COLS.split(", ").map((c) => (have.has(c) ? c : `NULL AS ${c}`)).join(", ");
  return (db.prepare(`SELECT ${cols} FROM stock_lot ORDER BY at DESC, id DESC`).all() as unknown as LotRaw[]).map(toLot);
}

export function readStockSettings(db: DatabaseSync): Map<string, number> {
  if (!tableExists(db, "stock_setting")) return new Map();
  const rows = db.prepare("SELECT vendor_sku, reorder_at FROM stock_setting").all() as unknown as { vendor_sku: string; reorder_at: number }[];
  return new Map(rows.map((r) => [r.vendor_sku, r.reorder_at]));
}

function lotById(db: DatabaseSync, id: number): StockLot | null {
  const r = db.prepare(`SELECT ${LOT_COLS} FROM stock_lot WHERE id = ?`).get(id) as unknown as LotRaw | undefined;
  return r ? toLot(r) : null;
}

const QTY_MAX = 100_000;

/**
 * 사람이 적는 재고 기록 — 발주(ordered) · 입고(received, fromLotId 면 그 발주를 닫는다) · 조정(adjust, ±).
 * 🔴 출고(shipped)는 여기서 못 적는다 — 송장 등록이 recordShipped 로 적는다.
 */
export function addStockLot(db: DatabaseSync, raw: unknown, worker: string | null, now = new Date()): Check<{ lot: StockLot; done: string }> {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "JSON 본문이 필요합니다" };
  const req = raw as Partial<Record<keyof StockLotReq, unknown>>;
  const sku = stockKeyOf(typeof req.vendorSku === "string" ? req.vendorSku : null);
  if (!sku) return { ok: false, reason: "사입 판매자 상품코드(OVS-S-{플랫폼}-{상품ID})가 아닙니다" };
  if (req.kind === "shipped") return { ok: false, reason: "출고는 이 앱에서 송장을 등록할 때 자동으로 적힙니다 — 앱 밖에서 보냈으면 '조정'으로 빼십시오" };
  if (req.kind !== "ordered" && req.kind !== "received" && req.kind !== "adjust") return { ok: false, reason: "kind 는 ordered · received · adjust 중 하나여야 합니다" };
  const kind = req.kind;
  let qty: number;
  if (kind === "adjust") {
    const q = intIn(req.qty, "조정 수량", -QTY_MAX, QTY_MAX);
    if (!q.ok) return q;
    if (q.value === 0) return { ok: false, reason: "조정 수량은 0 이 아니어야 합니다(빼려면 음수)" };
    qty = q.value;
  } else {
    const q = intIn(req.qty, "수량", 1, QTY_MAX);
    if (!q.ok) return q;
    qty = q.value;
  }
  let unitCost: number | null = null;
  if (req.unitCost !== undefined && req.unitCost !== null && req.unitCost !== "") {
    if (kind === "adjust") return { ok: false, reason: "조정에는 원가를 적지 않습니다" };
    const c = intIn(req.unitCost, "개당 원가(원)", 0, 10_000_000);
    if (!c.ok) return c;
    unitCost = c.value;
  }
  const note = cleanText(req.note, "메모", 200);
  if (!note.ok) return note;
  if (kind === "adjust" && !note.value) return { ok: false, reason: "조정은 사유를 메모에 적어야 합니다(분실·불량·실사 등)" };

  const at = now.toISOString();
  let fromLotId: number | null = null;
  let noteText = note.value;
  if (req.fromLotId !== undefined && req.fromLotId !== null) {
    if (kind !== "received") return { ok: false, reason: "fromLotId 는 입고(received)에만 씁니다" };
    const id = intIn(req.fromLotId, "발주 기록 번호", 1, Number.MAX_SAFE_INTEGER);
    if (!id.ok) return id;
    const from = lotById(db, id.value);
    if (!from || from.kind !== "ordered") return { ok: false, reason: `발주 기록 ${id.value} 이 없습니다` };
    if (from.vendorSku !== sku) return { ok: false, reason: `발주 기록 ${id.value} 은 다른 상품(${from.vendorSku})입니다` };
    if (from.closedAt) return { ok: false, reason: `발주 기록 ${id.value} 은 이미 입고로 닫혔습니다(${from.closedAt.slice(0, 10)})` };
    fromLotId = from.id;
    if (unitCost === null) unitCost = from.unitCost;
    if (qty !== from.qty) noteText = [`발주 ${from.qty}개 중 ${qty}개 입고`, noteText].filter(Boolean).join(" · ");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    // 발주 닫기를 먼저 — 같은 발주를 두 사람이 동시에 받으면 한 쪽만 닫힌다(changes 1). 아니면 되돌린다
    if (fromLotId !== null) {
      const closed = db.prepare("UPDATE stock_lot SET closed_at = ? WHERE id = ? AND kind = 'ordered' AND closed_at IS NULL").run(at, fromLotId);
      if (Number(closed.changes) !== 1) {
        db.exec("ROLLBACK");
        return { ok: false, reason: `발주 기록 ${fromLotId} 은 방금 다른 곳에서 입고로 닫혔습니다 — 새로고침하십시오` };
      }
    }
    const id = Number(
      db
        .prepare("INSERT INTO stock_lot(vendor_sku, kind, qty, unit_cost, note, at, created_by, from_lot_id) VALUES(?,?,?,?,?,?,?,?)")
        .run(sku, kind, qty, unitCost, noteText, at, worker, fromLotId).lastInsertRowid,
    );
    db.exec("COMMIT");
    const lot = lotById(db, id)!;
    const done =
      kind === "ordered"
        ? `해외 발주 ${qty}개를 적었습니다 — 오는 중으로 잡힙니다`
        : kind === "received"
          ? `입고 ${qty}개를 적었습니다${fromLotId !== null ? ` — 발주 기록 ${fromLotId} 을 닫았습니다` : ""}`
          : `재고를 ${qty > 0 ? `${qty}개 늘렸습니다` : `${-qty}개 줄였습니다`}`;
    return { ok: true, value: { lot, done } };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function setReorderAt(db: DatabaseSync, raw: unknown, worker: string | null, now = new Date()): Check<{ vendorSku: string; reorderAt: number }> {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "JSON 본문이 필요합니다" };
  const req = raw as Partial<Record<keyof StockSettingReq, unknown>>;
  const sku = stockKeyOf(typeof req.vendorSku === "string" ? req.vendorSku : null);
  if (!sku) return { ok: false, reason: "사입 판매자 상품코드(OVS-S-{플랫폼}-{상품ID})가 아닙니다" };
  const n = intIn(req.reorderAt, "다시 주문할 수량", 0, QTY_MAX);
  if (!n.ok) return n;
  db.prepare(
    `INSERT INTO stock_setting(vendor_sku, reorder_at, updated_at, updated_by) VALUES(?,?,?,?)
     ON CONFLICT(vendor_sku) DO UPDATE SET reorder_at=excluded.reorder_at, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
  ).run(sku, n.value, now.toISOString(), worker);
  return { ok: true, value: { vendorSku: sku, reorderAt: n.value } };
}

/**
 * 송장 등록 성공 뒤 출고 한 줄 — ref(shipmentBoxId:vendorItemId)가 같으면 다시 적지 않는다(재시도·두 번 누름).
 * @returns inserted false = 이미 적힌 주문
 */
export function recordShipped(
  db: DatabaseSync,
  entry: { ref: string; vendorSku: string; qty: number; note?: string | null },
  worker: string | null,
  now = new Date(),
): Check<{ inserted: boolean; vendorSku: string }> {
  const sku = stockKeyOf(entry.vendorSku);
  if (!sku) return { ok: false, reason: `사입 상품코드가 아닙니다 — ${entry.vendorSku}` };
  if (!PROXY_KEY.test(entry.ref)) return { ok: false, reason: `주문 아이템 키가 이상합니다 — ${entry.ref}` };
  if (!Number.isInteger(entry.qty) || entry.qty < 1) return { ok: false, reason: `출고 수량이 이상합니다 — ${entry.qty}` };
  const r = db
    .prepare("INSERT OR IGNORE INTO stock_lot(vendor_sku, kind, qty, note, at, created_by, ref) VALUES(?, 'shipped', ?, ?, ?, ?, ?)")
    .run(sku, entry.qty, entry.note ?? null, now.toISOString(), worker, entry.ref);
  return { ok: true, value: { inserted: Number(r.changes) > 0, vendorSku: sku } };
}

// --- 운영 원장(쿠팡 주문 적재) 읽기 --------------------------------------------

export interface OrderLine {
  /** 쿠팡 주문번호 — 30일 주문 수는 이것으로 센다(품목 줄이 아니라) */
  orderId: string;
  ref: string;
  orderDate: string | null;
  qty: number;
  salesPrice: number | null;
  status: string | null;
  vendorSku: string | null;
}

/** 운영 원장의 마지막 주문 적재 성공 시각 — 원장이 없거나 성공이 없으면 null */
export function lastOrdersOkAt(db: DatabaseSync): string | null {
  if (!tableExists(db, "ops_snapshot_run") || !columnsOf(db, "ops_snapshot_run").has("orders_ok")) return null;
  const r = db.prepare("SELECT started_at FROM ops_snapshot_run WHERE orders_ok = 1 ORDER BY run_id DESC LIMIT 1").get() as { started_at: string } | undefined;
  return r?.started_at ?? null;
}

/** sinceDate(YYYY-MM-DD) 이후 주문 품목 — 판매자 상품코드는 행 원문(raw = orderItems[i])에서 */
export function readOrderLines(db: DatabaseSync, sinceDate: string): OrderLine[] {
  if (!tableExists(db, "ops_order_line")) return [];
  const rows = db
    .prepare(
      `SELECT order_id, shipment_box_id, vendor_item_id, order_date, quantity, sales_price, status,
              json_extract(raw, '$.externalVendorSkuCode') AS sku
       FROM ops_order_line WHERE order_date >= ?`,
    )
    .all(sinceDate) as unknown as { order_id: string; shipment_box_id: string; vendor_item_id: string | null; order_date: string | null; quantity: number | null; sales_price: number | null; status: string | null; sku: unknown }[];
  return rows.map((r) => ({
    orderId: r.order_id,
    ref: `${r.shipment_box_id}:${r.vendor_item_id ?? ""}`,
    orderDate: r.order_date,
    qty: r.quantity ?? 1,
    salesPrice: r.sales_price,
    status: r.status,
    vendorSku: typeof r.sku === "string" && r.sku.trim() ? r.sku.trim() : null,
  }));
}

export const ymd = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
export const daysBefore = (now: Date, days: number) => ymd(new Date(now.getTime() - days * DAY_MS));

/** 쿠팡에서 출고된 상태(송장 등록 뒤) — 공식 발주서 상태 코드(lib/coupangOps.ts ORDER_STATUS) */
const SHIPPED_STATUS = new Set(["DEPARTURE", "DELIVERING", "FINAL_DELIVERY"]);

// --- 사입 재고 행 ------------------------------------------------------------

type ListingLike = {
  coupang_product_id: string;
  name: string;
  sourcingMode?: SourcingMode | null;
  sourcePlatform?: string;
  sourceItemId?: string;
  unitsPerSale?: number;
};

/** 등록 장부 한 줄의 재고 키 — 등록(create)이 넣는 코드와 같은 모양 */
export function listingStockKey(l: ListingLike): string | null {
  if (modeOfListing(l) !== "overseas_stock" || !l.sourcePlatform || !l.sourceItemId) return null;
  return stockKeyOf(`OVS-S-${l.sourcePlatform}-${l.sourceItemId}`);
}

/** 주문 1건이 재고에서 빼는 개수 — 코드의 @N, 없으면 장부의 한 건 개수, 그것도 없으면 1 */
export function unitsOfOrder(vendorSku: string, listing: ListingLike | undefined): number {
  const m = /@(\d+)$/.exec(vendorSku);
  if (m) return Number(m[1]);
  return listing?.unitsPerSale && listing.unitsPerSale > 0 ? listing.unitsPerSale : 1;
}

export interface StockInputs {
  listings: readonly ListingLike[];
  lots: readonly StockLot[];
  settings: ReadonlyMap<string, number>;
  /** 운영 원장 최근 30일 주문 품목. 원장을 못 쓰면 null(하루 판매 모름 — 사유는 응답 머리에) */
  orderLines: readonly OrderLine[] | null;
}

export const SALES_WINDOW_DAYS = 30;

export function buildStockRows(input: StockInputs): StockRow[] {
  const byKey = new Map<string, ListingLike>();
  for (const l of input.listings) {
    const k = listingStockKey(l);
    if (k && !byKey.has(k)) byKey.set(k, l);
  }
  const keys = new Set<string>([...byKey.keys(), ...input.lots.map((l) => l.vendorSku)]);
  const shippedRefs = new Set(input.lots.filter((l) => l.kind === "shipped" && l.ref).map((l) => l.ref!));

  const rows: StockRow[] = [];
  for (const sku of keys) {
    const listing = byKey.get(sku);
    const lots = input.lots.filter((l) => l.vendorSku === sku);
    const reasons: string[] = [];
    const moving = lots.filter((l) => l.kind !== "ordered");
    let onHand: number | null = null;
    if (moving.length) {
      onHand = 0;
      for (const l of moving) onHand += l.kind === "shipped" ? -l.qty : l.qty;
    } else reasons.push("재고 기록이 없습니다 — 받은 물건을 '입고'로 적으면 재고가 잡힙니다");
    if (onHand !== null && onHand < 0) reasons.push(`출고가 입고보다 ${-onHand}개 많습니다 — 입고 기록이 빠졌거나 실제 수량을 '조정'으로 맞춰야 합니다`);
    const inbound = lots.filter((l) => l.kind === "ordered" && !l.closedAt).reduce((n, l) => n + l.qty, 0);

    const received = lots.filter((l) => l.kind === "received");
    const costed = received.filter((l) => l.unitCost !== null);
    const costQty = costed.reduce((n, l) => n + l.qty, 0);
    const unitCost = costQty > 0 ? Math.round(costed.reduce((n, l) => n + l.qty * l.unitCost!, 0) / costQty) : null;
    if (received.length > costed.length) reasons.push(`입고 ${received.length - costed.length}건에 개당 원가가 없어 ${costed.length ? "원가 평균에서 뺐습니다" : "묶인 돈을 계산하지 못했습니다"}`);
    const capital = onHand === null ? null : onHand <= 0 ? 0 : unitCost === null ? null : Math.round(onHand * unitCost);

    let dailySales: number | null = null;
    if (input.orderLines) {
      let units = 0;
      for (const o of input.orderLines) {
        if (!o.vendorSku || stockKeyOf(o.vendorSku) !== sku) continue;
        units += o.qty * unitsOfOrder(o.vendorSku, listing);
      }
      dailySales = Math.round((units / SALES_WINDOW_DAYS) * 100) / 100;
      // 대조 — 쿠팡에서 출고됐는데 이 앱 장부에 출고가 없는 주문(앱 밖에서 송장 등록). 장부 시작 이후만 본다
      // 장부 시작일 — 원장 order_date(한국 날짜)와 같은 기준으로 KST 날짜
      const ledgerStart = lots.length ? ymd(new Date(lots.reduce((a, l) => (l.at < a ? l.at : a), lots[0]!.at))) : null;
      if (ledgerStart) {
        let missing = 0;
        let missingUnits = 0;
        for (const o of input.orderLines) {
          if (!o.vendorSku || stockKeyOf(o.vendorSku) !== sku || !o.status || !SHIPPED_STATUS.has(o.status)) continue;
          if (!o.orderDate || o.orderDate < ledgerStart || shippedRefs.has(o.ref)) continue;
          missing += 1;
          missingUnits += o.qty * unitsOfOrder(o.vendorSku, listing);
        }
        if (missing) reasons.push(`쿠팡 기록상 출고된 주문 ${missing}건(${missingUnits}개)이 이 앱 출고 기록에 없습니다 — 쿠팡 Wing 에서 송장을 올렸으면 '조정'으로 빼십시오`);
      }
    }
    const daysLeft = onHand !== null && dailySales !== null && dailySales > 0 ? Math.floor(Math.max(0, onHand) / dailySales) : null;
    const set = input.settings.get(sku);
    const reorderAt = set ?? 0;
    const status: StockRow["status"] = onHand === null ? "unknown" : onHand <= 0 ? "out" : set !== undefined && onHand <= reorderAt ? "low" : "ok";
    const platform = listing?.sourcePlatform?.toLowerCase() ?? /^OVS-S-([a-z0-9]+)-/i.exec(sku)?.[1] ?? "";
    rows.push({
      vendorSku: sku,
      name: listing?.name ?? `${platform} 상품 ${sku.replace(/^OVS-S-[a-z0-9]+-/i, "")}`,
      platform,
      coupangProductId: listing?.coupang_product_id ?? null,
      onHand,
      inbound,
      dailySales,
      daysLeft,
      reorderAt,
      reorderAtSet: set !== undefined,
      unitCost,
      capital,
      status,
      reason: reasons.length ? reasons.join(" · ") : null,
    });
  }
  const order = { out: 0, low: 1, unknown: 2, ok: 3 } as const;
  return rows.sort((a, b) => order[a.status] - order[b.status] || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.name.localeCompare(b.name, "ko"));
}

// --- 홈 요약 ----------------------------------------------------------------

export interface SummaryInputs {
  listings: readonly ListingLike[];
  /** 최근 30일 주문 품목(운영 원장). 모르면 null + ordersReason */
  orderLines: readonly OrderLine[] | null;
  ordersReason: string | null;
  ordersAsOf: string | null;
  /** 송장 대기(상품준비중) 주문. 모르면 null + invoiceReason */
  invoice: readonly InvoiceRow[] | null;
  invoiceReason: string | null;
  proxyProgress: ReadonlyMap<string, ProxyProgress>;
  stockRows: readonly StockRow[];
  /** 국내 위탁 경보(감시 — 품절·가격 인상, 미해결). 모르면 null + watchReason */
  domesticAlerts: number | null;
  watchReason: string | null;
  now: Date;
}

const MODES: readonly SourcingMode[] = ["domestic", "overseas_proxy", "overseas_stock"];

export function buildModeSummaries(input: SummaryInputs): ModeSummary[] {
  const tasks = input.invoice ? buildProxyTasks(input.invoice, input.proxyProgress, input.now).rows : null;
  return MODES.map((mode) => {
    const reasons: string[] = [];
    const listed = input.listings.filter((l) => modeOfListing(l) === mode).length;
    let orders30d: number | null = null;
    let sales30d: number | null = null;
    if (input.orderLines) {
      const mine = input.orderLines.filter((o) => modeOfVendorSku(o.vendorSku) === mode);
      orders30d = new Set(mine.map((o) => o.orderId)).size;
      sales30d = mine.reduce((n, o) => n + (o.salesPrice ?? 0) * o.qty, 0);
      if (mine.some((o) => o.salesPrice === null)) reasons.push("판매가가 없는 주문은 매출에서 뺐습니다");
    } else if (input.ordersReason) reasons.push(input.ordersReason);

    let todo: number | null = null;
    let alerts: number | null = null;
    const inv = input.invoice;
    if (mode === "domestic") {
      todo = inv ? inv.filter((r) => modeOfVendorSku(r.vendorSku) === "domestic").length : null;
      alerts = input.domesticAlerts;
      if (alerts === null && input.watchReason) reasons.push(input.watchReason);
    } else if (mode === "overseas_proxy") {
      todo = tasks ? tasks.filter((t) => t.stage === "todo" || t.stage === "bought").length : null;
      alerts = tasks ? tasks.filter((t) => t.due !== "ok").length : null;
    } else {
      todo = inv ? inv.filter((r) => modeOfVendorSku(r.vendorSku) === "overseas_stock").length : null;
      alerts = input.stockRows.filter((r) => r.status === "low" || r.status === "out").length;
    }
    if (inv === null && input.invoiceReason) reasons.push(`할 일 — ${input.invoiceReason}`);
    return {
      mode,
      listed,
      orders30d,
      sales30d,
      ordersAsOf: input.orderLines ? input.ordersAsOf : null,
      todo,
      alerts,
      reason: reasons.length ? `${MODE_LABEL[mode]}: ${reasons.join(" · ")}` : null,
    };
  });
}

/** 운영 원장으로 최근 30일 주문을 읽는다 — 주문 적재가 한 번도 성공 못 했으면 null + 사유(0 과 모름을 가른다) */
export function recentOrderLines(db: DatabaseSync | null, now: Date): { lines: OrderLine[] | null; reason: string | null; asOf: string | null } {
  if (!db) return { lines: null, reason: "저장소 파일이 없어 주문 기록을 읽지 못했습니다", asOf: null };
  const asOf = lastOrdersOkAt(db);
  if (!asOf) return { lines: null, reason: "운영 원장에 주문 적재가 아직 한 번도 성공하지 않았습니다 — 성과 화면에서 '지금 적재'를 누르십시오", asOf: null };
  return { lines: readOrderLines(db, daysBefore(now, SALES_WINDOW_DAYS)), reason: null, asOf };
}
