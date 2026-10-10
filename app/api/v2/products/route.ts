import type { NextRequest } from "next/server";
import type { ProductFilter, ProductsRes } from "@/ui/src/lib/api/contract/products";
import { readApprovalLog } from "@/lib/approvalsLog";
import { cachedCall, fetchedAtOf } from "@/lib/coupangCache";
import { costsFileIssue, readCosts } from "@/lib/costs";
import { fetchProducts, fetchViolations, unwrap, VIOLATION_TYPES, type SellerProduct } from "@/lib/coupangOps";
import { watchAlerts } from "@/lib/db";
import { env } from "@/lib/env";
import { listingsFileIssue, readListings } from "@/lib/listings";
import { checkFloor } from "@/lib/priceFloor";
import { fail, message } from "../_lib/http";
import { buildProductRows, countsOf, matchesFilter, matchesMode, MODE_TABS, modeCountsOf, registrationIndex } from "../_lib/products";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const FILTERS: readonly ProductFilter[] = ["all", "blocked", "alert", "belowFloor"];

/**
 * #37 내 상품 — 목록 + 노출제한(유형별) + 공급사 경보 + 손익분기 + 원가 + 등록 경로·등록자를 한 표로.
 * 쿠팡은 캐시(scope products) 경유·순차. filter·q 는 표를 좁히기만 하고 건수(counts)는 전체 기준.
 * mode(방식 탭: all · domestic · overseas_proxy · overseas_stock · unknown)는 표와 필터 칩 건수를 그 방식으로 좁힌다.
 * 방식 탭 건수(modeCounts)는 모든 상품 기준.
 */
export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("filter") ?? "all";
  const filter = FILTERS.find((f) => f === raw);
  if (!filter) return fail(`모르는 필터입니다 — ${raw}`, 400);
  const rawMode = req.nextUrl.searchParams.get("mode") ?? "all";
  const mode = MODE_TABS.find((m) => m === rawMode);
  if (!mode) return fail(`모르는 방식입니다 — ${rawMode}`, 400);
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 100) ?? "";
  const now = new Date().toISOString();
  const empty = { all: 0, blocked: 0, alert: 0, belowFloor: 0 };
  const emptyModes = { all: 0, domestic: 0, overseas_proxy: 0, overseas_stock: 0, unknown: 0 };
  if (!env().COUPANG_VENDOR_ID) {
    return Response.json({
      ok: true, asOf: now, rows: [], counts: empty, modeCounts: emptyModes, truncated: false,
      vendorMissing: "쿠팡 업체코드가 설정되지 않아 상품을 부르지 못했습니다", violationErrors: [], alertsReason: null, fileIssues: [], coupangFetchedAt: null,
    } satisfies ProductsRes);
  }
  try {
    const listRes = (await cachedCall("products:list:50", () => fetchProducts())).data;
    const list = unwrap<SellerProduct>(listRes);
    if (list.error) return fail(`상품 목록을 부르지 못했습니다 — ${list.error}${list.error.includes("429") ? " — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오" : ""}`, 502);
    const violations = [];
    const violationErrors: string[] = [];
    for (const v of VIOLATION_TYPES) {
      await new Promise((r) => setTimeout(r, 250));
      const r = unwrap<SellerProduct>((await cachedCall(`products:violations:${v.code}`, () => fetchViolations(v.code))).data);
      if (r.error) violationErrors.push(`${v.label}(${v.code}) — ${r.error}`);
      violations.push({ code: v.code, label: v.label, severity: v.severity, ids: new Set(r.rows.map((p) => String(p.sellerProductId))) });
    }
    const alerts = watchAlerts(500);
    const log = readApprovalLog();
    const rows = buildProductRows({
      products: list.rows,
      violations,
      openAlerts: alerts.ok ? alerts.data.filter((a) => !a.resolved) : [],
      listings: readListings(),
      costs: readCosts(),
      registrations: registrationIndex(log.records),
      floor: checkFloor,
    });
    const inMode = rows.filter((r) => matchesMode(r, mode));
    const shown = inMode.filter((r) => matchesFilter(r, filter) && (!q || r.name.includes(q) || r.sellerProductId.includes(q)));
    const fetched = fetchedAtOf("products");
    return Response.json({
      ok: true,
      asOf: now,
      rows: shown,
      counts: countsOf(inMode),
      modeCounts: modeCountsOf(rows),
      truncated: Boolean(listRes.ok && listRes.data.truncated),
      vendorMissing: null,
      violationErrors,
      alertsReason: alerts.ok ? null : alerts.reason,
      fileIssues: [listingsFileIssue(), costsFileIssue(), ...log.issues].filter((x): x is string => Boolean(x)),
      coupangFetchedAt: fetched ? fetched.toISOString() : null,
    } satisfies ProductsRes);
  } catch (error) {
    return fail(`내 상품을 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
