import type {
  AlertRow,
  ProductFilter,
  ProductModeTab,
  ProductRow,
  ProductRowCheck,
  ProductViolation,
  Registration,
  RegistrationDetail,
  WriteRow,
} from "@/ui/src/lib/api/contract/products";
import type { ApprovalRecord } from "../../../../lib/approvalsLog.ts";
import type { CostBook } from "../../../../lib/costs.ts";
import type { SellerProduct } from "../../../../lib/coupangOps.ts";
import type { Listing } from "../../../../lib/listings.ts";
import { supplyPageUrl } from "../../../../lib/sourcingLinks.ts";
import { modeOfListing } from "../../../../ui/src/lib/api/contract/operations.ts";
import type { FloorCheck } from "../../../../lib/priceFloor.ts";
import { listingChip } from "../../../../lib/listingCheck.ts";

/**
 * S9·S10 모양(#37·#38) — 순수 함수(시험 대상). 쿠팡·파일 읽기는 라우트가 한다.
 * 🔴 등록 경로·등록자는 approvals.log "product-create" ok 기록(extra.sellerProductId)과 listings.json 에서만 — 추측하지 않는다.
 */

export const ALERT_LABEL: Readonly<Record<string, string>> = {
  soldout: "품절",
  price_up: "가격 인상",
  price_down: "가격 인하",
  ship_change: "배송비 변경",
  gone: "상품 사라짐",
  // 옵션 등록 상품의 옵션별 감시(lib/watch.ts optionWatch)
  option_soldout: "옵션 품절",
  option_changed: "옵션 변경",
  option_price_up: "옵션 추가금 인상",
};
export const alertLabel = (kind: string) => ALERT_LABEL[kind] ?? kind;

const WRITE_LABEL: Readonly<Record<string, string>> = {
  "item-price": "판매가 변경",
  "item-quantity": "재고 변경",
  "item-stop": "판매중지",
  "item-resume": "판매재개",
  "product-create": "상품 등록",
  "product-approval-request": "승인요청",
  "product-delete": "상품 삭제",
};

interface CreateBefore {
  market?: string;
  title?: string;
  sellPrice?: number;
  costPrice?: number;
  shippingFee?: number;
  categoryCode?: number | string;
  draftId?: string | null;
  requestApproval?: boolean;
}

/** 등록 성공 기록 — 쿠팡 상품ID → 그 기록(같은 상품 재등록이면 마지막 것) */
export function registrationIndex(records: readonly ApprovalRecord[]): Map<string, ApprovalRecord> {
  const out = new Map<string, ApprovalRecord>();
  for (const r of records) {
    if (r.action !== "product-create" || r.result !== "ok") continue;
    const id = r.extra?.sellerProductId;
    if (typeof id === "string" || typeof id === "number") out.set(String(id), r);
  }
  return out;
}

export function registrationOf(id: string, index: Map<string, ApprovalRecord>, listings: readonly Listing[]): Registration {
  const r = index.get(id);
  if (r) {
    const before = (r.before ?? {}) as CreateBefore;
    return { via: "app", by: r.worker ?? null, at: r.at, draftId: before.draftId ?? null };
  }
  const l = listings.find((x) => x.coupang_product_id === id);
  if (l) return { via: "app", by: null, at: l.registered_at, draftId: null };
  return { via: "external", by: null, at: null, draftId: null };
}

export interface OpenAlert {
  coupang_product_id: string | null;
  dome_no: string;
  kind: string;
  detail: string | null;
  created_at: string;
}

