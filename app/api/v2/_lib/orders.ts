import type { ApproveRow, InquiryRow, InvoiceRow, ReturnRow } from "@/ui/src/lib/api/contract/orders";
import type { CostBook } from "../../../../lib/costs.ts";
import type { Inquiry, OrderSheet, ReturnRequest, SellerProduct } from "../../../../lib/coupangOps.ts";
import { calcMargin } from "../../../../lib/margin.ts";
import type { Listing } from "../../../../lib/listings.ts";
import { supplyPageUrl } from "../../../../lib/sourcingLinks.ts";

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
    // 묶음 아이템은 장부에 1개 원가가 있다(create 묶음 모드) — 판매자 상품코드의 개수로 곱한다
    const units = bundleUnitsOf((it as { externalVendorSkuCode?: string } | undefined)?.externalVendorSkuCode) ?? 1;
    let margin: number | null = null;
    let marginRate: number | null = null;
    if (entry && salesPrice > 0) {
      const m = calcMargin({ sellPrice: salesPrice, costPrice: entry.cost * units, shippingFee: entry.shipping, shippingBearer: entry.shipping > 0 ? "P" : "C" });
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

/**
 * 등록(create)이 넣는 판매자 상품코드 — "DOMEGGOOK-{도매번호}" · 옵션 등록 "DOMEGGOOK-{도매번호}-{조합 키}" ·
 * 묶음 판매는 끝에 "@{개수}"("DOMEGGOOK-123-01@3" = 조합 01 을 3개 묶음, "DOMEGGOOK-123@2" = 옵션 없는 상품 2개 묶음)
 */
const SKU = /^DOMEGGOOK-(\d+)(?:-([^@]+))?(?:@(\d+))?$/;

/** 판매자 상품코드의 묶음 개수 — 없으면 null */
export function bundleUnitsOf(sku: string | undefined): number | null {
  const m = SKU.exec(sku ?? "");
  return m?.[3] ? Number(m[3]) : null;
}

type ListingLike = Pick<Listing, "coupang_product_id" | "dome_no" | "market" | "options" | "unitsPerSale">;

/** 발주 안내 한 건 — 판매자 상품코드 + 등록 장부(시장·한 건 개수·옵션 이름). 순수 함수(시험 대상) */
export function purchaseOf(it: NonNullable<OrderSheet["orderItems"]>[number] | undefined, listings: readonly ListingLike[]): InvoiceRow["purchase"] {
  const m = SKU.exec(it?.externalVendorSkuCode ?? "");
  if (!m) return null;
  const domeNo = m[1]!;
  const optionKey = m[2] ?? null;
  const bundleUnits = m[3] ? Number(m[3]) : null;
  const listing = listings.find((l) => l.dome_no === domeNo && (it?.sellerProductId == null || l.coupang_product_id === String(it.sellerProductId)))
    ?? listings.find((l) => l.dome_no === domeNo);
  const market = listing?.market === "dome" ? "dome" : "supply";
  // 묶음 아이템이면 코드의 개수, 아니면 등록 장부의 한 건 개수
  const per = bundleUnits ?? listing?.unitsPerSale ?? null;
  const ordered = it?.shippingCount ?? 1;
  return {
    domeNo,
    market,
    url: supplyPageUrl(domeNo, market),
    optionKey,
    optionLabel: optionKey ? (listing?.options?.find((o) => o.key === optionKey)?.label ?? null) : null,
    qty: ordered * (per ?? 1),
    qtyNote: per == null
      ? `쿠팡 주문 ${ordered}개 — 등록 장부에 한 건 구성 개수가 없습니다(2026-10-01 이전 등록) · 쿠팡 상품의 수량 옵션을 확인하십시오`
      : per === 1
        ? `쿠팡 주문 ${ordered}개`
        : `쿠팡 주문 ${ordered}건 × ${bundleUnits ? `${per}개 묶음` : `한 건 ${per}개`}`,
  };
}

/** 수취인 — 공급사에는 안심번호를 준다(실번호 receiverNumber 는 쓰지 않는다) */
export function receiverOf(o: OrderSheet): InvoiceRow["receiver"] {
  const r = o.receiver;
  if (!r?.name) return null;
  return {
    name: r.name,
    phone: r.safeNumber ?? "",
    postCode: r.postCode ?? "",
    address: [r.addr1, r.addr2].filter(Boolean).join(" "),
    message: o.parcelPrintMessage ?? "",
  };
}

export function invoiceRows(orders: readonly OrderSheet[], listings: readonly ListingLike[] = []): InvoiceRow[] {
  return orders.map((o) => {
    const it = o.orderItems?.[0];
    return {
      shipmentBoxId: o.shipmentBoxId ?? 0,
      orderId: o.orderId ?? null,
      vendorItemId: it?.vendorItemId ?? null,
      productName: it?.vendorItemName ?? it?.sellerProductName ?? "—",
      qty: it?.shippingCount ?? 1,
      orderedAt: o.orderedAt ?? null,
      purchase: purchaseOf(it, listings),
      receiver: receiverOf(o),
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
