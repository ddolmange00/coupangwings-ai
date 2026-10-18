import type { ApproveRow, CallCenterRow, CancelRow, DeliveryEventRow, ExchangeRow, InquiryRow, InvoiceRow, OverseasTask, ReturnRow, SheetStatus, ShippingRow } from "@/ui/src/lib/api/contract/orders";
import type { CostBook } from "../../../../lib/costs.ts";
import { COURIER_CODES, ORDER_STATUS, callCenterParent, type CallCenterInquiry, type DeliveryEvent, type ExchangeRequest, type Inquiry, type OrderSheet, type ReturnRequest, type ReturnWithdrawal, type SellerProduct } from "../../../../lib/coupangOps.ts";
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
      vendorSku: it?.externalVendorSkuCode?.trim() || null,
      qty,
      salesPrice,
      productStatus: matched?.statusName ?? null,
      productId: matched?.sellerProductId != null ? String(matched.sellerProductId) : null,
      cost: entry?.cost ?? null,
      margin,
      marginRate,
      snapshot: { status: o.status ?? "ACCEPT", orderedAt: o.orderedAt, items: o.orderItems },
      cancelItems: cancelItemsOf(o),
    };
  });
}

/** 판매자 주문 취소에 보낼 옵션·수량 — 이 묶음배송의 모든 옵션(쿠팡: 부분 취소 불가) */
export function cancelItemsOf(o: OrderSheet): { vendorItemId: number; count: number }[] {
  return (o.orderItems ?? [])
    .filter((it) => typeof it.vendorItemId === "number" && (it.shippingCount ?? 0) > 0)
    .map((it) => ({ vendorItemId: it.vendorItemId!, count: it.shippingCount! }));
}

/**
 * 등록(create)이 넣는 판매자 상품코드 — "DOMEGGOOK-{도매번호}" · 옵션 등록 "DOMEGGOOK-{도매번호}-{조합 키}" ·
 * 묶음 판매는 끝에 "@{개수}"("DOMEGGOOK-123-01@3" = 조합 01 을 3개 묶음, "DOMEGGOOK-123@2" = 옵션 없는 상품 2개 묶음)
 */
const SKU = /^DOMEGGOOK-(\d+)(?:-([^@]+))?(?:@(\d+))?$/;

/**
 * 해외 매입 판매자 상품코드(CP-28) — "OVS-{P|S}-{플랫폼}-{상품ID}[-{옵션 키}][@{개수}]". P = 구매대행 · S = 사입.
 * 예: "OVS-P-1688-123456-01@2" = 1688 상품 123456 의 옵션 01 을 2개 묶음으로 구매대행
 */
const OVS_SKU = /^OVS-([PS])-([a-z0-9]+)-([^-@]+)(?:-([^@]+))?(?:@(\d+))?$/i;

/** 판매자 상품코드의 묶음 개수 — 없으면 null(도매·해외 공통) */
export function bundleUnitsOf(sku: string | undefined): number | null {
  const m = SKU.exec(sku ?? "");
  if (m) return m[3] ? Number(m[3]) : null;
  const o = OVS_SKU.exec(sku ?? "");
  return o?.[5] ? Number(o[5]) : null;
}

type ListingLike = Pick<Listing, "coupang_product_id" | "dome_no" | "market" | "options" | "unitsPerSale"> &
  Partial<Pick<Listing, "sourcingMode" | "sourcePlatform" | "sourceItemId" | "sourceUrl">>;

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

/** 해외 판매처 상품 주소 — ID 만으로 만들 수 있는 플랫폼만. 테무는 주소에 상품 이름 조각이 들어가 장부 원문(sourceUrl)이 필요하다 */
export function overseasItemUrl(platform: string, itemId: string): string | null {
  const id = encodeURIComponent(itemId);
  switch (platform.toLowerCase()) {
    case "1688":
      return `https://detail.1688.com/offer/${id}.html`;
    case "aliexpress":
      return `https://www.aliexpress.com/item/${id}.html`;
    case "taobao":
      return `https://item.taobao.com/item.htm?id=${id}`;
    default:
      return null;
  }
}

/** 전화번호 대조용 — 숫자만, 국가번호 82 는 0 으로("+82-10-1234-5678" = "010-1234-5678") */
export function phoneKey(raw: string | null | undefined): string {
  const d = (raw ?? "").replace(/\D/g, "");
  return d.startsWith("82") ? `0${d.slice(2).replace(/^0/, "")}` : d;
}

