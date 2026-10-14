import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { ProductDeleteRes, ProductDeleteStep, ProductRes } from "@/ui/src/lib/api/contract/products";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { readApprovalLog, withApprovalLog } from "@/lib/approvalsLog";
import { cachedCall, invalidate } from "@/lib/coupangCache";
import { costsFileIssue, readCosts } from "@/lib/costs";
import { deleteProduct, fetchProductDetail, stopItemSale } from "@/lib/coupangOps";
import { DB_PATH, watchAlerts } from "@/lib/db";
import { deleteStoredCheck } from "@/lib/listingCheckStore";
import { listingsFileIssue, markListingDeleted, readListings } from "@/lib/listings";
import { readDraft, recordReview } from "@/lib/productDraft";
import { OPEN_ORDER_STATUSES, isAlreadyStopped, planProductRemoval } from "@/lib/productRemoval";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, message, openReadOnly, workerName } from "../../_lib/http";
import { alertRows, productIdFromPath, registrationDetail, registrationIndex, writesFor } from "../../_lib/products";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * 이 상품 옵션의 진행 중 주문 줄 수(운영 원장 ops_order_line — 최근 적재분). 표가 없거나 못 읽으면 null(모름 ≠ 0).
 */
function openOrderCount(vendorItemIds: readonly string[]): number | null {
  if (vendorItemIds.length === 0) return 0;
  const db = openReadOnly();
  if (!db) return null;
  try {
    const marks = vendorItemIds.map(() => "?").join(",");
    const statuses = OPEN_ORDER_STATUSES.map(() => "?").join(",");
    const row = db
      .prepare(`SELECT COUNT(*) AS n FROM ops_order_line WHERE CAST(vendor_item_id AS TEXT) IN (${marks}) AND status IN (${statuses})`)
      .get(...vendorItemIds, ...OPEN_ORDER_STATUSES) as { n: number } | undefined;
    return row ? Number(row.n) : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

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
    const vendorItemIds = items.map((i) => i.vendorItemId).filter((v): v is string => v !== null);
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
      writes: writesFor(log.records, id, vendorItemIds),
      fileIssues: [listingsIssue, costsFileIssue(), ...log.issues, alerts.ok ? null : alerts.reason].filter((x): x is string => Boolean(x)),
      openOrders: detail.ok ? openOrderCount(vendorItemIds) : null,
    } satisfies ProductRes);
  } catch (error) {
    return fail(`상품 상세를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}

/** 판매중지 사이 쉬는 시간 — 연타 429 를 피한다(가격 변경 라우트와 같은 규율) */
const PAUSE_MS = 250;

/**
 * #42 상품 삭제 — 🔴 되돌릴 수 없는 쿠팡 쓰기. 본문 { confirm: 상품ID } 가 경로의 상품ID 와 같아야 한다.
 * 순서(lib/productRemoval.ts): 쿠팡 상품을 **새로**(캐시 없이) 읽어 상태 확인 → 승인대기중·임시저장중이면 409 →
 *   옵션ID 가 있는 옵션을 모두 판매중지(이미 중지면 통과) → 상품 삭제 → 이 앱 장부 표시(listings.json deletedAt · 점검 행 삭제 ·
 *   초안 '등록됨' → '승인'으로 되돌려 고친 뒤 다시 등록할 수 있게).
 * 판매중지가 하나라도 실패하면 삭제하지 않는다. 쿠팡이 삭제를 거절하면 옵션은 판매중지 상태로 남고 그 사실을 돌려준다.
 * 모든 쿠팡 쓰기는 approvals.log 에 시도 → 결과로 남는다(item-stop · product-delete).
 */
export async function DELETE(req: NextRequest) {
  const id = productIdFromPath(req.nextUrl.pathname);
  if (!id) return fail("쿠팡 상품ID(숫자)가 필요합니다", 400);
  let body: { confirm?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다 — { confirm: 쿠팡 상품ID }", 400);
  }
  if (String(body.confirm ?? "").trim() !== id) return fail(`확인용 상품ID 가 다릅니다 — 삭제할 상품ID(${id})를 그대로 적어야 합니다`, 400);
  const worker = await workerName();
  try {
    // 캐시를 쓰지 않는다 — 몇 분 전 상태로 삭제 가능 여부를 판단하면 안 된다
    const read = await fetchProductDetail(id);
    if (!read.ok) return fail(`쿠팡 상품을 읽지 못해 삭제하지 않았습니다 — ${read.reason}`, 502);
    const plan = planProductRemoval(read.data);
    if (!plan.ok) return fail(plan.reason, 409);

    const listing = readListings().find((l) => l.coupang_product_id === id) ?? null;
    const steps: ProductDeleteStep[] = [];
    const warnings: string[] = [];
    let stopped = 0;
    for (const [i, vendorItemId] of plan.stop.entries()) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      const r = await withApprovalLog({ action: "item-stop", worker, target: vendorItemId, extra: { sellerProductId: id, why: "product-delete" } }, () => stopItemSale(vendorItemId));
      const already = !r.ok && isAlreadyStopped(r.reason);
      if (r.ok || already) stopped += 1;
      steps.push({ kind: "stop", target: vendorItemId, ok: r.ok || already, text: r.ok ? "판매중지" : already ? `이미 판매중지 — ${r.reason}` : `판매중지 실패 — ${r.reason}` });
    }
    invalidate("products");
    invalidate("home");
    const stopFailed = steps.filter((s) => s.kind === "stop" && !s.ok);
    if (stopFailed.length) {
      return Response.json({
        ok: true,
        asOf: new Date().toISOString(),
        sellerProductId: id,
        deleted: false,
        stopped,
        steps,
        reason: `옵션 ${stopFailed.length}개를 판매중지하지 못해 삭제하지 않았습니다 — ${stopFailed[0]!.text}${stopped ? ` (판매중지된 옵션 ${stopped}개는 그대로 중지 상태)` : ""}`,
        draftReopened: null,
        warnings,
      } satisfies ProductDeleteRes);
    }

    if (plan.stop.length) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    const del = await withApprovalLog(
      {
        action: "product-delete",
        worker,
        target: id,
        before: { status: read.data.statusName ?? null, name: read.data.sellerProductName ?? null, items: (read.data.items ?? []).map((it) => ({ vendorItemId: it.vendorItemId ?? null, itemName: it.itemName ?? null, salePrice: it.salePrice ?? null })), listing },
      },
      () => deleteProduct(id),
    );
    steps.push({ kind: "delete", target: id, ok: del.ok, text: del.ok ? "쿠팡에서 삭제됨" : `쿠팡이 삭제를 거절 — ${del.reason}` });
    if (!del.ok) {
      return Response.json({
        ok: true,
        asOf: new Date().toISOString(),
        sellerProductId: id,
        deleted: false,
        stopped,
        steps,
        reason: `${stopped ? `옵션 ${stopped}개는 판매중지됐지만 ` : ""}쿠팡이 삭제를 거절했습니다 — ${del.reason}${stopped ? " · 판매중지 상태라 노출·주문은 멈춥니다" : ""}`,
        draftReopened: null,
        warnings,
      } satisfies ProductDeleteRes);
    }

    // ── 이 앱 장부 — 쿠팡 쪽은 이미 삭제됐다. 여기 실패는 경고로만(삭제 사실을 되돌리지 않는다) ──
    try {
      const marked = markListingDeleted(id, worker);
      steps.push({ kind: "ledger", target: id, ok: true, text: marked ? "등록 장부에 삭제 표시(주문 발주 연결은 남김)" : "이 앱의 등록 장부에 없는 상품" });
    } catch (error) {
      warnings.push(`등록 장부(listings.json)에 삭제 표시를 못 했습니다 — ${message(error)} · 감시·점검이 계속 이 상품을 볼 수 있습니다`);
    }
    const checkIssue = deleteStoredCheck(id);
    if (checkIssue) warnings.push(checkIssue);
    let draftReopened: string | null = null;
    if (listing?.draftId) {
      const db = new DatabaseSync(DB_PATH);
      try {
        db.exec("PRAGMA busy_timeout = 15000");
        ensureSourcingSchema(db);
        const draft = readDraft(db, listing.draftId);
        if (draft?.status === "listed") {
          const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
          const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
          recordReview(db, draft.id, "approved", `${prior}🗑 쿠팡 상품 삭제 (${stamp}${worker ? ` · ${worker}` : ""}) — 상품ID ${id} · 고친 뒤 다시 등록할 수 있습니다`);
          draftReopened = draft.id;
          const saved = readDraft(db, draft.id);
          if (saved) refreshDraftFile(db, saved);
        } else if (draft) {
          warnings.push(`초안 상태가 '${draft.status}' 라 되돌리지 않았습니다(등록됨일 때만 승인으로 되돌린다)`);
        }
      } catch (error) {
        warnings.push(`초안을 승인 상태로 되돌리지 못했습니다 — ${message(error)}`);
      } finally {
        db.close();
      }
    }
    invalidate("products");
    invalidate("home");
    invalidate("sourcing");
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      sellerProductId: id,
      deleted: true,
      stopped,
      steps,
      reason: null,
      draftReopened,
      warnings,
    } satisfies ProductDeleteRes);
  } catch (error) {
    return fail(`삭제 요청을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
}
