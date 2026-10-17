import { coupangGet, coupangWrite, type CoupangResult } from "./coupang.ts";
import { env } from "./env.ts";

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

// --- 다음 페이지 ------------------------------------------------------------

/** 한 번의 조회가 따라가는 최대 페이지 수(기본 50행 × 20쪽). 넘으면 잘렸다고 알린다 */
const MAX_PAGES = 20;
/** 페이지 사이 간격 — 같은 엔드포인트 연타는 429(app/orders/page.tsx:31) */
const PAGE_GAP_MS = 250;

interface PageBody<T> {
  data?: T[];
  nextToken?: unknown;
  hasNext?: unknown;
}

export type Paged<T> = { data: T[]; truncated?: string };

/**
 * 다음 페이지 토큰을 끝까지 따라간다.
 * 🔴 끝까지 못 가면(상한·중간 실패·토큰 반복) 성공분은 살리되 `truncated` 에 "N행 이후 미조회"를 남긴다 —
 *    첫 페이지만 보고 전량인 척하지 않는다. 첫 페이지 실패는 그대로 실패다.
 *    첫 페이지에 data 배열이 없으면 응답을 손대지 않고 돌려준다(호출자가 형식 이상으로 판정한다).
 */
async function followPages<T>(
  fetchPage: (token: string | null) => Promise<CoupangResult<PageBody<T>>>,
  nextOf: (body: PageBody<T>) => { token: string | null; broken?: string },
): Promise<CoupangResult<Paged<T>>> {
  const rows: T[] = [];
  const seen = new Set<string>();
  const cut = (why: string): CoupangResult<Paged<T>> => ({
    ok: true,
    data: { data: rows, truncated: `${why} — ${rows.length}행 이후 미조회` },
  });
  let token: string | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1) await new Promise((resolve) => setTimeout(resolve, PAGE_GAP_MS));
    const r = await fetchPage(token);
    if (!r.ok) return page === 1 ? r : cut(`${page}쪽 조회 실패(${r.status ?? "-"} ${r.reason})`);
    const list = r.data?.data;
    if (!Array.isArray(list)) {
      if (page === 1) return r as CoupangResult<Paged<T>>;
      return cut(`${page}쪽 응답에 data 배열이 없습니다`);
    }
    rows.push(...list);
    const next = nextOf(r.data);
    if (next.broken) return cut(next.broken);
    if (!next.token) return { ok: true, data: { data: rows } };
    if (seen.has(next.token)) return cut("같은 다음 페이지 토큰이 반복됐습니다");
    seen.add(next.token);
    token = next.token;
  }
  return cut(`페이지 상한(${MAX_PAGES}쪽)에 닿았습니다`);
}

const tokenOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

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
  /**
   * 수취인 — 공식 발주서 응답(360033919573, 2026-10-01 확인): name · safeNumber(안심번호) · receiverNumber(실번호) · addr1 · addr2 · postCode.
   * 위탁 발주(도매매에 고객 주소로 주문)의 재료다. 🔴 공급사에는 안심번호를 준다(실번호를 넘기지 않는다 — 처리 위탁 최소화).
   */
  receiver?: { name?: string; safeNumber?: string; receiverNumber?: string; addr1?: string; addr2?: string; postCode?: string };
  /** 배송 메시지 */
  parcelPrintMessage?: string;
  /**
   * 해외 배송 정보 — 구매대행(deliveryMethod AGENT_BUY · pccNeeded true) 주문에만 온다.
   * 명세 developers.coupang.com/ko/api/shipments/po-list-query-paging-by-day(2026-10-10 확인):
   *   personalCustomsClearanceCode(개인통관고유부호) · ordererPhoneNumber(E.164 — 통관용 실번호) · oneTimePccc(관세청 일회용 부호) · otpNumber.
   * 🔴 통관용 전화는 이 ordererPhoneNumber 다 — 안심번호(receiver.safeNumber)는 특송고시 별표3 ⑩(일회성 번호 금지)에 걸린다.
   * 🔴 개인정보 — 배대지 신청에만 쓰고 장부·로그에 남기지 않는다.
   */
  overseaShippingInfoDto?: {
    personalCustomsClearanceCode?: string;
    ordererPhoneNumber?: string;
    oneTimePccc?: string;
    otpNumber?: string;
  };
  orderItems?: {
    sellerProductName?: string;
    vendorItemName?: string;
    /** 옵션ID — 송장 업로드의 키(공식 발주서 응답 필드). 없으면 송장을 못 올린다 */
    vendorItemId?: number;
    shippingCount?: number;
    salesPrice?: number;
    /** 판매자 상품코드 — 등록(create)이 "DOMEGGOOK-{도매번호}[-{조합 키}]"로 넣는다(해외 매입은 "OVS-{P|S}-{플랫폼}-{상품ID}…"). 발주할 상품·옵션을 여기서 안다 */
    externalVendorSkuCode?: string;
    sellerProductId?: number;
    sellerProductItemName?: string;
  }[];
}

