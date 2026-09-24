import type { NextRequest } from "next/server";
import type { ProductRes } from "@/ui/src/lib/api/contract/products";
import { readApprovalLog } from "@/lib/approvalsLog";
import { cachedCall } from "@/lib/coupangCache";
import { costsFileIssue, readCosts } from "@/lib/costs";
import { fetchProductDetail } from "@/lib/coupangOps";
import { watchAlerts } from "@/lib/db";
import { listingsFileIssue, readListings } from "@/lib/listings";
import { fail, message } from "../../_lib/http";
import { alertRows, productIdFromPath, registrationDetail, registrationIndex, writesFor } from "../../_lib/products";

export const dynamic = "force-dynamic";

/**
 * #38 상품 상세 — 옵션(쿠팡 조회, 캐시) + 원가 + 등록 이력(approvals.log · listings.json) + 공급사 경보 + 이 상품의 쓰기 기록.
 */
export async function GET(req: NextRequest) {
  const id = productIdFromPath(req.nextUrl.pathname);
  if (!id) return fail("쿠팡 상품ID(숫자)가 필요합니다", 400);
  try {
    const detail = (await cachedCall(`products:detail:${id}`, () => fetchProductDetail(id))).data;
    const items = detail.ok
      ? (detail.data.items ?? []).map((it) => ({
          vendorItemId: it.vendorItemId != null ? String(it.vendorItemId) : null,
          itemName: it.itemName ?? "",
          modelNo: it.modelNo ?? null,
          salePrice: it.salePrice ?? null,
          quantity: it.maximumBuyCount ?? null,
        }))
      : [];
    const listings = readListings();
    const log = readApprovalLog();
    const index = registrationIndex(log.records);
    const registration = registrationDetail(id, index, listings);
    const listingsIssue = listingsFileIssue();
    const alerts = watchAlerts(500);
    const cost = readCosts()[id] ?? null;
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      sellerProductId: id,
      name: detail.ok ? (detail.data.sellerProductName ?? null) : null,
      status: detail.ok ? (detail.data.statusName ?? null) : null,
      itemsReason: detail.ok ? null : `옵션을 부르지 못했습니다 — ${detail.reason}`,
      items,
      cost: cost ? { cost: cost.cost, shipping: cost.shipping, updatedAt: cost.updatedAt } : null,
      registration,
      registrationReason: registration ? null : (listingsIssue ?? "이 앱의 등록 기록 없음(외부 등록 또는 장부 이전)"),
      alerts: alerts.ok ? alertRows(alerts.data, id, registration?.domeNo ?? null) : [],
      writes: writesFor(log.records, id, items.map((i) => i.vendorItemId).filter((v): v is string => v !== null)),
      fileIssues: [listingsIssue, costsFileIssue(), ...log.issues, alerts.ok ? null : alerts.reason].filter((x): x is string => Boolean(x)),
    } satisfies ProductRes);
  } catch (error) {
    return fail(`상품 상세를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