export function buildProductRows(input: {
  products: readonly SellerProduct[];
  violations: readonly (ProductViolation & { ids: ReadonlySet<string> })[];
  openAlerts: readonly OpenAlert[];
  listings: readonly Listing[];
  costs: CostBook;
  registrations: Map<string, ApprovalRecord>;
  floor: (key: string | null, price: number | null) => FloorCheck;
  /** 저장된 마지막 점검 요약(lib/listingCheckStore.ts) — 이 앱 등록 상품 중 점검한 것만 */
  checks?: ReadonlyMap<string, ProductRowCheck>;
}): ProductRow[] {
  const seen = new Set<string>();
  const rows: ProductRow[] = [];
  for (const p of input.products) {
    if (p.sellerProductId == null) continue;
    const id = String(p.sellerProductId);
    if (seen.has(id)) continue; // 같은 상품은 한 번만(S9 완료 조건 ①)
    seen.add(id);
    const listing = input.listings.find((l) => l.coupang_product_id === id) ?? null;
    const domeNo = listing?.dome_no || null;
    const alerts = input.openAlerts
      .filter((a) => a.coupang_product_id === id || (domeNo !== null && a.coupang_product_id === null && a.dome_no === domeNo))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const f = input.floor(id, (p as { salePrice?: number }).salePrice ?? null);
    const violations = input.violations.filter((v) => v.ids.has(id)).map(({ code, label, severity }) => ({ code, label, severity }));
    rows.push({
      sellerProductId: id,
      name: p.sellerProductName ?? "(상품명 없음)",
      status: p.statusName ?? null,
      brand: p.brand ?? null,
      createdAt: p.createdAt ?? null,
      violations,
      alerts: alerts.length,
      alertLabel: alerts[0] ? `${alertLabel(alerts[0].kind)}${alerts[0].detail ? ` · ${alerts[0].detail}` : ""}` : null,
      floor: {
        status: f.status,
        floor: f.floor,
        reason: f.status === "unknown" && f.price === null ? "판정 불가 — 목록 응답에 판매가 없음" : f.reason,
      },
      costSet: Boolean(input.costs[id]),
      registration: registrationOf(id, input.registrations, input.listings),
      mode: listing ? modeOfListing(listing) : null,
      chip: listingChip(p.statusName ?? null, violations.some((v) => v.severity === "노출제한")),
      check: input.checks?.get(id) ?? null,
    });
  }
  return rows;
}

export function matchesFilter(row: ProductRow, filter: ProductFilter): boolean {
  if (filter === "blocked") return row.violations.some((v) => v.severity === "노출제한");
  if (filter === "alert") return row.alerts > 0;
  if (filter === "belowFloor") return row.floor.status === "below";
  if (filter === "priceCheck") return row.check?.needsPrice === true;
  if (filter === "rejected") return row.chip === "rejected";
  return true;
}

export const MODE_TABS: readonly ProductModeTab[] = ["all", "domestic", "overseas_proxy", "overseas_stock", "unknown"];

/** 방식 탭 — unknown = 장부에 없어 방식을 모르는 상품 */
export function matchesMode(row: ProductRow, mode: ProductModeTab): boolean {
  if (mode === "all") return true;
  if (mode === "unknown") return row.mode === null;
  return row.mode === mode;
}

export function modeCountsOf(rows: readonly ProductRow[]): Record<ProductModeTab, number> {
  return Object.fromEntries(MODE_TABS.map((m) => [m, rows.filter((r) => matchesMode(r, m)).length])) as Record<ProductModeTab, number>;
}

export function countsOf(rows: readonly ProductRow[]): Record<ProductFilter, number> {
  const filters: ProductFilter[] = ["all", "blocked", "alert", "belowFloor", "priceCheck", "rejected"];
  return Object.fromEntries(filters.map((f) => [f, rows.filter((r) => matchesFilter(r, f)).length])) as Record<ProductFilter, number>;
}

