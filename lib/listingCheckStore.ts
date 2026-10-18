import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type {
  ListingCheck,
  ListingPrice,
  MarketRef,
  PriceSuggestion,
  StatusEvent,
} from "../ui/src/lib/api/contract/products.ts";
import { modeOfListing } from "../ui/src/lib/api/contract/operations.ts";
import { COST_UNKNOWN_PREFIX } from "../ui/src/lib/api/contract/products.ts";
import { readApprovalLog, type ApprovalRecord } from "./approvalsLog.ts";
import { costsFileIssue, readCosts, type CostBook } from "./costs.ts";
import type { CoupangResult } from "./coupang.ts";
import type { SellerProductDetail } from "./coupangOps.ts";
import { resolveCategoryFee } from "./fees.ts";
import { watchAlerts } from "./db.ts";
import { listingsFileIssue, activeListings, type Listing } from "./listings.ts";
import {
  catalogSummary,
  compareBasis,
  listingChip,
  saleSummary,
  packCountOf,
  marketRef,
  needsHistory,
  parseHistories,
  pickMarket,
  rejectionOf,
  suggestPrice,
  summarizePrice,
  type ItemBasis,
} from "./listingCheck.ts";
import { MAX_FEE_CHOICE } from "./margin.ts";
import { dataPath } from "./paths.ts";
import { ensureListingCheckTable } from "./sourcingSchema.ts";
import { indexCategoryPaths, parseCategoryTree } from "./sourcingSeeds.ts";
import { minMarginRateFor, type SupplyOrigin } from "./sourcingPolicy.ts";

/**
 * 판매 중 상품 관리의 읽기·쓰기 — 저장된 마지막 상태(sourcing.db listing_check) · 원가 장부 · 등록 기록 · 초안 근거 · 상품 대조를 모아
 * 상품 한 줄의 점검(ListingCheck)을 만든다. 판정 규칙은 lib/listingCheck.ts(순수).
 *
 * 🔴 쿠팡 호출은 refreshLive 한 곳 — 호출부가 캐시(lib/coupangCache.ts) 경유 함수를 넘긴다. 실호출 사이 250ms(429 실측).
 * 🔴 저장은 상태 점검 실행·승인요청에서만(GET 은 부작용 0 — 계약 공통 규칙 ①). 저장소 파일이 없으면 만들지 않는다(수집 전 상태를 바꾸지 않는다).
 */

const DB_FILE = () => dataPath("sourcing.db");

/** 한 번 점검에 읽는 등록 상품 상한 — 상품 조회 + (반려·대기면) 이력 = 2호출 × 50 × 250ms ≈ 25초 */
export const CHECK_LIMIT = 50;
const CALL_GAP_MS = 250;
const HISTORY_KEEP = 20;

export interface StoredItem {
  vendorItemId: string | null;
  itemName: string;
  salePrice: number | null;
  /** 판매 한 건 개수(상품 조회 items[].unitCount). 2026-10-19 이전 기록이면 생략 */
  unitCount?: number | null;
  /** 옵션 판매 상태·재고(옵션 재고 조회 inventories — 상품 조회에는 없다). 못 읽었거나 2026-10-18 이전 기록이면 null·생략 */
  onSale?: boolean | null;
  stock?: number | null;
  inventoryError?: string | null;
}

/** 같은 상품 페이지(노출상품) 읽기 결과 — lib/coupangLive.ts readCatalogPage */
export interface StoredCatalog {
  page: import("./coupangLive.ts").CatalogPage | null;
  error: string | null;
  at: string;
}

export interface StoredCheck {
  sellerProductId: string;
  statusName: string | null;
  statusAt: string | null;
  rejectReason: string | null;
  rejectAt: string | null;
  history: StatusEvent[];
  items: StoredItem[];
  categoryCode: string | null;
  checkedAt: string | null;
  error: string | null;
  errorAt: string | null;
  approvalRequestedAt: string | null;
  approvalRequestedBy: string | null;
  /** 노출상품ID(상품 조회 productId) */
  productId?: string | null;
  catalog?: StoredCatalog | null;
}

interface CheckRow {
  seller_product_id: string;
  status_name: string | null;
  status_at: string | null;
  reject_reason: string | null;
  reject_at: string | null;
  history_json: string | null;
  items_json: string | null;
  category_code: string | null;
  checked_at: string | null;
  error: string | null;
  error_at: string | null;
  approval_requested_at: string | null;
  approval_requested_by: string | null;
  product_id?: string | null;
  catalog_json?: string | null;
}

const hasTable = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;

function parseJsonArray<T>(raw: string | null, what: string, issues: string[]): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (Array.isArray(v)) return v as T[];
    issues.push(`${what}이(가) 배열이 아닙니다`);
  } catch (error) {
    issues.push(`${what}을(를) 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`);
  }
  return [];
}

/** 저장된 마지막 점검 전부. 표가 없으면 빈 Map(점검 전). 깨진 JSON 은 issues 로(조용히 버리지 않는다) */
export function readStoredChecks(db: DatabaseSync | null): { rows: Map<string, StoredCheck>; issues: string[] } {
  const rows = new Map<string, StoredCheck>();
  const issues: string[] = [];
  if (!db || !hasTable(db, "listing_check")) return { rows, issues };
  for (const r of db.prepare("SELECT * FROM listing_check").all() as unknown as CheckRow[]) {
    rows.set(r.seller_product_id, {
      sellerProductId: r.seller_product_id,
      statusName: r.status_name,
      statusAt: r.status_at,
      rejectReason: r.reject_reason,
      rejectAt: r.reject_at,
      history: parseJsonArray<StatusEvent>(r.history_json, `상품 ${r.seller_product_id} 상태 이력`, issues),
      items: parseJsonArray<StoredItem>(r.items_json, `상품 ${r.seller_product_id} 옵션 기록`, issues),
      categoryCode: r.category_code,
      checkedAt: r.checked_at,
      error: r.error,
      errorAt: r.error_at,
      approvalRequestedAt: r.approval_requested_at,
      approvalRequestedBy: r.approval_requested_by,
      productId: r.product_id ?? null,
      catalog: (() => {
        if (!r.catalog_json) return null;
        try {
          return JSON.parse(r.catalog_json) as StoredCatalog;
        } catch {
          issues.push(`상품 ${r.seller_product_id} 같은 상품 페이지 기록을 읽지 못했습니다`);
          return null;
        }
      })(),
    });
  }
  return { rows, issues };
}

