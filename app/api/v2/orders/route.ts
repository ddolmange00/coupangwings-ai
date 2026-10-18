import type { OrdersRes } from "@/ui/src/lib/api/contract/orders";
import { cachedCall, fetchedAtOf } from "@/lib/coupangCache";
import { readCosts } from "@/lib/costs";
import {
  COURIER_CODES,
  fetchAllProducts,
  fetchCallCenterInquiries,
  fetchExchanges,
  fetchInquiries,
  fetchOrders,
  fetchReturnWithdrawals,
  fetchReturns,
  unwrap,
  type Inquiry,
  type Loaded,
  type OrderSheet,
  type ReturnRequest,
  type SellerProduct,
} from "@/lib/coupangOps";
import { env } from "@/lib/env";
import { readListings } from "@/lib/listings";
import { fail, message } from "../_lib/http";
import { approveRows, callCenterRows, cancelRows, exchangeRows, inquiryRows, invoiceRows, returnRows, shippingRows, withdrawnIds } from "../_lib/orders";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const hint = (r: string) => (r.includes("429") ? `${r} — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오` : r);

/**
 * #42 주문·문의 8개 큐 — 결제완료(최근 7일) · 상품준비중(송장 대기) · 배송중(배송지시·배송중, 60일) · 고객 취소 요청 · 미답변 상품 문의 · 쿠팡 고객센터 문의 · 반품(완료 전) · 교환(2026-10-18 가산).
 * 쿠팡은 캐시(scope orders · cs) 경유 · 순차(실호출일 때만 간격). 큐마다 실패 사유를 따로 싣는다.
 */
export async function GET() {
  const now = new Date().toISOString();
  const couriers = COURIER_CODES.map((c) => ({ code: c.code, name: c.name, digits: c.digits }));
  if (!env().COUPANG_VENDOR_ID) {
    const empty = { rows: [], reason: null };
    return Response.json({
      ok: true, asOf: now, counts: { approve: null, invoice: null, shipping: null, cancel: null, inquiry: null, callcenter: null, return: null, exchange: null },
      approve: empty, invoice: empty, shipping: empty, cancel: empty, inquiry: empty, callcenter: empty, return: empty, exchange: empty, couriers,
      vendorMissing: "쿠팡 업체코드가 설정되지 않아 주문·문의·반품을 부르지 못했습니다", coupangFetchedAt: null,
    } satisfies OrdersRes);
  }
  try {
    const call = async <T>(key: string, fn: () => Promise<T>) => {
      const r = await cachedCall(key, fn);
      if (!r.cached) await new Promise((res) => setTimeout(res, 250));
      return r.data;
    };
    const accept = unwrap<OrderSheet>(await call("orders:ordersheets:ACCEPT:d7", () => fetchOrders("ACCEPT")));
    const instruct = unwrap<OrderSheet>(await call("orders:ordersheets:INSTRUCT:d7", () => fetchOrders("INSTRUCT")));
    // 배송중 — 송장을 올린 뒤(배송지시 · 배송중) 최근 60일. 장기 미배송(배송지시 뒤 30일 넘음)은 30일보다 오래된 주문이라
    // 조회 상한(31일)에 맞춰 0~30일 · 30~60일 두 창으로 부른다
    const shipWindows: Loaded<OrderSheet>[] = [];
    for (const st of ["DEPARTURE", "DELIVERING"] as const) {
      shipWindows.push(unwrap<OrderSheet>(await call(`orders:ordersheets:${st}:d30`, () => fetchOrders(st, 30))));
      shipWindows.push(unwrap<OrderSheet>(await call(`orders:ordersheets:${st}:d30-60`, () => fetchOrders(st, 30, 30))));
    }
    // 내 상품 전체(다음 페이지 끝까지 — 예전에는 첫 50개만 봐 주문과 상품을 못 잇는 일이 있었다)
    const products = unwrap<SellerProduct>(await call("orders:products:all", () => fetchAllProducts()));
    const inq = await call("cs:inquiries:NOANSWER", () => fetchInquiries("NOANSWER"));
    const ret = unwrap<ReturnRequest>(await call("cs:returns:7", () => fetchReturns()));
    // 고객 취소 요청(cancelType=CANCEL) — 반품 목록 기본값은 반품만이라 따로 불러야 나온다
    const can = unwrap<ReturnRequest>(await call("cs:cancels:7", () => fetchReturns(7, "CANCEL")));
    const withdrawn = await call("cs:withdrawals:6", () => fetchReturnWithdrawals());
    const exch = unwrap(await call("cs:exchanges:6", () => fetchExchanges()));
    const ccNo = await call("cs:callcenter:NO_ANSWER", () => fetchCallCenterInquiries("NO_ANSWER"));
    const ccTr = await call("cs:callcenter:TRANSFER", () => fetchCallCenterInquiries("TRANSFER"));
    const approve = accept.error ? { rows: [], reason: hint(accept.error) } : { rows: approveRows(accept.rows, products.rows, readCosts()), reason: null };
    const invoice = instruct.error ? { rows: [], reason: hint(instruct.error) } : { rows: invoiceRows(instruct.rows, readListings()), reason: null };
    const shipErr = shipWindows.find((w) => w.error)?.error ?? null;
    const shipping = shipErr ? { rows: [], reason: hint(shipErr) } : { rows: shippingRows(shipWindows.flatMap((w) => w.rows)), reason: null };
    const inquiry = inq.ok
      ? { rows: inquiryRows((inq.data.data?.content ?? []) as Inquiry[]), reason: null }
      : { rows: [], reason: hint(`${inq.status ?? "-"} ${inq.reason}`) };
    const gone = withdrawn.ok ? withdrawnIds(withdrawn.data) : new Set<number>();
    const returns = ret.error ? { rows: [], reason: hint(ret.error) } : { rows: returnRows(ret.rows.filter((x) => !(x.receiptId != null && gone.has(x.receiptId)))), reason: null };
    const cancel = can.error ? { rows: [], reason: hint(can.error) } : { rows: cancelRows(can.rows, gone), reason: null };
    const exchange = exch.error ? { rows: [], reason: hint(exch.error) } : { rows: exchangeRows(exch.rows), reason: null };
    const callcenter = !ccNo.ok
      ? { rows: [], reason: hint(`${ccNo.status ?? "-"} ${ccNo.reason}`) }
      : { rows: callCenterRows(ccNo.data, ccTr.ok ? ccTr.data : []), reason: ccTr.ok ? null : null };
    const count = (q: { rows: unknown[]; reason: string | null }) => (q.reason ? null : q.rows.length);
    const fetched = [fetchedAtOf("orders"), fetchedAtOf("cs")].filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0];
    return Response.json({
      ok: true,
      asOf: now,
      counts: {
        approve: count(approve),
        invoice: count(invoice),
        shipping: count(shipping),
        cancel: cancel.reason ? null : cancel.rows.filter((x) => x.next !== null).length,
        inquiry: count(inquiry),
        callcenter: count(callcenter),
        return: count(returns),
        exchange: count(exchange),
      },
      approve,
      invoice,
      shipping,
      cancel,
      inquiry,
      callcenter,
      return: returns,
      exchange,
      couriers,
      vendorMissing: null,
      coupangFetchedAt: fetched ? fetched.toISOString() : null,
    } satisfies OrdersRes);
  } catch (error) {
    return fail(`주문·문의를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