/**
 * 해외 매입 주문의 할 일(CP-28) — 순수 함수(시험 대상). 🔴 자동 구매·결제는 없다 — 사람이 해외 판매처에서 산다.
 * 구매대행 통관(2026-02-02~, 관세청 — 언론 보도 근거·원문 미조회): 수하인 성명·전화·우편번호가 PCC 등록 정보와 모두 같아야 반출된다.
 *   이 앱은 PCC 등록 정보를 볼 수 없다 — 발주서 안에서 보이는 불일치(주문자 ≠ 수취인 · 통관용 전화 ≠ 수취인 전화)만 경고하고, 우편번호는 안내만 한다.
 */
export function overseasTaskOf(
  o: OrderSheet,
  listings: readonly ListingLike[],
  /** 박스에 품목이 여럿이면 그 품목(shipmentBoxId·vendorItemId 로 찾은 것). 생략하면 첫 품목 — 화면 행과 같은 규칙 */
  item: NonNullable<OrderSheet["orderItems"]>[number] | undefined = o.orderItems?.[0],
): OverseasTask | null {
  const it = item;
  const m = OVS_SKU.exec(it?.externalVendorSkuCode ?? "");
  if (!m) return null;
  const mode = m[1]!.toUpperCase() === "P" ? "overseas_proxy" : "overseas_stock";
  const platform = m[2]!.toLowerCase();
  const itemId = m[3]!;
  const optionKey = m[4] ?? null;
  const bundleUnits = m[5] ? Number(m[5]) : null;
  const listing =
    listings.find((l) => l.sourceItemId === itemId && (it?.sellerProductId == null || l.coupang_product_id === String(it.sellerProductId))) ??
    listings.find((l) => l.sourceItemId === itemId) ??
    (it?.sellerProductId != null ? listings.find((l) => l.coupang_product_id === String(it.sellerProductId)) : undefined);
  const per = bundleUnits ?? listing?.unitsPerSale ?? null;
  const ordered = it?.shippingCount ?? 1;
  const qty = ordered * (per ?? 1);
  const qtyNote = per == null || per === 1 ? `쿠팡 주문 ${ordered}개` : `쿠팡 주문 ${ordered}건 × ${bundleUnits ? `${per}개 묶음` : `한 건 ${per}개`}`;
  const optionLabel = optionKey ? (listing?.options?.find((x) => x.key === optionKey)?.label ?? null) : null;
  const built = overseasItemUrl(platform, itemId);
  const url = listing?.sourceUrl || built;
  const urlNote = url ? null : `${platform} 상품 주소를 ID 만으로 만들 수 없습니다 — 등록 장부에 매입처 주소가 없습니다. 판매처에서 상품 ${itemId} 를 직접 찾으십시오`;
  const base = { mode, platform, itemId, url, urlNote, optionKey, optionLabel, qty, qtyNote } as const;

  if (mode === "overseas_stock") {
    return { ...base, customs: null, warnings: [], note: "사입 상품 — 국내 재고에서 출고합니다(해외 발주 없음). 포장해 보낸 뒤 송장을 등록하십시오." };
  }

  const dto = o.overseaShippingInfoDto;
  const r = o.receiver;
  const pcc = dto?.personalCustomsClearanceCode?.trim() || null;
  const oneTimePccc = dto?.oneTimePccc?.trim() || null;
  const phone = dto?.ordererPhoneNumber?.trim() || null;
  const recipientName = r?.name?.trim() || null;
  const warnings: string[] = [];
  if (!pcc && !oneTimePccc) warnings.push("개인통관고유부호가 발주서에 없습니다 — 통관할 수 없습니다. 고객에게 요청하십시오");
  if (!phone) warnings.push("통관용 전화번호(ordererPhoneNumber)가 발주서에 없습니다 — 안심번호는 통관에 쓸 수 없습니다(특송고시 별표3 ⑩)");
  if (!recipientName) warnings.push("발주서에 수취인 이름이 없습니다 — 쿠팡 Wing 에서 확인하십시오");
  if (recipientName && o.ordererName && o.ordererName.trim() !== recipientName) {
    warnings.push(`주문자(${o.ordererName.trim()})와 수취인(${recipientName})이 다릅니다 — 고객이 넣은 통관부호가 수취인 명의가 아니면 통관이 보류됩니다`);
  }
  if (phone && r?.receiverNumber && phoneKey(phone) !== phoneKey(r.receiverNumber)) {
    warnings.push("통관용 전화번호와 수취인 연락처가 다릅니다 — 통관부호 등록 전화와 수하인 전화가 다르면 통관이 보류됩니다");
  }
  warnings.push("통관부호 등록 정보(성명·전화·우편번호)와 수하인 정보가 모두 같아야 반출됩니다(2026-02-02~) — 이 앱은 등록 정보를 볼 수 없어 우편번호를 대조하지 못합니다");
  return {
    ...base,
    customs: {
      pcc,
      oneTimePccc,
      recipientName,
      phone,
      postCode: r?.postCode?.trim() || null,
      address: [r?.addr1, r?.addr2].filter(Boolean).join(" ") || null,
    },
    warnings,
    note: "구매대행 — 해외 판매처에서 직접 구매해 배대지로 보내십시오(자동 구매·결제 없음). 통관부호·통관용 전화는 배대지 신청에만 쓰십시오. 국내 송장이 나오면 아래에 등록하십시오.",
  };
}