// ─────────────────────────────────────────────────────────────────────────
// 쿠팡 읽기(캐시 경유 함수를 받는다)
// ─────────────────────────────────────────────────────────────────────────

/** 캐시 경유 조회 한 번 — cached=false 면 실호출이었다(다음 호출 전에 쉰다) */
export type CachedRead<T> = (id: string) => Promise<{ data: CoupangResult<T>; cached: boolean }>;

export interface LiveDeps {
  detail: CachedRead<SellerProductDetail>;
  histories: CachedRead<unknown>;
  /** 옵션 재고·판매 상태(vendorItemId). 없으면 판매중/중지·재고를 모름으로 둔다 */
  inventory?: CachedRead<import("./coupangOps.ts").ItemInventory>;
  /** 같은 상품 페이지(노출상품) 읽기 — Chrome 세션(lib/coupangLive.ts). 없으면 안 읽는다 */
  catalog?: (productId: string) => Promise<{ ok: true; data: import("./coupangLive.ts").CatalogPage } | { ok: false; reason: string }>;
  /** 실호출 뒤 쉬는 시간(시험은 0) */
  gapMs?: number;
}

export interface LiveRead {
  statusName: string | null;
  categoryCode: string | null;
  items: StoredItem[];
  productId?: string | null;
  catalog?: StoredCatalog | null;
  /** 이력을 읽었으면 새것 먼저, 안 읽었으면(임시저장·승인완료) null */
  events: StatusEvent[] | null;
  /** 상품 조회 자체가 실패했으면 사유(그때 나머지 값은 비어 있다) */
  error: string | null;
  /** 상품은 읽었는데 이력만 실패한 사유 */
  historyError: string | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const hint = (status: number | null, reason: string) =>
  `${status ?? "-"} ${reason}${status === 429 || reason.includes("429") ? " — 쿠팡 요청 한도. 잠시 뒤 다시 점검하십시오" : ""}`;

/** 상품 하나 — 상품 조회(옵션·판매가·상태) → 반려·대기·모름이면 상태 이력. 실호출 뒤에는 쉰다 */
export async function readLive(id: string, deps: LiveDeps): Promise<LiveRead> {
  const gap = deps.gapMs ?? CALL_GAP_MS;
  const d = await deps.detail(id);
  if (!d.cached && gap > 0) await sleep(gap);
  if (!d.data.ok) return { statusName: null, categoryCode: null, items: [], events: null, error: `상품 조회 실패 — ${hint(d.data.status, d.data.reason)}`, historyError: null };
  const body = d.data.data;
  const statusName = body.statusName ?? null;
  const items: StoredItem[] = (body.items ?? []).map((it) => ({
    vendorItemId: it.vendorItemId != null ? String(it.vendorItemId) : null,
    itemName: it.itemName ?? "",
    salePrice: typeof it.salePrice === "number" ? it.salePrice : null,
    unitCount: typeof it.unitCount === "number" && it.unitCount > 0 ? it.unitCount : null,
  }));
  const categoryCode = body.displayCategoryCode != null ? String(body.displayCategoryCode) : null;
  const productId = body.productId != null ? String(body.productId) : null;
  // 옵션마다 판매중/중지·재고(inventories) — 실패하면 한 번 더(연타 시 사유 없는 실패 실측 2026-10-18), 그래도 실패면 사유를 옵션에 남긴다
  if (deps.inventory) {
    for (const it of items) {
      if (!it.vendorItemId) continue;
      let inv = await deps.inventory(it.vendorItemId);
      if (!inv.cached && gap > 0) await sleep(gap);
      if (!inv.data.ok) {
        await sleep(Math.max(gap, 1_000));
        inv = await deps.inventory(it.vendorItemId);
        if (!inv.cached && gap > 0) await sleep(gap);
      }
      if (inv.data.ok) {
        it.onSale = typeof inv.data.data.onSale === "boolean" ? inv.data.data.onSale : null;
        it.stock = typeof inv.data.data.amountInStock === "number" ? inv.data.data.amountInStock : null;
        if (typeof inv.data.data.salePrice === "number") it.salePrice = inv.data.data.salePrice;
        it.inventoryError = null;
      } else {
        it.onSale = null;
        it.stock = null;
        it.inventoryError = `옵션 재고 조회 실패 — ${hint(inv.data.status, inv.data.reason)}`;
      }
    }
  }
  // 같은 상품 페이지 — 승인완료(노출 대상)만 의미가 있다
  let catalog: StoredCatalog | null = null;
  if (deps.catalog && productId && listingChip(statusName) === "approved") {
    const c = await deps.catalog(productId);
    catalog = c.ok ? { page: c.data, error: null, at: new Date().toISOString() } : { page: null, error: c.reason, at: new Date().toISOString() };
  }
  const head = { statusName, categoryCode, items, productId, catalog };
  if (!needsHistory(listingChip(statusName))) return { ...head, events: null, error: null, historyError: null };
  const h = await deps.histories(id);
  if (!h.cached && gap > 0) await sleep(gap);
  if (!h.data.ok) return { ...head, events: null, error: null, historyError: `상태 이력 조회 실패 — ${hint(h.data.status, h.data.reason)}` };
  const parsed = parseHistories(h.data.data);
  return parsed.ok
    ? { ...head, events: parsed.events.slice(0, HISTORY_KEEP), error: null, historyError: null }
    : { ...head, events: null, error: null, historyError: parsed.reason };
}

/** 읽은 값을 저장된 줄에 덧씌운다(순수). 조회 실패면 그 전 상태를 지우지 않고 사유만 남긴다 */
export function mergeLive(prev: StoredCheck | null, id: string, live: LiveRead, now: Date): StoredCheck {
  const at = now.toISOString();
  const blank: StoredCheck = {
    sellerProductId: id, statusName: null, statusAt: null, rejectReason: null, rejectAt: null, history: [], items: [], categoryCode: null,
    checkedAt: null, error: null, errorAt: null, approvalRequestedAt: null, approvalRequestedBy: null,
  };
  const base = prev ?? blank;
  if (live.error) return { ...base, error: live.error, errorAt: at };
  const chip = listingChip(live.statusName);
  const events = live.events ?? (base.statusName === live.statusName ? base.history : []);
  const reject = rejectionOf(chip, events);
  const statusAt = live.events ? (live.events[0]?.at ?? null) : base.statusName === live.statusName ? base.statusAt : null;
  return {
    ...base,
    statusName: live.statusName,
    statusAt,
    rejectReason: reject?.reason ?? null,
    rejectAt: reject?.at ?? null,
    history: events,
    items: live.items,
    categoryCode: live.categoryCode ?? base.categoryCode,
    productId: live.productId ?? base.productId ?? null,
    // 이번에 안 읽었으면(승인완료 아님·의존성 없음) 그 전 기록을 둔다
    catalog: live.catalog ?? base.catalog ?? null,
    checkedAt: at,
    error: live.historyError,
    errorAt: live.historyError ? at : null,
  };
}

/** 쓰기용 DB — 파일이 없으면 null(만들지 않는다) */
function openWritable(): DatabaseSync | null {
  if (!fs.existsSync(DB_FILE())) return null;
  const db = new DatabaseSync(DB_FILE());
  db.exec("PRAGMA busy_timeout=5000");
  ensureListingCheckTable(db);
  return db;
}

export function writeStoredChecks(rows: readonly StoredCheck[]): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = openWritable();
    if (!db) return "저장소 파일(sourcing.db)이 없어 점검 결과를 저장하지 않았습니다 — 화면에는 이번 결과만 보입니다";
    const put = db.prepare(
      `INSERT INTO listing_check (seller_product_id, status_name, status_at, reject_reason, reject_at, history_json, items_json, category_code, checked_at, error, error_at, approval_requested_at, approval_requested_by, product_id, catalog_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(seller_product_id) DO UPDATE SET
         status_name=excluded.status_name, status_at=excluded.status_at, reject_reason=excluded.reject_reason, reject_at=excluded.reject_at,
         history_json=excluded.history_json, items_json=excluded.items_json, category_code=excluded.category_code, checked_at=excluded.checked_at,
         error=excluded.error, error_at=excluded.error_at, product_id=excluded.product_id, catalog_json=excluded.catalog_json`,
    );
    db.exec("BEGIN");
    try {
      for (const r of rows) {
        put.run(
          r.sellerProductId, r.statusName, r.statusAt, r.rejectReason, r.rejectAt, JSON.stringify(r.history), JSON.stringify(r.items), r.categoryCode,
          r.checkedAt, r.error, r.errorAt, r.approvalRequestedAt, r.approvalRequestedBy, r.productId ?? null, r.catalog ? JSON.stringify(r.catalog) : null,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return null;
  } catch (error) {
    return `점검 결과를 저장하지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    db?.close();
  }
}

/** 승인요청을 보낸 사실(화면 표시용 사본 — 원장은 approvals.log) */
export function recordApprovalRequest(id: string, worker: string | null, now = new Date()): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = openWritable();
    if (!db) return "저장소 파일이 없어 승인요청 시각을 화면용으로 남기지 못했습니다(쿠팡 쓰기 기록은 approvals.log 에 있습니다)";
    db.prepare(
      `INSERT INTO listing_check (seller_product_id, approval_requested_at, approval_requested_by) VALUES (?,?,?)
       ON CONFLICT(seller_product_id) DO UPDATE SET approval_requested_at=excluded.approval_requested_at, approval_requested_by=excluded.approval_requested_by`,
    ).run(id, now.toISOString(), worker);
    return null;
  } catch (error) {
    return `승인요청 시각을 남기지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    db?.close();
  }
}

/** 쿠팡에서 삭제한 상품의 점검 행을 지운다(화면용 사본 — 원장은 approvals.log). 실패하면 사유 */
export function deleteStoredCheck(id: string): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = openWritable();
    if (!db) return null;
    db.prepare("DELETE FROM listing_check WHERE seller_product_id = ?").run(id);
    return null;
  } catch (error) {
    return `등록 점검 행을 지우지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    db?.close();
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 점검 재료(저장된 값만)
// ─────────────────────────────────────────────────────────────────────────

interface CreateBefore {
  market?: string;
  categoryCode?: number | string;
  draftId?: string | null;
  unitsPerSale?: number;
  optionItems?: { key: string; label: string; salePrice?: number; units?: number }[] | null;
}

/** approvals.log 의 등록 성공 기록 — 쿠팡 상품ID → 등록 때 보낸 값(같은 상품 재등록이면 마지막 것) */
export function createRecords(records: readonly ApprovalRecord[]): Map<string, CreateBefore & { worker: string | null; at: string }> {
  const out = new Map<string, CreateBefore & { worker: string | null; at: string }>();
  for (const r of records) {
    // 등록 라우트(app/api/products/create)는 성공 줄에도 before(보낸 값)를 싣는다
    if (r.action !== "product-create" || r.result !== "ok") continue;
    const id = r.extra?.sellerProductId;
    if (typeof id !== "string" && typeof id !== "number") continue;
    out.set(String(id), { ...((r.before as CreateBefore | undefined) ?? {}), worker: r.worker ?? null, at: r.at });
  }
  return out;
}

export interface CheckInputs {
  listings: readonly Listing[];
  creates: Map<string, CreateBefore & { worker: string | null; at: string }>;
  costs: CostBook;
  /** 미해소 매입가 인상 경보(price_up · option_price_up) */
  costAlerts: readonly { coupang_product_id: string | null; dome_no: string; kind: string; detail: string | null }[];
  stored: Map<string, StoredCheck>;
  /** 같은 상품 시세 후보 · 비슷한 상품 밴드(저장된 근거) */
  evidence: (listing: Listing, draftId: string | null) => { refs: MarketRef[]; band: ListingPrice["band"]; issue: string | null };
  categoryPath: (code: string) => string[] | null;
  now: Date;
}

const MIN_LABEL: Record<SupplyOrigin, string> = { supply: "국내 위탁 최소", dome: "도매꾹 사입 최소", overseas: "해외 매입 최소" };

function originOf(listing: Listing): SupplyOrigin {
  const mode = modeOfListing(listing);
  if (mode !== "domestic") return "overseas";
  return listing.market === "dome" ? "dome" : "supply";
}

/**
 * 옵션별 판매 한 건 원가 — 등록 원가(공급가+추가금)×묶음 수가 원가 장부와 맞으면 옵션별, 아니면 원가 장부 한 값(사람이 고친 값 우선).
 * bundle(쿠팡 자동생성 묶음의 개수)을 주면 개당 원가(가장 비싼 옵션 기준 — 더 엄격한 쪽) × 개수 · 배송은 한 번.
 */
export function itemCostOf(listing: Listing, create: CreateBefore | undefined, ledger: CostBook[string] | undefined): (itemName: string, bundle?: number | null) => { cost: number | null; shipping: number | null; note: string } {
  if (!ledger) {
    const note = "원가 모름 — 원가 장부에 이 상품이 없습니다. 상품 상세의 원가 칸을 채우면 점검합니다";
    return () => ({ cost: null, shipping: null, note });
  }
  const day = ledger.updatedAt.slice(0, 10);
  const options = listing.options ?? [];
  const perSale = create?.unitsPerSale ?? listing.unitsPerSale ?? 1;
  let perUnit = ledger.cost / perSale;
  const bundled = (bundle: number) => ({
    cost: Math.ceil(perUnit * bundle),
    shipping: ledger.shipping,
    note: `쿠팡 자동생성 ${bundle}개 묶음 — 개당 원가 ${Math.ceil(perUnit).toLocaleString("ko-KR")}원(가장 비싼 옵션 기준) × ${bundle}개 · 배송 ${ledger.shipping.toLocaleString("ko-KR")}원 한 번`,
  });
  if (options.length && typeof listing.supplyPrice === "number" && modeOfListing(listing) === "domestic") {
    const unitsOf = (key: string) => create?.optionItems?.find((o) => o.key === key)?.units ?? listing.unitsPerSale ?? 1;
    const per = new Map(options.map((o) => [o.itemName, { cost: (listing.supplyPrice! + (o.addPrice ?? 0)) * unitsOf(o.key), add: o.addPrice ?? 0, units: unitsOf(o.key) }]));
    const max = Math.max(...[...per.values()].map((v) => v.cost));
    if (max === ledger.cost) {
      perUnit = Math.max(...[...per.values()].map((v) => v.cost / v.units));
      return (itemName, bundle) => {
        if (bundle) return bundled(bundle);
        const hit = per.get(itemName);
        if (!hit) return { cost: ledger.cost, shipping: ledger.shipping, note: `원가 장부 ${ledger.cost.toLocaleString("ko-KR")}원(옵션 연결 없음 — 가장 비싼 옵션 기준) · ${day}` };
        return {
          cost: hit.cost,
          shipping: ledger.shipping,
          note: `등록 원가 공급가 ${listing.supplyPrice!.toLocaleString("ko-KR")}원${hit.add ? ` + 추가금 ${hit.add.toLocaleString("ko-KR")}원` : ""}${hit.units > 1 ? ` × ${hit.units}개` : ""} · 배송 ${ledger.shipping.toLocaleString("ko-KR")}원`,
        };
      };
    }
  }
  const many = options.length > 1 ? " — 옵션 공통(가장 비싼 옵션 기준)" : "";
  return (_itemName, bundle) =>
    bundle ? bundled(bundle) : { cost: ledger.cost, shipping: ledger.shipping, note: `원가 장부 ${ledger.cost.toLocaleString("ko-KR")}원 · 배송 ${ledger.shipping.toLocaleString("ko-KR")}원${many} · ${day} 저장` };
}

/**
 * 쿠팡이 만든 옵션(자동생성 묶음)인가 — 쿠팡 응답에 표시 칸이 없어(2026-10-19 상품 조회 실측) **우리 등록 기록과 대조**한다.
 *   우리가 보낸 개수(옵션별 units · 구매옵션 수량)를 알 때만 판정한다. 모르면(이 앱 밖 등록) null.
 *   이름이 우리 옵션과 같으면 그 옵션의 개수와, 다르면 우리가 보낸 개수 전체와 비교해 **개수가 다를 때만** 쿠팡 묶음으로 본다
 *   (이름만 다른 옵션은 사람이 Wing 에서 고쳤을 수 있다 — 자동으로 손대지 않는다).
 * 돌려주는 값 = 묶음 개수(쿠팡 묶음이면) · null(우리 옵션 또는 모름).
 */
export function coupangBundleOf(listing: Listing, create: CreateBefore | undefined): (itemName: string, unitCount: number | null | undefined) => number | null {
  const perSale = create?.unitsPerSale ?? listing.unitsPerSale ?? null;
  const options = listing.options ?? [];
  const unitsOf = (key: string) => create?.optionItems?.find((o) => o.key === key)?.units ?? perSale;
  const ours = new Map<string, number | null>(options.map((o) => [o.itemName, unitsOf(o.key)]));
  const known = options.length ? [...ours.values()].every((u) => u !== null) : perSale !== null;
  if (!create && listing.unitsPerSale == null) return () => null;
  if (!known) return () => null;
  const all = new Set<number>(options.length ? ([...ours.values()] as number[]) : [perSale!]);
  return (itemName, unitCount) => {
    if (unitCount == null) return null;
    if (ours.has(itemName)) return ours.get(itemName) === unitCount ? null : unitCount;
    return all.has(unitCount) ? null : unitCount;
  };
}

/**
 * 옵션 하나의 구성(묶음 수량 · 추가금 · 우리 제목의 묶음 개수) — 같은 상품 값과 비교해도 되는지(compareBasis)의 재료.
 * 옵션 등록은 listings.options[i] ↔ 등록 기록 optionItems[i] 가 같은 순서다(둘 다 등록 라우트의 optionPlan.items). 못 잇으면 null(모름).
 * 묶음 수량 = optionItems[i].units(묶음 모드) → 공통 구매옵션 수량(unitsPerSale). 옛 기록에 추가금이 없으면 모름.
 */
export function itemBasisOf(listing: Listing, create: CreateBefore | undefined): (itemName: string) => ItemBasis {
  const packCount = packCountOf(listing.name);
  const perSale = create?.unitsPerSale ?? listing.unitsPerSale ?? null;
  const options = listing.options ?? [];
  if (!options.length) return () => ({ units: perSale, addPrice: 0, packCount });
  return (itemName) => {
    const i = options.findIndex((o) => o.itemName === itemName);
    if (i < 0) return { units: null, addPrice: null, packCount };
    const items = create?.optionItems ?? null;
    const paired = items && items.length === options.length ? items[i] : items?.find((o) => o.key === options[i]!.key);
    return { units: paired?.units ?? perSale, addPrice: options[i]!.addPrice ?? null, packCount };
  };
}

/**
 * 상품 한 줄의 점검 — 저장된 마지막 상태 + 원가·수수료·시세로 가격 제안. live 를 주면(#41c) 그 값을 저장분 대신 쓴다.
 * 옵션 판매가는 마지막으로 읽은 쿠팡 값뿐이다 — 한 번도 안 읽었으면 가격 판정은 "모름(점검 전)".
 */
export function assembleCheck(listing: Listing, inputs: CheckInputs, live?: StoredCheck | null): ListingCheck {
  const id = listing.coupang_product_id;
  const create = inputs.creates.get(id);
  const s = live ?? inputs.stored.get(id) ?? null;
  const chip = listingChip(s?.statusName ?? null);
  const draftId = listing.draftId ?? create?.draftId ?? null;
  const origin = originOf(listing);
  const minMarginRate = minMarginRateFor(origin);
  const minLabel = `${MIN_LABEL[origin]} ${Math.round(minMarginRate * 100)}%`;

  const code = s?.categoryCode ?? (create?.categoryCode != null ? String(create.categoryCode) : null);
  const path = code ? inputs.categoryPath(code) : null;
  const fee = path?.length
    ? resolveCategoryFee({ coupangPath: path, productLevel: true, coupangWhy: "등록 카테고리" })
    : { ...MAX_FEE_CHOICE, label: `${MAX_FEE_CHOICE.label}${code ? ` (카테고리 ${code} 경로를 카테고리 캐시에서 못 찾음)` : " (등록 카테고리 모름)"}` };

  const ledger = inputs.costs[id];
  const costOf = itemCostOf(listing, create, ledger);
  const alerts = inputs.costAlerts.filter((a) => (a.kind === "price_up" || a.kind === "option_price_up") && (a.coupang_product_id === id || (listing.dome_no && a.dome_no === listing.dome_no)));
  const costAlert = alerts.length ? alerts.map((a) => a.detail ?? a.kind).join(" · ") : null;
  const ev = inputs.evidence(listing, draftId);
  // 우리 상품이 붙은 쿠팡 같은 상품 페이지의 위너 — 같은 물건의 지금 쿠팡 가격이다(다른 판매자가 있을 때만)
  const cat = s?.catalog?.page;
  const catalogRef = cat && cat.otherSellers > 0 && (cat.winnerPrice ?? cat.samePrice) != null
    ? marketRef({ source: "catalog", title: `쿠팡 같은 상품 페이지 위너${cat.winnerSeller ? ` ${cat.winnerSeller}` : ""}`, price: (cat.winnerPrice ?? cat.samePrice)!, shippingFee: null, reviewCount: null, at: s?.catalog?.at ?? null, url: cat.url }, inputs.now)
    : null;
  const market = pickMarket(catalogRef ? [...ev.refs, catalogRef] : ev.refs);

  const basisOf = itemBasisOf(listing, create);
  const bundleOf = coupangBundleOf(listing, create);
  const items: PriceSuggestion[] = (s?.items ?? []).map((it) => {
    const bundle = bundleOf(it.itemName, it.unitCount);
    const c = costOf(it.itemName, bundle);
    const basis = bundle ? { units: bundle, addPrice: 0, packCount: basisOf(it.itemName).packCount } : basisOf(it.itemName);
    const cmp = compareBasis(market, basis);
    const sp = suggestPrice({
      vendorItemId: it.vendorItemId,
      itemName: it.itemName,
      salePrice: it.salePrice,
      cost: c.cost,
      shipping: c.shipping,
      costNote: c.note,
      feeRate: fee.rate,
      minMarginRate,
      minLabel,
      market: cmp.market,
      marketBlock: cmp.block,
      costAlert,
      units: basis.units,
      coupangMade: bundle ? `쿠팡 자동생성 옵션(${bundle}개 묶음 · 우리가 등록하지 않음) — 최소마진가 아래면 자동으로 올리고, 못 올리면 판매중지합니다` : null,
    });
    return { ...sp, onSale: it.onSale ?? null, stock: it.stock ?? null };
  });
  const sale = s?.checkedAt || live ? saleSummary(s?.items ?? []) : null;
  const catalog = catalogSummary(s?.productId ?? null, s?.catalog ?? null, s?.items ?? []);
  const sum = s?.checkedAt || live ? summarizePrice(items) : { action: "unknown" as const, needs: false, headline: "점검 전 — [상태·가격 점검]을 누르면 쿠팡 판매가를 읽어 판정합니다" };
  const made = items.filter((x) => x.coupangMade);
  const madeLow = made.filter((x) => x.action === "raise" || (x.minPrice === null && x.cost !== null));
  const madeLine = made.length
    ? `쿠팡 자동생성 옵션 ${made.length}개${madeLow.length ? ` — ${madeLow.length}개가 최소마진가 아래(다음 자동 점검에서 올리거나 판매중지)` : " — 모두 최소마진가 이상"}${made.some((x) => x.cost === null) ? " · 원가를 몰라 마진을 못 본 옵션이 있습니다" : ""}`
    : null;
  const warnings = [madeLine, catalog?.losing ? catalog.note : null, costAlert ? `공급사 매입가 인상 경보 — ${costAlert}` : null, ev.issue].filter((x): x is string => Boolean(x));

  const reject = s ? (s.rejectReason !== null || chip === "rejected" ? rejectionOf(chip, s.history) ?? { reason: s.rejectReason, at: s.rejectAt } : null) : null;
  return {
    sellerProductId: id,
    name: listing.name,
    draftId,
    mode: modeOfListing(listing),
    statusName: s?.statusName ?? null,
    chip,
    statusAt: s?.statusAt ?? null,
    reject,
    history: s?.history ?? [],
    approval: {
      canRequest: chip === "draft",
      why: chip === "draft" ? null : s?.statusName ? `지금 상태가 '${s.statusName}'입니다 — 승인요청은 임시저장 상태에서만 보낼 수 있습니다` : "쿠팡 상태를 아직 읽지 않았습니다",
      requestedAt: s?.approvalRequestedAt ?? null,
      requestedBy: s?.approvalRequestedBy ?? null,
    },
    checkedAt: s?.checkedAt ?? null,
    checkError: s?.error ?? null,
    price: {
      minMarginRate,
      minLabel,
      fee: { rate: fee.rate, label: fee.label },
      costAt: ledger?.updatedAt ?? null,
      market,
      band: ev.band,
      items,
      action: sum.action,
      needs: sum.needs,
      headline: sum.headline,
      warnings,
    },
    sale,
    catalog,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 저장된 근거 읽기(읽기 전용 DB 핸들)
// ─────────────────────────────────────────────────────────────────────────

interface DraftEvidence {
  collectedAt?: unknown;
  matched?: { title?: unknown; price?: unknown; shippingFee?: unknown; reviewCount?: unknown; url?: unknown } | null;
  band?: { median?: unknown; sampleN?: unknown } | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** 초안 근거(evidence_json.matched·band, 날짜 = 초안 만든 날) + 상품 대조(product_match verdict=matched, 최신 1건) */
export function evidenceReader(db: DatabaseSync | null, now: Date): CheckInputs["evidence"] {
  const draftQ = db && hasTable(db, "product_draft") ? db.prepare("SELECT keyword, created_at, evidence_json FROM product_draft WHERE id = ?") : null;
  // 초안 근거의 잰 날 = 근거 자신의 collectedAt(lib/productDraft.ts "이 근거를 언제 모았나") — 같은 상품 값은 그때 시장 검색(lib/sourcingDeps.ts
  // searchMarket, 결과 캐시 6시간)에서 왔다. 🔴 초안 만든 날(created_at)을 쓰지 않는다(근거만 다시 만든 초안이면 다르다).
  // collectedAt 이 없는 옛 초안은 그 제목·값이 실린 market_item 스냅샷 날짜, 그것도 없으면 모름 — 가격 판정에 쓰지 않는다.
  const observedQ =
    db && hasTable(db, "market_item")
      ? db.prepare("SELECT MAX(snapshot_date) AS d FROM market_item WHERE keyword = ? AND name = ? AND price = ? AND snapshot_date <= ?")
      : null;
  const matchQ =
    db && hasTable(db, "product_match")
      ? db.prepare(
          `SELECT matched_date, market_name, market_price, market_shipping_fee, market_review_count, market_link
           FROM product_match WHERE dome_no = ? AND verdict = 'matched' AND market_price IS NOT NULL AND market_price > 0
           ORDER BY matched_date DESC LIMIT 1`,
        )
      : null;
  return (listing, draftId) => {
    const refs: MarketRef[] = [];
    let band: ListingPrice["band"] = null;
    let issue: string | null = null;
    if (draftQ && draftId) {
      const row = draftQ.get(draftId) as { keyword: string; created_at: string; evidence_json: string } | undefined;
      if (row) {
        try {
          const ev = JSON.parse(row.evidence_json) as DraftEvidence;
          const m = ev.matched;
          const price = num(m?.price);
          const own = typeof ev.collectedAt === "string" && !Number.isNaN(Date.parse(ev.collectedAt)) ? ev.collectedAt : null;
          const title = str(m?.title);
          if (m && price && price > 0) {
            const observed =
              own ?? (title && observedQ ? ((observedQ.get(row.keyword, title, price, row.created_at.slice(0, 10)) as { d: string | null } | undefined)?.d ?? null) : null);
            refs.push(marketRef({ source: "draft", title: title ?? "(제목 없음)", price, shippingFee: num(m.shippingFee), reviewCount: num(m.reviewCount), at: observed, url: str(m.url) }, now));
          }
          const median = num(ev.band?.median);
          const n = num(ev.band?.sampleN);
          if (median && n) band = { median, n, at: own };
        } catch (error) {
          issue = `초안 ${draftId} 근거를 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`;
        }
      }
    }
    if (matchQ && listing.dome_no) {
      const row = matchQ.get(listing.dome_no) as
        | { matched_date: string; market_name: string | null; market_price: number; market_shipping_fee: number | null; market_review_count: number | null; market_link: string | null }
        | undefined;
      if (row) {
        refs.push(
          marketRef(
            { source: "match", title: row.market_name ?? "(이름 없음)", price: row.market_price, shippingFee: row.market_shipping_fee, reviewCount: row.market_review_count, at: row.matched_date, url: row.market_link },
            now,
          ),
        );
      }
    }
    return { refs, band, issue };
  };
}

interface CategoryMemo {
  mtimeMs: number;
  paths: Map<string, string[]>;
}
const MEMO = Symbol.for("coupangwings.listingCheck.categoryPaths");
const g = globalThis as unknown as Record<symbol, CategoryMemo | undefined>;

/** 쿠팡 카테고리 캐시(coupang_categories.json, 1.7MB) → 코드별 경로. 파일이 바뀔 때만 다시 읽는다 */
export function categoryPaths(): { lookup: (code: string) => string[] | null; issue: string | null } {
  const file = dataPath("coupang_categories.json");
  try {
    if (!fs.existsSync(file)) return { lookup: () => null, issue: "쿠팡 카테고리 캐시가 없어 판매수수료를 상한(10.9%)으로 계산했습니다" };
    const mtimeMs = fs.statSync(file).mtimeMs;
    let memo = g[MEMO];
    if (!memo || memo.mtimeMs !== mtimeMs) {
      memo = { mtimeMs, paths: indexCategoryPaths(parseCategoryTree(JSON.parse(fs.readFileSync(file, "utf-8")) as unknown)) };
      g[MEMO] = memo;
    }
    const paths = memo.paths;
    return { lookup: (code) => paths.get(code) ?? null, issue: null };
  } catch (error) {
    return { lookup: () => null, issue: `쿠팡 카테고리 캐시를 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}` };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 한 번에 모아 읽기 — 라우트(내 상품 · 점검 · 오늘)가 쓴다
// ─────────────────────────────────────────────────────────────────────────

/**
 * 점검 재료를 모아 run 에 넘긴다 — 읽기 전용 DB 하나를 열고 닫는다(GET 부작용 0).
 * issues = 장부·근거를 읽다 생긴 문제(화면에 그대로 띄운다).
 */
export function withCheckInputs<T>(run: (inputs: CheckInputs, issues: string[]) => T, now = new Date()): T {
  const issues: string[] = [];
  const listingIssue = listingsFileIssue();
  if (listingIssue) issues.push(listingIssue);
  const costIssue = costsFileIssue();
  if (costIssue) issues.push(costIssue);
  const log = readApprovalLog();
  issues.push(...log.issues);
  const alerts = watchAlerts(500);
  if (!alerts.ok) issues.push(`공급사 경보를 읽지 못했습니다 — ${alerts.reason}`);
  const cats = categoryPaths();
  if (cats.issue) issues.push(cats.issue);
  const db = fs.existsSync(DB_FILE()) ? new DatabaseSync(DB_FILE(), { readOnly: true }) : null;
  try {
    db?.exec("PRAGMA busy_timeout=5000");
    const stored = readStoredChecks(db);
    issues.push(...stored.issues);
    return run(
      {
        listings: activeListings(),
        creates: createRecords(log.records),
        costs: readCosts(),
        costAlerts: alerts.ok ? alerts.data.filter((a) => !a.resolved) : [],
        stored: stored.rows,
        evidence: evidenceReader(db, now),
        categoryPath: cats.lookup,
        now,
      },
      issues,
    );
  } finally {
    db?.close();
  }
}

/** 오늘 화면 두 줄 — 반려된 상품 · 가격 조정 제안(저장된 마지막 점검 기준, 쿠팡 호출 0) */
export function storedListingTallies(now = new Date()): {
  rejected: { count: number; oldestAt: string | null; note?: string } | { error: string };
  price: { count: number; oldestAt: string | null; note?: string } | { error: string };
} {
  try {
    return withCheckInputs((inputs) => {
      const checks = inputs.listings.map((l) => assembleCheck(l, inputs));
      const checked = checks.filter((c) => c.checkedAt !== null);
      const unchecked = checks.length - checked.length;
      const note = [checks.length ? `마지막 점검 기준 · 등록 상품 ${checks.length}개 중 ${checked.length}개 점검` : "이 앱으로 등록한 상품 없음", unchecked ? `${unchecked}개는 점검 전이라 빠짐` : null]
        .filter(Boolean)
        .join(" · ");
      const rejected = checked.filter((c) => c.chip === "rejected");
      const price = checked.filter((c) => c.price.needs);
      return {
        rejected: { count: rejected.length, oldestAt: rejected.map((c) => c.reject?.at ?? c.statusAt).filter((x): x is string => Boolean(x)).sort()[0] ?? null, note },
        price: { count: price.length, oldestAt: null, note },
      };
    }, now);
  } catch (error) {
    const reason = `등록 상품 점검 기록을 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`;
    return { rejected: { error: reason }, price: { error: reason } };
  }
}

const validId = (l: Listing) => /^\d{1,20}$/.test(l.coupang_product_id);
const attemptOf = (s: StoredCheck | undefined) => s?.checkedAt ?? s?.errorAt ?? null;

/** 자동 점검 묵음 기준 — 이보다 오래된 점검(또는 점검 전)이 있으면 화면이 열릴 때 한 번 점검한다 */
export const STALE_MS = 6 * 3600_000;

/**
 * 점검 순서(돌려가며) — 한 번도 시도 안 한 상품(최근 등록 먼저) → 마지막 시도가 오래된 상품 순. 한 번에 CHECK_LIMIT 개.
 * 상한 밖 상품도 다음 점검에서 앞으로 온다 — 영영 점검 전으로 남지 않는다.
 */
export function checkOrder(listings: readonly Listing[], prev: Map<string, StoredCheck>): Listing[] {
  return [...listings].filter(validId).sort((a, b) => {
    const x = attemptOf(prev.get(a.coupang_product_id));
    const y = attemptOf(prev.get(b.coupang_product_id));
    if (x === null && y === null) return b.registered_at.localeCompare(a.registered_at);
    if (x === null) return -1;
    if (y === null) return 1;
    return x.localeCompare(y);
  });
}

/**
 * 화면 자동 점검이 필요한가 — **최근 등록 CHECK_LIMIT 개 안에서만** 본다(내 상품 목록도 50개 상한이다).
 * 그 밖의 오래된 등록 상품은 점검을 돌릴 때마다 돌려가며 읽히지만, 그것만 남았다고 화면을 열 때마다 자동 점검하지 않는다.
 * lastAt = 그 범위의 가장 오래된 마지막 시도(점검 전이 있으면 null).
 */
export function checksDue(listings: readonly Listing[], prev: Map<string, StoredCheck>, now = new Date()): { due: boolean; lastAt: string | null } {
  const window = [...listings].filter(validId).sort((a, b) => b.registered_at.localeCompare(a.registered_at)).slice(0, CHECK_LIMIT);
  if (window.length === 0) return { due: false, lastAt: null };
  const attempts = window.map((l) => attemptOf(prev.get(l.coupang_product_id)));
  if (attempts.some((a) => a === null)) return { due: true, lastAt: null };
  const lastAt = (attempts as string[]).sort()[0]!;
  return { due: now.getTime() - Date.parse(lastAt) > STALE_MS, lastAt };
}

/**
 * 등록 상품들의 쿠팡 상태를 순서대로 읽어 저장할 줄을 만든다(저장은 호출부 — writeStoredChecks).
 * 순서는 checkOrder(점검 전 → 오래된 점검), CHECK_LIMIT 개. 429 를 맞으면 거기서 멈춘다(남은 상품을 연타하지 않는다) — 못 본 상품은 저장된 그 전 상태로 남는다.
 */
export async function refreshChecks(
  listings: readonly Listing[],
  prev: Map<string, StoredCheck>,
  deps: LiveDeps,
  now = new Date(),
): Promise<{ rows: StoredCheck[]; errors: string[]; truncated: string | null }> {
  const order = checkOrder(listings, prev);
  const target = order.slice(0, CHECK_LIMIT);
  const rows: StoredCheck[] = [];
  const errors: string[] = [];
  let truncated: string | null =
    order.length > CHECK_LIMIT ? `등록 상품 ${order.length}개 중 점검이 가장 오래된 ${CHECK_LIMIT}개를 읽었습니다 — 나머지는 다음 점검 때 먼저 읽습니다` : null;
  for (let i = 0; i < target.length; i += 1) {
    const l = target[i]!;
    const live = await readLive(l.coupang_product_id, deps);
    rows.push(mergeLive(prev.get(l.coupang_product_id) ?? null, l.coupang_product_id, live, now));
    const err = live.error ?? live.historyError;
    if (err) errors.push(`${l.coupang_product_id} ${l.name.slice(0, 20)} — ${err}`);
    if (err && /\b429\b/.test(err)) {
      const left = target.length - i - 1;
      if (left > 0) truncated = `쿠팡 요청 한도(429)에 걸려 ${left}개를 점검하지 못했습니다 — 잠시 뒤 다시 점검하십시오`;
      break;
    }
  }
  return { rows, errors, truncated };
}

// ─────────────────────────────────────────────────────────────────────────
// 판매가 변경 서버 관문(#39 PATCH) — 최소마진가 아래로는 바꾸지 않는다
// ─────────────────────────────────────────────────────────────────────────


export type PriceGuard = { ok: true; note: string | null } | { ok: false; reason: string; costUnknown: boolean };

/**
 * 판매가 변경 전 확인 — 가격 점검(assembleCheck → suggestPrice)과 **같은 함수·같은 재료**로 이 옵션의 최소마진가를 다시 계산한다.
 *   - 원가 장부에 원가가 있으면: 요청가 < 최소마진가(10원 올림) → 거절(사유에 최소마진가·지금 마진)
 *   - 원가를 모르면: costUnknownAck(화면에서 사람이 "원가 모름 — 그래도 바꿉니다"를 확인)일 때만 통과
 * 이 앱 장부에 없는 상품(외부 등록)도 원가 장부에 값이 있으면 같은 식으로 본다 — 매입 방식을 모르므로 가장 낮은 최소마진(위탁 10%)을 쓴다.
 * 옵션 → 이름 연결은 상품 조회(캐시)로 한다. 못 읽으면 상품 공통 원가(장부 값 = 가장 비싼 옵션 기준)로 본다 — 더 엄격한 쪽.
 */
export function priceGuard(input: {
  sellerProductId: string;
  vendorItemId: string;
  price: number;
  costUnknownAck: boolean;
  detail: CoupangResult<SellerProductDetail>;
}, now = new Date()): PriceGuard {
  const { sellerProductId: id, vendorItemId, price } = input;
  return withCheckInputs((inputs) => {
    const listing: Listing = inputs.listings.find((l) => l.coupang_product_id === id) ?? {
      coupang_product_id: id,
      dome_no: "",
      market: "supply",
      name: input.detail.ok ? (input.detail.data.sellerProductName ?? "") : "",
      registered_at: "",
    };
    const items = input.detail.ok ? (input.detail.data.items ?? []) : [];
    const hit = items.find((it) => it.vendorItemId != null && String(it.vendorItemId) === vendorItemId);
    const live: StoredCheck = {
      sellerProductId: id, statusName: input.detail.ok ? (input.detail.data.statusName ?? null) : null, statusAt: null, rejectReason: null, rejectAt: null, history: [],
      items: [{ vendorItemId, itemName: hit?.itemName ?? "", salePrice: price, unitCount: typeof hit?.unitCount === "number" ? hit.unitCount : null }],
      categoryCode: input.detail.ok && input.detail.data.displayCategoryCode != null ? String(input.detail.data.displayCategoryCode) : null,
      checkedAt: now.toISOString(), error: null, errorAt: null, approvalRequestedAt: null, approvalRequestedBy: null,
    };
    const s = assembleCheck(listing, inputs, live).price.items[0];
    if (!s || s.cost === null) {
      return input.costUnknownAck
        ? { ok: true as const, note: "원가 모름 — 마진을 확인하지 않고 바꿨습니다(사람이 확인함)" }
        : { ok: false as const, costUnknown: true, reason: `${COST_UNKNOWN_PREFIX} — 원가 장부에 이 상품이 없어 ${price.toLocaleString("ko-KR")}원의 마진을 확인할 수 없습니다. 원가를 넣거나, 원가 모름을 확인한 뒤 다시 보내십시오` };
    }
    if (s.minPrice === null) return { ok: false as const, costUnknown: false, reason: "수수료와 최소마진을 합치면 100%를 넘어 최소마진가를 정할 수 없습니다 — 원가·카테고리를 확인하십시오" };
    if (price < s.minPrice) {
      return {
        ok: false as const,
        costUnknown: false,
        reason: `최소마진가 ${s.minPrice.toLocaleString("ko-KR")}원 아래라 바꾸지 않았습니다 — ${price.toLocaleString("ko-KR")}원이면 마진 ${((s.marginRate ?? 0) * 100).toFixed(1)}%(${(s.margin ?? 0).toLocaleString("ko-KR")}원) · ${s.costNote}`,
      };
    }
    return { ok: true as const, note: null };
  }, now);
}
