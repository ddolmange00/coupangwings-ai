import type { NextRequest } from "next/server";
import type { ProductFilter, ProductRowCheck, ProductsRes } from "@/ui/src/lib/api/contract/products";
import { readApprovalLog } from "@/lib/approvalsLog";
import { cachedCall, fetchedAtOf } from "@/lib/coupangCache";
import { costsFileIssue, readCosts } from "@/lib/costs";
import { fetchProducts, fetchViolations, unwrap, VIOLATION_TYPES, type SellerProduct } from "@/lib/coupangOps";
import { watchAlerts } from "@/lib/db";
import { env } from "@/lib/env";
import { listingsFileIssue, readListings } from "@/lib/listings";
import { assembleCheck, checksDue, withCheckInputs } from "@/lib/listingCheckStore";
import { checkFloor } from "@/lib/priceFloor";
import { fail, message } from "../_lib/http";
import { buildProductRows, countsOf, matchesFilter, matchesMode, MODE_TABS, modeCountsOf, registrationIndex } from "../_lib/products";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const FILTERS: readonly ProductFilter[] = ["all", "blocked", "alert", "belowFloor", "priceCheck", "rejected"];

/**
 * 저장된 마지막 점검 → 목록 한 줄 요약(쿠팡 호출 0). 한 번도 시도 안 한 상품은 싣지 않는다.
 * 읽기만 실패한 상품(error_at 만 있음)도 싣는다 — 시도 시각(checkedAt ?? errorAt)이 있어야 화면 자동 점검이 매번 다시 돌지 않는다.
 * 🔴 보조 정보다 — 점검 저장소를 못 읽어도 내 상품 표는 그린다(사유는 fileIssues).
 */
function storedRowChecks(): { checks: Map<string, ProductRowCheck>; issues: string[]; due: { due: boolean; lastAt: string | null } } {
  try {
    return withCheckInputs((inputs, issues) => {
      const checks = new Map<string, ProductRowCheck>();
      for (const l of inputs.listings) {
        const s = inputs.stored.get(l.coupang_product_id);
        const attemptedAt = s?.checkedAt ?? s?.errorAt ?? null;
        if (attemptedAt === null) continue;
        const c = assembleCheck(l, inputs);
        checks.set(l.coupang_product_id, {
          needsPrice: c.price.needs,
          priceAction: c.price.action,
          priceHeadline: c.price.headline,
          rejectReason: c.reject?.reason ?? null,
          checkedAt: attemptedAt,
          sale: c.sale && c.sale.label !== "판매 상태 모름" ? { label: c.sale.label, tone: c.sale.tone } : null,
          catalogWarning: c.catalog?.losing ? c.catalog.note : null,
        });
      }
      return { checks, issues, due: checksDue(inputs.listings, inputs.stored, inputs.now) };
    });
  } catch (error) {
    // 점검 기록을 못 읽으면 자동 점검도 하지 않는다(쿠팡을 매번 읽지 않게) — 사람이 버튼으로
    return { checks: new Map(), issues: [`등록 상태·가격 점검 기록을 읽지 못했습니다 — ${message(error)}`], due: { due: false, lastAt: null } };
  }
}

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
  const empty = { all: 0, blocked: 0, alert: 0, belowFloor: 0, priceCheck: 0, rejected: 0 };
  const emptyModes = { all: 0, domestic: 0, overseas_proxy: 0, overseas_stock: 0, unknown: 0 };
  if (!env().COUPANG_VENDOR_ID) {
    return Response.json({
      ok: true, asOf: now, rows: [], counts: empty, modeCounts: emptyModes, truncated: false,
      vendorMissing: "쿠팡 업체코드가 설정되지 않아 상품을 부르지 못했습니다", violationErrors: [], alertsReason: null, fileIssues: [], coupangFetchedAt: null,
      checksDue: false, lastCheckAt: null,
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
    const stored = storedRowChecks();
    const rows = buildProductRows({
      products: list.rows,
      violations,
      openAlerts: alerts.ok ? alerts.data.filter((a) => !a.resolved) : [],
      listings: readListings(),
      costs: readCosts(),
      registrations: registrationIndex(log.records),
      floor: checkFloor,
      checks: stored.checks,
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
      fileIssues: [...new Set([listingsFileIssue(), costsFileIssue(), ...log.issues, ...stored.issues].filter((x): x is string => Boolean(x)))],
      coupangFetchedAt: fetched ? fetched.toISOString() : null,
      checksDue: stored.due.due,
      lastCheckAt: stored.due.lastAt,
    } satisfies ProductsRes);
  } catch (error) {
    return fail(`내 상품을 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