export function registrationDetail(id: string, index: Map<string, ApprovalRecord>, listings: readonly Listing[]): RegistrationDetail | null {
  const r = index.get(id);
  const l = listings.find((x) => x.coupang_product_id === id) ?? null;
  if (!r && !l) return null;
  const b = (r?.before ?? {}) as CreateBefore;
  const domeNo = l?.dome_no ?? (r?.target != null ? String(r.target) : "");
  return {
    at: r?.at ?? l?.registered_at ?? "",
    by: r?.worker ?? null,
    market: b.market ?? l?.market ?? null,
    domeNo,
    sourceUrl: supplyPageUrl(domeNo, (b.market ?? l?.market) === "dome" ? "dome" : "supply"),
    title: b.title ?? l?.name ?? null,
    sellPrice: typeof b.sellPrice === "number" ? b.sellPrice : null,
    costPrice: typeof b.costPrice === "number" ? b.costPrice : (l?.supplyPrice ?? null),
    shippingFee: typeof b.shippingFee === "number" ? b.shippingFee : (l?.shipFee ?? null),
    categoryCode: b.categoryCode ?? null,
    draftId: b.draftId ?? null,
    requestApproval: typeof b.requestApproval === "boolean" ? b.requestApproval : null,
    deletedAt: l?.deletedAt ?? null,
  };
}

function detailOf(r: ApprovalRecord): string | null {
  const b = (r.before ?? {}) as { price?: number; force?: boolean; quantity?: number; sellPrice?: number };
  if (r.action === "item-price" && typeof b.price === "number") return `${b.price.toLocaleString("ko-KR")}원${b.force ? " (50% 넘는 변경 강제)" : ""}`;
  if (r.action === "item-quantity" && typeof b.quantity === "number") return `${b.quantity.toLocaleString("ko-KR")}개`;
  if (r.action === "product-create" && typeof b.sellPrice === "number") return `판매가 ${b.sellPrice.toLocaleString("ko-KR")}원`;
  return null;
}

/**
 * 이 상품의 쓰기 기록 — 옵션ID 대상(item-*)과 이 상품의 등록. 시도(attempt) 뒤에 결과가 있으면 결과만, 없으면 "결과 모름" 시도로 남긴다.
 * 결과 줄은 withApprovalLog 가 before 를 비우므로 시도 줄의 before 를 결과에 붙인다. 새것 먼저, 최대 50.
 */
export function writesFor(records: readonly ApprovalRecord[], sellerProductId: string, vendorItemIds: readonly string[]): WriteRow[] {
  const mine = records.filter((r) => {
    if (r.action === "product-create") return String(r.extra?.sellerProductId ?? "") === sellerProductId;
    if (r.action === "product-approval-request" || r.action === "product-delete") return String(r.target ?? "") === sellerProductId;
    return r.action.startsWith("item-") && r.target != null && vendorItemIds.includes(String(r.target));
  });
  const out: WriteRow[] = [];
  const pending = new Map<string, ApprovalRecord>();
  for (const r of mine) {
    const key = `${r.action}:${String(r.target)}`;
    if (r.result === "attempt") {
      const prev = pending.get(key);
      if (prev) out.push(toWrite(prev, prev));
      pending.set(key, r);
      continue;
    }
    const attempt = pending.get(key);
    pending.delete(key);
    out.push(toWrite(r, attempt ?? r));
  }
  for (const r of pending.values()) out.push(toWrite(r, r));
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
}

function toWrite(r: ApprovalRecord, withBefore: ApprovalRecord): WriteRow {
  return {
    at: r.at,
    action: WRITE_LABEL[r.action] ?? r.action,
    by: r.worker ?? null,
    target: r.target == null ? null : String(r.target),
    result: r.result,
    reason: r.reason ?? null,
    detail: detailOf(withBefore),
  };
}

export function alertRows(all: readonly (OpenAlert & { resolved: number | null })[], sellerProductId: string, domeNo: string | null): AlertRow[] {
  return all
    .filter((a) => a.coupang_product_id === sellerProductId || (domeNo !== null && a.dome_no === domeNo))
    .map((a) => ({ at: a.created_at, kind: a.kind, label: alertLabel(a.kind), detail: a.detail, resolved: Boolean(a.resolved) }));
}

/** 경로의 쿠팡 상품ID — 숫자만 */
export function productIdFromPath(pathname: string): string | null {
  const parts = pathname.split("/");
  const at = parts.indexOf("products");
  const raw = at >= 0 ? parts[at + 1] : undefined;
  return raw && /^\d{1,20}$/.test(raw) ? raw : null;
}