/**
 * 발주서 목록. 명세(developers.coupang.com 360033919573, 2026-09-23 확인):
 *   요청 nextToken(다음 페이지 토큰, 첫 쪽은 생략) · maxPerPage 기본 50 · 조회 기간 최대 31일
 *   응답 최상위 nextToken — 비어 있으면 마지막 쪽.
 */
export async function fetchOrders(
  status: string,
  days = 7,
): Promise<CoupangResult<Paged<OrderSheet>>> {
  const path = `/v2/providers/openapi/apis/api/v5/vendors/${vendorId()}/ordersheets`;
  const query = `createdAtFrom=${orderDate(daysAgo(days))}&createdAtTo=${orderDate(new Date())}&status=${status}`;
  return followPages<OrderSheet>(
    (token) => coupangGet(path, token ? `${query}&nextToken=${encodeURIComponent(token)}` : query),
    (body) => ({ token: tokenOf(body.nextToken) }),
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

/**
 * 반품·취소 접수 조회. 명세 기본값은 cancelType=RETURN(반품만)이라 **취소는 따로 불러야 나온다**
 * (2026-09-23 운영 원장 적재에서 확인). 기존 화면(문의·반품)은 반품만 보므로 기본값을 유지한다.
 */
export async function fetchReturns(
  days = 7,
  cancelType: "RETURN" | "CANCEL" = "RETURN",
): Promise<CoupangResult<{ data: ReturnRequest[] }>> {
  // ⚠️ 반품은 타임존 없이 yyyy-MM-ddTHH:mm
  // 다음 페이지 없음 — 명세(return-cancellation-request-list-query, 2026-09-23 확인): searchType=timeFrame 은
  // nextToken·maxPerPage 를 지원하지 않는다. 따라갈 토큰이 없으므로 한 번에 받는다.
  return coupangGet(
    `/v2/providers/openapi/apis/api/v6/vendors/${vendorId()}/returnRequests`,
    `searchType=timeFrame&createdAtFrom=${ymd(daysAgo(days))}T00:00&createdAtTo=${ymd(new Date())}T23:59` +
      (cancelType === "CANCEL" ? "&cancelType=CANCEL" : ""),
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

/**
 * 내 상품 목록.
 *
 * ⚠️ 절단 고지: 이 코드에는 페이지네이션 토큰(nextToken 계열)을 파싱한 적이 없고
 *    실응답의 토큰 필드명도 [미확인]이다. 그래서 **토큰 루프를 지어내지 않는다.**
 *    대신 한 페이지 상한에 닿았다는 사실을 `truncated` 로 정직하게 알린다 —
 *    "전체 상품 50건"이 실제로는 "50건까지만 봤다"인 상태를 침묵으로 넘기지 않기 위해서다.
 */
export async function fetchProducts(
  max = 50,
): Promise<CoupangResult<{ data: SellerProduct[]; truncated: boolean }>> {
  const r = await coupangGet<{ data?: SellerProduct[] }>(
    "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products",
    `vendorId=${vendorId()}&maxPerPage=${max}`,
  );
  if (!r.ok) return r;
  const rows = r.data.data ?? [];
  return { ok: true, data: { data: rows, truncated: rows.length >= max } };
}

// --- 카테고리 자동추천 ------------------------------------------------------

export interface CategoryPrediction {
  /** 전시카테고리 코드 — 응답이 문자열이라 문자열로 유지한다 */
  id: string;
  name: string;
  comment?: string;
}

interface PredictEnvelope {
  code?: string | number;
  message?: string;
  data?: {
    autoCategorizationPredictionResultType?: string;
    predictedCategoryId?: string | number;
    predictedCategoryName?: string;
    comment?: string;
  };
}

/**
 * 상품명으로 쿠팡 전시카테고리를 추천받는다 — 등록의 최대 병목을 없애는 자리다.
 *
 * 명세(developers.coupang.com/ko/api/categories/category-recommendation):
 *   POST /v2/providers/openapi/apis/api/v1/categorization/predict
 *   요청 productName(필수) · productDescription · brand · attributes · sellerSkuCode
 *   응답 data.autoCategorizationPredictionResultType 이 "SUCCESS" 일 때만 유효하다.
 *
 * ⚠️ POST 지만 **상태를 바꾸지 않는 예측 조회**다. 서명 규칙 때문에 coupangWrite 를 쓴다.
 * 🔴 실패를 빈 값으로 삼키지 않는다 — 사유 문자열을 그대로 돌려준다(기존 Result 계약).
 */
export async function predictCategory(
  productName: string,
  brand?: string,
): Promise<CoupangResult<CategoryPrediction>> {
  const name = (productName ?? "").trim();
  if (!name) {
    return { ok: false, status: null, reason: "상품명이 비어 있어 카테고리를 추천받을 수 없습니다" };
  }
  const body: Record<string, string> = { productName: name };
  const brandName = (brand ?? "").trim();
  if (brandName) body.brand = brandName;

  const r = await coupangWrite<PredictEnvelope>(
    "POST",
    "/v2/providers/openapi/apis/api/v1/categorization/predict",
    body,
  );
  if (!r.ok) return r;

  const d = r.data?.data;
  const resultType = d?.autoCategorizationPredictionResultType;
  if (resultType !== "SUCCESS") {
    return {
      ok: false,
      status: 200,
      reason:
        `쿠팡이 카테고리를 추천하지 못했습니다(${resultType ?? "결과 없음"})` +
        (d?.comment ? ` — ${d.comment}` : ""),
    };
  }
  const id = String(d?.predictedCategoryId ?? "").trim();
  if (!id) {
    return { ok: false, status: 200, reason: "추천 응답에 predictedCategoryId 가 없습니다" };
  }
  return {
    ok: true,
    data: {
      id,
      name: String(d?.predictedCategoryName ?? ""),
      ...(d?.comment ? { comment: d.comment } : {}),
    },
  };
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

/**
 * ⚠️ To 는 어제 이하여야 한다. 오늘을 넣으면 400.
 * 다음 페이지 — 명세(developers.coupang.com 360033922413, 2026-09-23 확인): 요청 token(첫 쪽은 빈 값) ·
 * 응답 최상위 hasNext(boolean) · nextToken. hasNext 가 true 인데 토큰이 없으면 잘림으로 알린다.
 */
export async function fetchRevenue(
  days = 30,
): Promise<CoupangResult<Paged<RevenueItem>>> {
  const v = vendorId();
  const query = `vendorId=${v}&recognitionDateFrom=${ymd(daysAgo(days))}&recognitionDateTo=${ymd(daysAgo(1))}`;
  return followPages<RevenueItem>(
    (token) => coupangGet("/v2/providers/openapi/apis/api/v1/revenue-history", `${query}&token=${token ? encodeURIComponent(token) : ""}`),
    (body) => {
      if (body.hasNext !== true) return { token: null };
      const token = tokenOf(body.nextToken);
      return token ? { token } : { token: null, broken: "다음 쪽이 있다는데(hasNext) 토큰(nextToken)이 없습니다" };
    },
  );
}

/** 필드는 공식 문서 응답 명세 기준(360034152213). paymentDate·saleAmount 는 문서에 없어 옵션으로만 남긴다. */
export interface PayoutItem {
  settlementDate?: string;
  paymentDate?: string;
  settlementType?: string;
  /** 매출 인식 월 (YYYY-MM) */
  revenueRecognitionYearMonth?: string;
  /** 매출 총액 */
  totalSale?: number;
  saleAmount?: number;
  serviceFee?: number;
  settlementAmount?: number;
  finalAmount?: number;
  /** DONE(지급 완료) | SUBJECT(지급 예정) */
  status?: string;
}

/**
 * 지급내역 조회.
 * 🔴 경로·파라미터는 공식 문서 확정값이다(developers.coupang.com 360034152213, 2026-08-26 재검증):
 *    GET /v2/providers/marketplace_openapi/apis/api/v1/settlement-histories
 *    파라미터는 revenueRecognitionYearMonth(YYYY-MM) **단월 하나뿐**이다.
 *    이전 코드는 provider 를 openapi 로, 파라미터를 From/To 로 잘못 보내
 *    게이트웨이가 "404 No exactly matching API specification" 을 돌려줬다(실측).
 *    당월 이후 미래 월은 조회 불가 — 이번 달부터 과거로 월별 1회씩 호출해 합친다.
 */
export async function fetchPayouts(
  months = 3,
): Promise<CoupangResult<{ data: PayoutItem[]; partialError?: string }>> {
  const now = new Date();
  const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const rows: PayoutItem[] = [];
  const failures: string[] = [];
  for (let i = 0; i < months; i++) {
    const month = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const r = await coupangGet<PayoutItem[] | { data?: PayoutItem[] }>(
      "/v2/providers/marketplace_openapi/apis/api/v1/settlement-histories",
      `revenueRecognitionYearMonth=${ym(month)}`,
    );
    if (!r.ok) {
      failures.push(`${ym(month)}: ${r.status ?? "-"} ${r.reason}`);
      continue;
    }
    // 응답 봉투가 배열 직접/data 래핑 어느 쪽인지 미확인 — 양쪽 다 받는다(prepare 언랩 규약).
    const list = Array.isArray(r.data) ? r.data : (r.data.data ?? []);
    rows.push(...list);
  }
  // 전 월 실패면 실패로. 일부만 실패면 성공분을 살리되 못 본 월의 사유를 함께 돌려준다
  // — 조용한 폴백으로 "정상적 빈 화면"을 만들지 않는다(CLAUDE.md §2.6).
  if (rows.length === 0 && failures.length > 0) {
    return { ok: false, status: null, reason: failures.join(" · ") };
  }
  return {
    ok: true,
    data: { data: rows, ...(failures.length > 0 ? { partialError: `일부 월 조회 실패 — ${failures.join(" · ")}` } : {}) },
  };
}

// --- 고객문의 답변 -------------------------------------------------------------

/**
 * 고객문의 답변 전송.
 * 명세(developers.coupang.com/ko/api/cs/answer-to-customer-product-inquiry, 2026-09-05 확인):
 *   POST /v2/providers/openapi/apis/api/v4/vendors/{vendorId}/onlineInquiries/{inquiryId}/replies
 *   body { content, vendorId, replyBy(WING 아이디) } · 응답 { code: "200", message: "OK" }
 *   한 문의에 답변 1회 · 줄바꿈은 "\n".
 * 🔴 되돌릴 수 없는 바깥 행위다 — 호출부(/api/cs/reply)는 사람이 [전송]을 눌렀을 때만 부른다. 실호출은 미검증(문의 0건).
 */
export async function replyInquiry(
  inquiryId: number | string,
  content: string,
  replyBy: string,
): Promise<CoupangResult<{ code?: string | number; message?: string }>> {
  const v = vendorId();
  const text = content.replace(/\r\n/g, "\n").trim();
  if (!v) return { ok: false, status: null, reason: "COUPANG_VENDOR_ID 가 .env 에 없습니다" };
  if (!replyBy) return { ok: false, status: null, reason: "COUPANG_VENDOR_USER_ID(WING 아이디)가 .env 에 없습니다 — replyBy 필수" };
  if (!text) return { ok: false, status: null, reason: "답변 내용이 비어 있습니다" };
  return coupangWrite("POST", `/v2/providers/openapi/apis/api/v4/vendors/${v}/onlineInquiries/${inquiryId}/replies`, {
    content: text,
    vendorId: v,
    replyBy,
  });
}

// --- 송장 업로드 -----------------------------------------------------------------

/**
 * 택배사 코드 — 공식 표(developers.coupang.com/ko/api/logistics/courier-code, 2026-09-05 확인) 중 주요 10곳.
 * 송장 자릿수도 표에 있는 값 그대로다. 표에 없는 코드를 보내면 오류가 난다.
 */
export const COURIER_CODES = [
  { code: "CJGLS", name: "CJ대한통운", digits: "10 또는 12자리" },
  { code: "HANJIN", name: "한진택배", digits: "10 또는 12자리" },
  { code: "HYUNDAI", name: "롯데택배", digits: "10·12·13자리" },
  { code: "EPOST", name: "우체국", digits: "13자리" },
  { code: "KGB", name: "로젠택배", digits: "10 또는 11자리" },
  { code: "KDEXP", name: "경동택배", digits: "8~16자리" },
  { code: "DAESIN", name: "대신택배", digits: "13자리" },
  { code: "HDEXP", name: "합동택배", digits: "8~16자리" },
  { code: "ILYANG", name: "일양택배", digits: "8~16자리" },
  { code: "CVS", name: "CVS택배", digits: "10 또는 12자리" },
] as const;

export interface InvoiceUpload {
  shipmentBoxId: number;
  orderId: number;
  vendorItemId: number;
  deliveryCompanyCode: string;
  invoiceNumber: string;
}

interface InvoiceResponse {
  code?: string | number;
  message?: string;
  data?: {
    responseCode?: number;
    responseMessage?: string;
    responseList?: { shipmentBoxId: number; succeed: boolean; resultCode?: string; resultMessage?: string; retryRequired?: boolean }[];
  };
}

/**
 * 송장 업로드 — 상품준비중(INSTRUCT) 주문에만 가능하다.
 * 명세(developers.coupang.com/ko/api/shipments/uploading-waybills, 2026-09-05 확인):
 *   POST /v2/providers/openapi/apis/api/v4/vendors/{vendorId}/orders/invoices
 *   body { vendorId, orderSheetInvoiceApplyDtos: [{ shipmentBoxId, orderId, vendorItemId, deliveryCompanyCode,
 *          invoiceNumber, splitShipping:false, preSplitShipped:false, estimatedShippingDate:"" }] }
 *   응답 data.responseList[] { shipmentBoxId, succeed, resultCode, resultMessage, retryRequired }
 *   🔴 6개월 안에 같은 송장번호를 다시 넣으면 중복 오류. 분리배송(splitShipping) 은 쓰지 않는다 — 위탁 1박스 전제.
 * 실호출 미검증(실주문 0건).
 */
export async function uploadInvoice(
  input: InvoiceUpload,
): Promise<CoupangResult<{ succeed: boolean; resultCode: string | null; resultMessage: string | null; retryRequired: boolean }>> {
  const v = vendorId();
  if (!v) return { ok: false, status: null, reason: "COUPANG_VENDOR_ID 가 .env 에 없습니다" };
  const courier = COURIER_CODES.find((c) => c.code === input.deliveryCompanyCode);
  if (!courier) return { ok: false, status: null, reason: `택배사 코드가 공식 표에 없습니다 — ${input.deliveryCompanyCode}` };
  const invoice = input.invoiceNumber.replace(/[\s-]/g, "");
  if (!/^\d{8,16}$/.test(invoice)) return { ok: false, status: null, reason: `송장번호는 숫자 8~16자리여야 합니다 — "${input.invoiceNumber}"` };
  const r = await coupangWrite<InvoiceResponse>("POST", `/v2/providers/openapi/apis/api/v4/vendors/${v}/orders/invoices`, {
    vendorId: v,
    orderSheetInvoiceApplyDtos: [
      {
        shipmentBoxId: input.shipmentBoxId,
        orderId: input.orderId,
        vendorItemId: input.vendorItemId,
        deliveryCompanyCode: input.deliveryCompanyCode,
        invoiceNumber: invoice,
        splitShipping: false,
        preSplitShipped: false,
        estimatedShippingDate: "",
      },
    ],
  });
  if (!r.ok) return r;
  const box = r.data?.data?.responseList?.find((x) => x.shipmentBoxId === input.shipmentBoxId) ?? r.data?.data?.responseList?.[0];
  if (!box) {
    return { ok: false, status: 200, reason: `응답에 박스 결과가 없습니다 — ${r.data?.data?.responseMessage ?? r.data?.message ?? "사유 없음"}` };
  }
  return {
    ok: true,
    data: { succeed: Boolean(box.succeed), resultCode: box.resultCode ?? null, resultMessage: box.resultMessage ?? null, retryRequired: Boolean(box.retryRequired) },
  };
}

// --- 상품 아이템(옵션) 관리 -------------------------------------------------------

export interface SellerProductItem {
  vendorItemId?: number | null;
  /** 쿠팡 아이템ID — 노출상품 페이지 주소(?itemId=)에 쓴다 */
  itemId?: number | null;
  sellerProductItemId?: number;
  itemName?: string;
  salePrice?: number;
  originalPrice?: number;
  maximumBuyCount?: number;
  modelNo?: string;
}

export interface SellerProductDetail {
  sellerProductId?: number;
  /** 노출상품ID — 쿠팡이 같은 상품을 한 페이지(coupang.com/vp/products/{productId})로 묶는 번호. 다른 판매자 페이지에 붙으면 아이템위너 경쟁 */
  productId?: number | null;
  sellerProductName?: string;
  statusName?: string;
  displayCategoryCode?: number;
  items?: SellerProductItem[];
}

/**
 * 상품 조회 — 옵션ID(vendorItemId)가 여기서만 나온다(가격·재고·판매상태 변경의 키).
 * 명세(developers.coupang.com/ko/api/products/querying-product, 2026-09-05 확인):
 *   GET /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId}
 *   data.items[].vendorItemId 는 임시저장 상태면 null 이다.
 */
export async function fetchProductDetail(sellerProductId: number | string): Promise<CoupangResult<SellerProductDetail>> {
  const r = await coupangGet<{ data?: SellerProductDetail } & SellerProductDetail>(
    `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${sellerProductId}`,
  );
  if (!r.ok) return r;
  // 봉투(data) 안팎 어느 쪽인지 실응답 미확정 — 양쪽을 받는다(prepare 언랩 규약)
  const body = (r.data?.data ?? r.data) as SellerProductDetail;
  return { ok: true, data: body };
}

/**
 * 상품 상태변경이력 — 반려 사유가 실릴 수 있는 유일한 자리(상품 조회 응답에는 사유 칸이 없다).
 * 명세(developers.coupang.com/ko/api/products/query-a-history-of-product-status-updates, 2026-10-11 확인):
 *   GET /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId}/histories
 *   요청 nextToken(첫 쪽 생략) · maxPerPage(기본 10) · 응답 nextToken(빈 문자열 = 마지막 쪽)
 * ⚠️ 명세는 data[].status 지만 실응답(2026-10-11, 4건)은 data[].statusName · comment · createdBy · createdAt(시간대 없는 한국 시각)이다.
 *    읽는 쪽(lib/listingCheck.ts parseHistories)이 둘 다 받는다. 최근 상태만 필요하므로 첫 쪽 20줄만 읽는다.
 */
export async function fetchProductHistories(sellerProductId: number | string): Promise<CoupangResult<unknown>> {
  return coupangGet<unknown>(`/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${sellerProductId}/histories`, "maxPerPage=20");
}

/**
 * 상품 승인요청 — 🔴 쿠팡 쓰기(승인되면 판매 노출). 사람이 [승인요청]을 눌렀을 때만.
 * 명세(developers.coupang.com/ko/api/products/request-for-product-approval, 2026-10-11 확인):
 *   PUT /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId}/approvals — 본문 없음
 *   응답 { code: "SUCCESS", message: "… 승인 요청되었습니다 …", data: "{sellerProductId}" }
 *   본문 설명: "'임시저장' 상태에서만 '승인요청'이 가능합니다"(400 표는 승인완료·반려·부분승인완료도 적어 두어 명세가 엇갈린다 — 호출부가 임시저장만 보낸다)
 *   400 "상품이 등록/수정 중입니다" → 10분 뒤 다시. 실호출 미검증(2026-10-11 — 쓰기는 사람이 누를 때만).
 */
export async function requestProductApproval(sellerProductId: number | string): Promise<CoupangResult<{ code?: string; message?: string; data?: unknown }>> {
  if (!/^\d{1,20}$/.test(String(sellerProductId))) return { ok: false, status: null, reason: `쿠팡 상품ID 는 숫자여야 합니다 — ${sellerProductId}` };
  const r = await coupangWrite<{ code?: string; message?: string; data?: unknown }>("PUT", `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${sellerProductId}/approvals`);
  if (!r.ok) return r;
  // HTTP 200 이어도 code 가 ERROR 면 실패다(사유 원문)
  if (r.data?.code && String(r.data.code).toUpperCase() !== "SUCCESS" && String(r.data.code) !== "200") {
    return { ok: false, status: 200, reason: r.data.message ?? `승인요청 응답 code ${r.data.code}` };
  }
  return r;
}

/**
 * 상품 삭제 — 🔴 되돌릴 수 없는 쿠팡 쓰기. 사람이 상품ID 를 다시 확인한 뒤에만(app/api/v2/products/[id]/route.ts DELETE).
 * 명세(developers.coupang.com/ko/api/products/delete-a-product, 2026-10-14 확인):
 *   DELETE /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId} — 본문 없음
 *   응답 { code: "SUCCESS", message: "삭제되었습니다", data: "{sellerProductId}" } · 400 "삭제할 수 없는 상품" → 모든 옵션 판매중지 뒤 다시
 *   삭제 가능 조건은 명세가 엇갈린다(lib/productRemoval.ts 머리말) — 실호출 미검증(2026-10-14).
 */
export async function deleteProduct(sellerProductId: number | string): Promise<CoupangResult<{ code?: string; message?: string; data?: unknown }>> {
  if (!/^\d{1,20}$/.test(String(sellerProductId))) return { ok: false, status: null, reason: `쿠팡 상품ID 는 숫자여야 합니다 — ${sellerProductId}` };
  const r = await coupangWrite<{ code?: string; message?: string; data?: unknown }>("DELETE", `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${sellerProductId}`);
  if (!r.ok) return r;
  // HTTP 200 이어도 code 가 ERROR 면 실패다(사유 원문)
  if (r.data?.code && String(r.data.code).toUpperCase() !== "SUCCESS" && String(r.data.code) !== "200") {
    return { ok: false, status: 200, reason: r.data.message ?? `삭제 응답 code ${r.data.code}` };
  }
  return r;
}

const ITEM_BASE = "/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items";

type ItemChangeResponse = { code?: string; message?: string };

/**
 * 옵션 가격 변경. 명세(changing-price-of-each-item-of-a-product):
 *   PUT {ITEM_BASE}/{vendorItemId}/prices/{price}?forceSalePriceUpdate=true|false — 본문 없음 · 10원 단위
 */
export async function changeItemPrice(vendorItemId: number | string, price: number, force = false): Promise<CoupangResult<ItemChangeResponse>> {
  if (!Number.isFinite(price) || price <= 0 || price % 10 !== 0) {
    return { ok: false, status: null, reason: `가격은 10원 단위 양수여야 합니다 — ${price}` };
  }
  return coupangWrite<ItemChangeResponse>("PUT", `${ITEM_BASE}/${vendorItemId}/prices/${Math.round(price)}`, undefined, `forceSalePriceUpdate=${force ? "true" : "false"}`);
}

export interface ItemInventory {
  sellerItemId?: number;
  /** 쿠팡에 걸린 재고 수량 */
  amountInStock?: number;
  salePrice?: number;
  /** false = 판매중지 */
  onSale?: boolean;
}

/**
 * 옵션 재고·판매가·판매 상태 조회 — 상품 조회 응답에는 판매중/중지·재고가 없다(이 API 만 준다).
 * 명세(developers.coupang.com/ko/api/products/query-quantitypricestatus-by-product-items, 2026-10-18 확인):
 *   GET {ITEM_BASE}/{vendorItemId}/inventories → data { sellerItemId, amountInStock, salePrice, onSale } (실응답 2026-10-18 41건 같은 모양)
 */
export async function fetchItemInventory(vendorItemId: number | string): Promise<CoupangResult<ItemInventory>> {
  if (!/^\d{1,20}$/.test(String(vendorItemId))) return { ok: false, status: null, reason: `옵션ID 는 숫자여야 합니다 — ${vendorItemId}` };
  const r = await coupangGet<{ data?: ItemInventory } & ItemInventory>(`${ITEM_BASE}/${vendorItemId}/inventories`);
  if (!r.ok) return r;
  return { ok: true, data: (r.data?.data ?? r.data) as ItemInventory };
}

/** 옵션 재고 변경. 명세(changing-quantity-of-each-product-item): PUT {ITEM_BASE}/{vendorItemId}/quantities/{quantity} */
export async function changeItemQuantity(vendorItemId: number | string, quantity: number): Promise<CoupangResult<ItemChangeResponse>> {
  if (!Number.isInteger(quantity) || quantity < 0) return { ok: false, status: null, reason: `재고는 0 이상 정수여야 합니다 — ${quantity}` };
  return coupangWrite<ItemChangeResponse>("PUT", `${ITEM_BASE}/${vendorItemId}/quantities/${quantity}`);
}

/** 옵션 판매 중지. 명세(suspend-sale-of-each-item-of-a-product): PUT {ITEM_BASE}/{vendorItemId}/sales/stop */
export async function stopItemSale(vendorItemId: number | string): Promise<CoupangResult<ItemChangeResponse>> {
  return coupangWrite<ItemChangeResponse>("PUT", `${ITEM_BASE}/${vendorItemId}/sales/stop`);
}

/** 옵션 판매 재개. 명세(resume-sales-of-each-item-of-a-product): PUT {ITEM_BASE}/{vendorItemId}/sales/resume */
export async function resumeItemSale(vendorItemId: number | string): Promise<CoupangResult<ItemChangeResponse>> {
  return coupangWrite<ItemChangeResponse>("PUT", `${ITEM_BASE}/${vendorItemId}/sales/resume`);
}

// --- 반품 처리 -----------------------------------------------------------------

/**
 * 반품상품 입고 확인. 명세(return-product-receipt-confirmation, 2026-09-05 확인):
 *   PATCH /v2/providers/openapi/apis/api/v4/vendors/{vendorId}/returnRequests/{receiptId}/receiveConfirmation
 *   body { vendorId, receiptId } · receiptStatus 가 RETURNS_UNCHECKED(반품접수)인 건에만.
 */
export async function confirmReturnReceipt(receiptId: number | string): Promise<CoupangResult<{ code?: string | number; message?: string }>> {
  const v = vendorId();
  if (!v) return { ok: false, status: null, reason: "COUPANG_VENDOR_ID 가 .env 에 없습니다" };
  return coupangWrite("PATCH", `/v2/providers/openapi/apis/api/v4/vendors/${v}/returnRequests/${receiptId}/receiveConfirmation`, {
    vendorId: v,
    receiptId: Number(receiptId),
  });
}

/**
 * 반품요청 승인 = 환불 실행. 명세(approve-request-for-return, 2026-09-05 확인):
 *   PATCH /v2/providers/openapi/apis/api/v4/vendors/{vendorId}/returnRequests/{receiptId}/approval
 *   body { vendorId, receiptId, cancelCount } · 입고완료(VENDOR_WAREHOUSE_CONFIRM) 뒤에만 · cancelCount 는 접수 수량과 같아야 한다.
 * 🔴 되돌릴 수 없다(환불). 사람이 [승인]을 누른 뒤에만 부른다.
 */
export async function approveReturn(receiptId: number | string, cancelCount: number): Promise<CoupangResult<{ code?: string | number; message?: string }>> {
  const v = vendorId();
  if (!v) return { ok: false, status: null, reason: "COUPANG_VENDOR_ID 가 .env 에 없습니다" };
  if (!Number.isInteger(cancelCount) || cancelCount <= 0) return { ok: false, status: null, reason: `승인 수량은 1 이상 정수여야 합니다 — ${cancelCount}` };
  return coupangWrite("PATCH", `/v2/providers/openapi/apis/api/v4/vendors/${v}/returnRequests/${receiptId}/approval`, {
    vendorId: v,
    receiptId: Number(receiptId),
    cancelCount,
  });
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