/**
 * 박스의 품목 하나 — (shipmentBoxId, vendorItemId) 가 둘 다 맞는 품목만. 못 찾으면 null(첫 품목으로 바꿔 치지 않는다).
 * 송장 등록 뒤처리(사입 출고·구매대행 발송)가 다른 품목의 코드·수량을 쓰지 않게.
 */
export function sheetItemOf(
  sheets: readonly OrderSheet[],
  shipmentBoxId: number,
  vendorItemId: number,
): { sheet: OrderSheet; item: NonNullable<OrderSheet["orderItems"]>[number] } | null {
  const sheet = sheets.find((o) => o.shipmentBoxId === shipmentBoxId);
  const item = sheet?.orderItems?.find((it) => it.vendorItemId === vendorItemId);
  return sheet && item ? { sheet, item } : null;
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
      vendorSku: it?.externalVendorSkuCode?.trim() || null,
      qty: it?.shippingCount ?? 1,
      orderedAt: o.orderedAt ?? null,
      purchase: purchaseOf(it, listings),
      receiver: receiverOf(o),
      overseasTask: overseasTaskOf(o, listings),
      cancelItems: cancelItemsOf(o),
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
/** 반품 한 건의 화면 줄 — 목록(returnRows)과 단건 다시 읽기(GET /api/v2/cs/returns/{id})가 같은 모양을 쓴다 */
export function returnRowOf(r: ReturnRequest): ReturnRow {
  return {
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
    // 회수 송장(수기 회수)은 반품접수 상태에서만 받는다(명세 returns/upload-a-pickup-waybill)
    canPickup: r.receiptStatus === "RETURNS_UNCHECKED",
  };
}

export function returnRows(rows: readonly ReturnRequest[]): ReturnRow[] {
  return rows.filter((r) => r.receiptStatus !== "RETURNS_COMPLETED").map(returnRowOf);
}

/** 경로의 숫자 id(`…/{segment}/{id}/…`) */
export function idAfter(pathname: string, segment: string): number | null {
  const parts = pathname.split("/");
  const at = parts.indexOf(segment);
  const raw = at >= 0 ? parts[at + 1] : undefined;
  return raw && /^\d{1,20}$/.test(raw) ? Number(raw) : null;
}

const CANCEL_STATUS: Readonly<Record<string, string>> = {
  RELEASE_STOP_UNCHECKED: "출고중지 요청",
  RETURNS_UNCHECKED: "취소 접수",
  VENDOR_WAREHOUSE_CONFIRM: "입고완료",
  REQUEST_COUPANG_CHECK: "쿠팡 확인 요청",
  RETURNS_COMPLETED: "취소 완료",
};

/**
 * 고객 취소 요청 — 판매자가 답할 것만(명세 shipments/processing-release-stop 조건):
 *   RELEASE_STOP_UNCHECKED 또는 RETURNS_UNCHECKED + 옵션 releaseStatus "N"(아직 출고 안 함). 이미 처리된 것·완료는 뺀다.
 *   고객이 철회한 접수(반품 철회 이력)도 뺀다.
 */
export function cancelRows(rows: readonly ReturnRequest[], withdrawn: ReadonlySet<number> = new Set()): CancelRow[] {
  return rows
    .filter((r) => r.receiptStatus !== "RETURNS_COMPLETED" && !(r.receiptId != null && withdrawn.has(r.receiptId)))
    .map((r) => {
      const notShipped = (r.returnItems ?? []).some((it) => it.releaseStatus === "N");
      const pending = !r.releaseStopStatus || r.releaseStopStatus === "미처리";
      const decide = pending && (r.receiptStatus === "RELEASE_STOP_UNCHECKED" || (r.receiptStatus === "RETURNS_UNCHECKED" && notShipped));
      const count = r.cancelCountSum ?? ((r.returnItems ?? []).reduce((n, it) => n + (it.cancelCount ?? it.purchaseCount ?? 0), 0) || 1);
      return {
        receiptId: r.receiptId ?? null,
        orderId: r.orderId ?? null,
        status: r.receiptStatus ?? null,
        statusLabel: r.receiptStatus ? (CANCEL_STATUS[r.receiptStatus] ?? r.receiptStatus) : "상태 모름",
        releaseStopStatus: r.releaseStopStatus ?? null,
        reason: r.cancelReason ?? r.reasonCodeText ?? r.cancelReasonCategory1 ?? r.reasonCode ?? null,
        requester: r.requesterName ?? null,
        createdAt: r.createdAt ?? null,
        count,
        items: (r.returnItems ?? []).map((it) => `${it.vendorItemName ?? "상품"} ×${it.cancelCount ?? it.purchaseCount ?? 1}`).join(", "),
        next: decide ? ("decide" as const) : null,
      };
    });
}

/** 반품 철회 이력의 접수번호 */
export function withdrawnIds(rows: readonly ReturnWithdrawal[]): Set<number> {
  return new Set(rows.map((w) => w.cancelId).filter((x): x is number => typeof x === "number"));
}

const EXCHANGE_STATUS: Readonly<Record<string, string>> = { RECEIPT: "접수", PROGRESS: "진행", SUCCESS: "완료", REJECT: "거부", CANCEL: "철회" };

/** 교환 요청 — 끝난 것(완료·거부·철회)은 뺀다. 할 수 있는 일은 쿠팡이 준 rejectable·successable 그대로 */
export function exchangeRows(rows: readonly ExchangeRequest[]): ExchangeRow[] {
  return rows
    .filter((x) => x.exchangeId != null && !["SUCCESS", "REJECT", "CANCEL"].includes(String(x.exchangeStatus ?? "")))
    .map((x) => ({
      exchangeId: x.exchangeId!,
      orderId: x.orderId ?? null,
      status: x.exchangeStatus ?? null,
      statusLabel: x.exchangeStatusLabel ?? (x.exchangeStatus ? (EXCHANGE_STATUS[x.exchangeStatus] ?? x.exchangeStatus) : "상태 모름"),
      collectLabel: x.collectStatusLabel ?? x.collectStatus ?? null,
      reason: x.reasonCodeText ?? x.reasonEtcDetail ?? x.reasonCode ?? null,
      createdAt: x.createdAt ?? null,
      items: (x.exchangeItemDtoV1s ?? []).map((it) => `${it.vendorItemName ?? "상품"}${it.targetItemName ? ` → ${it.targetItemName}` : ""} ×${it.quantity ?? 1}`).join(", "),
      canConfirm: x.successable === true,
      canReject: x.rejectable === true,
      // 회수 송장은 회수 전(접수·진행)에만 — 회수 완료 표시가 있으면 뺀다
      canPickup: ["RECEIPT", "PROGRESS"].includes(String(x.exchangeStatus ?? "")) && !/완료|COMPLETE|COLLECTED/i.test(`${x.collectStatus ?? ""} ${x.collectStatusLabel ?? ""}`),
    }));
}

/** 쿠팡 고객센터 문의 — 답변 필요(NO_ANSWER) 먼저, 미확인(TRANSFER)은 확인만. 같은 문의가 둘에 다 있으면 답변으로 */
export function callCenterRows(noAnswer: readonly CallCenterInquiry[], transfer: readonly CallCenterInquiry[]): CallCenterRow[] {
  const seen = new Set<number>();
  const out: CallCenterRow[] = [];
  const push = (q: CallCenterInquiry, kind: "answer" | "confirm") => {
    if (q.inquiryId == null || seen.has(q.inquiryId)) return;
    seen.add(q.inquiryId);
    const parent = callCenterParent(q);
    const askLine = [...(q.replies ?? [])].reverse().find((r) => r.answerType === "csAgent" && r.content)?.content ?? null;
    out.push({
      inquiryId: q.inquiryId,
      orderId: q.orderId ?? null,
      itemName: q.itemName ?? "",
      content: q.content ?? "",
      ask: askLine,
      inquiryAt: q.inquiryAt ?? null,
      kind: kind === "answer" && parent != null ? "answer" : "confirm",
      parentAnswerId: parent,
    });
  };
  noAnswer.forEach((q) => push(q, "answer"));
  transfer.forEach((q) => push(q, "confirm"));
  return out;
}

// --- 배송중(배송지시 · 배송중) — 송장 수정 · 배송 이력 · 장기 미배송 완료 ---------------------------------

const STATUS_LABEL: Readonly<Record<string, string>> = Object.fromEntries(ORDER_STATUS.map((x) => [x.code, x.label]));
const norm = (s: string) => s.replace(/\s/g, "");

/** 발주서의 택배사 이름 → 송장 코드(쿠팡은 이름만 준다). "CJ 대한통운"·"롯데택배(구 현대)" 같은 표기 차이를 공백 무시·포함으로 맞춘다 */
export function courierCodeOf(name: string | null | undefined): string | null {
  const n = name ? norm(name) : "";
  if (!n) return null;
  return COURIER_CODES.find((c) => norm(c.name) === n || n.includes(norm(c.name)) || norm(c.name).includes(n))?.code ?? (/현대/.test(n) ? "HYUNDAI" : null);
}

/** 장기 미배송 — 배송지시 뒤 30일이 넘은 배송지시·배송중 주문만 쿠팡이 배송완료 처리를 받는다(명세) */
export const LONG_TERM_DAYS = 30;

export function shippingRows(orders: readonly OrderSheet[], now = new Date()): ShippingRow[] {
  return orders.map((o) => {
    const it = o.orderItems?.[0];
    const since = o.inTrasitDateTime ?? o.orderedAt ?? null;
    const t = since ? Date.parse(since) : NaN;
    const days = Number.isNaN(t) ? null : Math.floor((now.getTime() - t) / 86_400_000);
    return {
      shipmentBoxId: o.shipmentBoxId ?? 0,
      orderId: o.orderId ?? null,
      vendorItemId: it?.vendorItemId ?? null,
      productName: it?.vendorItemName ?? it?.sellerProductName ?? "—",
      vendorSku: it?.externalVendorSkuCode?.trim() || null,
      qty: it?.shippingCount ?? 1,
      status: o.status ?? null,
      statusLabel: o.status ? (STATUS_LABEL[o.status] ?? o.status) : "상태 모름",
      orderedAt: o.orderedAt ?? null,
      inTransitAt: o.inTrasitDateTime ?? null,
      courierName: o.deliveryCompanyName?.trim() || null,
      courierCode: courierCodeOf(o.deliveryCompanyName),
      invoiceNumber: o.invoiceNumber?.trim() || null,
      daysSinceShip: days,
      longTerm: days !== null && days > LONG_TERM_DAYS,
    };
  });
}

/** 발주서 단건 다시 읽기 — 지금 상태 한 줄 */
export function sheetStatusOf(o: OrderSheet): SheetStatus {
  return {
    shipmentBoxId: o.shipmentBoxId ?? null,
    status: o.status ?? null,
    statusLabel: o.status ? (STATUS_LABEL[o.status] ?? o.status) : "상태 모름",
    courierName: o.deliveryCompanyName?.trim() || null,
    invoiceNumber: o.invoiceNumber?.trim() || null,
    inTransitAt: o.inTrasitDateTime ?? null,
    deliveredAt: o.deliveredDate ?? null,
  };
}

/** 배송 이력 — 시각 순(오래된 것 먼저) */
export function deliveryEventRows(events: readonly DeliveryEvent[]): DeliveryEventRow[] {
  return events
    .map((e) => ({ status: e.deliveryStatus ?? null, label: e.deliveryStatusDesc ?? (e.deliveryStatus ? (STATUS_LABEL[e.deliveryStatus] ?? e.deliveryStatus) : "상태 모름"), at: e.updatedAt ?? null }))
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}
