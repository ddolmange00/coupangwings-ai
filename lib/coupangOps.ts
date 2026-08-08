import { coupangGet, type CoupangResult } from "./coupang";
import { env } from "./env";

/**
 * 쿠팡 운영 API 모음 — 주문·반품·문의·상품·정산.
 *
 * 🔴 엔드포인트마다 날짜 형식이 다르다(RESEARCH §2.0.3 실측). 여기서 흡수한다.
 *   발주서   yyyy-MM-dd+09:00   ⚠️ 공식 문서 예시(T01:23+09:00)는 400 이 난다
 *   반품     yyyy-MM-ddTHH:mm   타임존 없이
 *   문의     yyyy-MM-dd         기간 7일 이하(경계 포함)
 *   정산     yyyy-MM-dd         To 는 어제 이하
 */

const vendorId = () => env().COUPANG_VENDOR_ID ?? "";

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

/** 발주서용: `2026-08-01+09:00` (시간부 없이 날짜+타임존). '+' 만 인코딩한다. */
const orderDate = (d: Date) => `${ymd(d)}%2B09:00`;

// --- 발주서 --------------------------------------------------------------

export const ORDER_STATUS = [
  { code: "ACCEPT", label: "결제완료" },
  { code: "INSTRUCT", label: "상품준비중" },
  { code: "DEPARTURE", label: "배송지시" },
  { code: "DELIVERING", label: "배송중" },
  { code: "FINAL_DELIVERY", label: "배송완료" },
] as const;

export interface OrderSheet {
  shipmentBoxId?: number;
  orderId?: number;
  orderedAt?: string;
  ordererName?: string;
  status?: string;
  shippingPrice?: number;
  orderItems?: {
    sellerProductName?: string;
    vendorItemName?: string;
    shippingCount?: number;
    salesPrice?: number;
  }[];
}

export async function fetchOrders(
  status: string,
  days = 7,
): Promise<CoupangResult<{ data: OrderSheet[] }>> {
  return coupangGet(
    `/v2/providers/openapi/apis/api/v5/vendors/${vendorId()}/ordersheets`,
    `createdAtFrom=${orderDate(daysAgo(days))}&createdAtTo=${orderDate(new Date())}&status=${status}`,
  );
}

// --- 반품 / 취소 ----------------------------------------------------------

export interface ReturnRequest {
  receiptId?: number;
  orderId?: number;
  receiptStatus?: string;
  receiptType?: string;
  requesterName?: string;
  createdAt?: string;
  reasonCode?: string;
  cancelReasonCategory1?: string;
  returnItems?: { vendorItemName?: string; purchaseCount?: number }[];
}

export async function fetchReturns(
  days = 7,
): Promise<CoupangResult<{ data: ReturnRequest[] }>> {
  // ⚠️ 반품은 타임존 없이 yyyy-MM-ddTHH:mm
  return coupangGet(
    `/v2/providers/openapi/apis/api/v6/vendors/${vendorId()}/returnRequests`,
    `searchType=timeFrame&createdAtFrom=${ymd(daysAgo(days))}T00:00&createdAtTo=${ymd(new Date())}T23:59`,
  );
}

// --- 고객문의 -------------------------------------------------------------

export interface Inquiry {
  inquiryId?: number;
  productId?: number;
  sellerProductName?: string;
  content?: string;
  inquiryAt?: string;
  buyerEmail?: string;
  answeredAt?: string;
  commentDtoList?: { content?: string; inquiryAnswerAt?: string }[];
}

/** ⚠️ 기간이 7일을 넘으면 400. 경계 포함이라 6일 전까지만 조회한다. */
export async function fetchInquiries(
  answeredType: "ALL" | "ANSWERED" | "NOANSWER" = "NOANSWER",
): Promise<CoupangResult<{ data: { content?: Inquiry[] } }>> {
  const v = vendorId();
  return coupangGet(
    `/v2/providers/openapi/apis/api/v5/vendors/${v}/onlineInquiries`,
    `vendorId=${v}&answeredType=${answeredType}&inquiryStartAt=${ymd(daysAgo(6))}&inquiryEndAt=${ymd(new Date())}`,
  );
}

// --- 상품 -----------------------------------------------------------------

export interface SellerProduct {
  sellerProductId?: number;
  sellerProductName?: string;
  displayCategoryCode?: number;
  statusName?: string;
  brand?: string;
  createdAt?: string;
}

export async function fetchProducts(
  max = 50,
): Promise<CoupangResult<{ data: SellerProduct[] }>> {
  return coupangGet(
    "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products",
    `vendorId=${vendorId()}&maxPerPage=${max}`,
  );
}

export const VIOLATION_TYPES = [
  { code: "NO_VA_V2", label: "상품정보 검증 필요", severity: "노출제한" },
  { code: "MOTA_V2", label: "필수 구매옵션 미입력", severity: "노출제한" },
  { code: "ATTR", label: "옵션 수정 필요", severity: "노출낮음" },
] as const;

/** 🔴 노출 제한 진단 — 지금 돈이 새고 있는데 셀러는 모르는 상태를 찾아낸다 */
export async function fetchViolations(
  type: string,
): Promise<CoupangResult<{ data: SellerProduct[] }>> {
  return coupangGet(
    "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products",
    `vendorId=${vendorId()}&maxPerPage=50&violationTypes=${type}`,
  );
}

// --- 정산 -----------------------------------------------------------------

export interface RevenueItem {
  recognitionDate?: string;
  orderId?: number;
  vendorItemId?: number;
  productName?: string;
  quantity?: number;
  salePrice?: number;
  saleAmount?: number;
  /** 판매수수료 */
  serviceFee?: number;
  /** 판매수수료 부가세 */
  serviceFeeVat?: number;
  settlementAmount?: number;
  saleType?: string;
}

/** ⚠️ To 는 어제 이하여야 한다. 오늘을 넣으면 400. */
export async function fetchRevenue(
  days = 30,
): Promise<CoupangResult<{ data: RevenueItem[] }>> {
  const v = vendorId();
  return coupangGet(
    "/v2/providers/openapi/apis/api/v1/revenue-history",
    `vendorId=${v}&recognitionDateFrom=${ymd(daysAgo(days))}&recognitionDateTo=${ymd(daysAgo(1))}&token=`,
  );
}

export interface PayoutItem {
  settlementDate?: string;
  paymentDate?: string;
  settlementType?: string;
  saleAmount?: number;
  serviceFee?: number;
  settlementAmount?: number;
  finalAmount?: number;
}

export async function fetchPayouts(
  months = 3,
): Promise<CoupangResult<{ data: PayoutItem[] }>> {
  const v = vendorId();
  const from = new Date();
  from.setMonth(from.getMonth() - months);
  const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  return coupangGet(
    "/v2/providers/openapi/apis/api/v1/settlement-histories",
    `vendorId=${v}&revenueRecognitionDateFrom=${ym(from)}&revenueRecognitionDateTo=${ym(new Date())}`,
  );
}

// --- 공통 유틸 ------------------------------------------------------------

/** 조회 실패를 빈 배열로 삼키지 않는다(CLAUDE.md §2.6) */
export interface Loaded<T> {
  rows: T[];
  error?: string;
}

export function unwrap<T>(r: CoupangResult<{ data?: T[] }>): Loaded<T> {
  if (!r.ok) return { rows: [], error: `${r.status ?? "-"} ${r.reason}` };
  return { rows: r.data.data ?? [] };
}

export function won(n?: number): string {
  return typeof n === "number" ? n.toLocaleString() : "—";
}
