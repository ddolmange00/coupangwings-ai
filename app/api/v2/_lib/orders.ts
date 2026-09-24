import type { ApproveRow, InquiryRow, InvoiceRow, ReturnRow } from "@/ui/src/lib/api/contract/orders";
import type { CostBook } from "../../../../lib/costs.ts";
import type { Inquiry, OrderSheet, ReturnRequest, SellerProduct } from "../../../../lib/coupangOps.ts";
import { calcMargin } from "../../../../lib/margin.ts";

/**
 * S11 #42 모양 — app/orders/page.tsx:26-108 · app/cs/page.tsx 조합을 순수 함수로(시험 대상).
 * 🔴 원가가 없으면 수익을 계산하지 않는다(추정 원가율 금지).
 */

type OrderItem = NonNullable<OrderSheet["orderItems"]>[number] & { salesPrice?: number };

export function approveRows(orders: readonly OrderSheet[], products: readonly SellerProduct[], costs: CostBook): ApproveRow[] {
  return orders.map((o) => {
    const it = o.orderItems?.[0] as OrderItem | undefined;
    const name = it?.vendorItemName ?? it?.sellerProductName ?? "—";
    const qty = it?.shippingCount ?? 1;
    const salesPrice = it?.salesPrice ?? 0;
    const matched = products.find(
      (p) => p.sellerProductName && (p.sellerProductName === it?.sellerProductName || (it?.vendorItemName ?? "").includes(p.sellerProductName)),
    );
    const costKey = matched?.sellerProductId ? String(matched.sellerProductId) : name;
    const entry = costs[costKey];
    let margin: number | null = null;
    let marginRate: number | null = null;
    if (entry && salesPrice > 0) {
      const m = calcMargin({ sellPrice: salesPrice, costPrice: entry.cost, shippingFee: entry.shipping, shippingBearer: entry.shipping > 0 ? "P" : "C" });
      margin = m.margin * qty;
      marginRate = m.marginRate;
    }
    return {
      shipmentBoxId: o.shipmentBoxId ?? 0,
      orderId: o.orderId ?? null,
      orderedAt: o.orderedAt ?? null,
      ordererName: o.ordererName ?? null,
      productName: name,
      qty,
      salesPrice,
      productStatus: matched?.statusName ?? null,
      productId: matched?.sellerProductId != null ? String(matched.sellerProductId) : null,
      cost: entry?.cost ?? null,
      margin,
      marginRate,
      snapshot: { status: o.status ?? "ACCEPT", orderedAt: o.orderedAt, items: o.orderItems },
    };
  });
}

export function invoiceRows(orders: readonly OrderSheet[]): InvoiceRow[] {
  return orders.map((o) => {
    const it = o.orderItems?.[0];
    return {
      shipmentBoxId: o.shipmentBoxId ?? 0,
      orderId: o.orderId ?? null,
      vendorItemId: it?.vendorItemId ?? null,
      productName: it?.vendorItemName ?? it?.sellerProductName ?? "—",
      qty: it?.shippingCount ?? 1,
      orderedAt: o.orderedAt ?? null,
    };
  });
}

export function inquiryRows(rows: readonly Inquiry[]): InquiryRow[] {
  return rows.map((q) => ({ inquiryId: q.inquiryId ?? null, productName: q.sellerProductName ?? "", content: q.content ?? "", inquiryAt: q.inquiryAt ?? null }));
}

const RETURN_STATUS: Readonly<Record<string, string>> = {
  RETURNS_UNCHECKED: "반품접수",
  VENDOR_WAREHOUSE_CONFIRM: "입고완료",
  REQUEST_COUPANG_CHECK: "쿠팡 확인 요청",
  RETURNS_COMPLETED: "반품완료",
};

/** 완료 전만 — 다음 행동: 반품접수 → 입고 확인 · 입고완료 → 승인(환불) */
export function returnRows(rows: readonly ReturnRequest[]): ReturnRow[] {
  return rows
    .filter((r) => r.receiptStatus !== "RETURNS_COMPLETED")
    .map((r) => ({
      receiptId: r.receiptId ?? null,
      orderId: r.orderId ?? null,
      status: r.receiptStatus ?? null,
      statusLabel: r.receiptStatus ? (RETURN_STATUS[r.receiptStatus] ?? r.receiptStatus) : "상태 모름",
      type: r.receiptType ?? null,
      reason: r.cancelReasonCategory1 ?? r.reasonCode ?? null,
      requester: r.requesterName ?? null,
      createdAt: r.createdAt ?? null,
      count: (r.returnItems ?? []).reduce((n, it) => n + (it.purchaseCount ?? 0), 0) || 1,
      items: (r.returnItems ?? []).map((it) => `${it.vendorItemName ?? "상품"} ×${it.purchaseCount ?? 1}`).join(", "),
      next: r.receiptStatus === "RETURNS_UNCHECKED" ? "confirm" : r.receiptStatus === "VENDOR_WAREHOUSE_CONFIRM" ? "approve" : null,
    }));
}

/** 경로의 숫자 id(`…/{segment}/{id}/…`) */
export function idAfter(pathname: string, segment: string): number | null {
  const parts = pathname.split("/");
  const at = parts.indexOf(segment);
  const raw = at >= 0 ? parts[at + 1] : undefined;
  return raw && /^\d{1,20}$/.test(raw) ? Number(raw) : null;
}
