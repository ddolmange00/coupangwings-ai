import type { OrdersRes } from "@/ui/src/lib/api/contract/orders";
import { cachedCall, fetchedAtOf } from "@/lib/coupangCache";
import { readCosts } from "@/lib/costs";
import { COURIER_CODES, fetchInquiries, fetchOrders, fetchProducts, fetchReturns, unwrap, type Inquiry, type OrderSheet, type ReturnRequest, type SellerProduct } from "@/lib/coupangOps";
import { env } from "@/lib/env";
import { readListings } from "@/lib/listings";
import { fail, message } from "../_lib/http";
import { approveRows, inquiryRows, invoiceRows, returnRows } from "../_lib/orders";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const hint = (r: string) => (r.includes("429") ? `${r} — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오` : r);

/**
 * #42 주문·문의 4개 큐 — 결제완료(최근 7일) · 상품준비중(송장 대기) · 미답변 문의 · 반품(완료 전).
 * 쿠팡은 캐시(scope orders · cs) 경유 · 순차(실호출일 때만 간격). 큐마다 실패 사유를 따로 싣는다.
 */
export async function GET() {
  const now = new Date().toISOString();
  const couriers = COURIER_CODES.map((c) => ({ code: c.code, name: c.name, digits: c.digits }));
  if (!env().COUPANG_VENDOR_ID) {
    const empty = { rows: [], reason: null };
    return Response.json({
      ok: true, asOf: now, counts: { approve: null, invoice: null, inquiry: null, return: null },
      approve: empty, invoice: empty, inquiry: empty, return: empty, couriers,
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
    const products = unwrap<SellerProduct>(await call("orders:products:50", () => fetchProducts(50)));
    const inq = await call("cs:inquiries:NOANSWER", () => fetchInquiries("NOANSWER"));
    const ret = unwrap<ReturnRequest>(await call("cs:returns:7", () => fetchReturns()));
    const approve = accept.error ? { rows: [], reason: hint(accept.error) } : { rows: approveRows(accept.rows, products.rows, readCosts()), reason: null };
    const invoice = instruct.error ? { rows: [], reason: hint(instruct.error) } : { rows: invoiceRows(instruct.rows, readListings()), reason: null };
    const inquiry = inq.ok
      ? { rows: inquiryRows((inq.data.data?.content ?? []) as Inquiry[]), reason: null }
      : { rows: [], reason: hint(`${inq.status ?? "-"} ${inq.reason}`) };
    const returns = ret.error ? { rows: [], reason: hint(ret.error) } : { rows: returnRows(ret.rows), reason: null };
    const count = (q: { rows: unknown[]; reason: string | null }) => (q.reason ? null : q.rows.length);
    const fetched = [fetchedAtOf("orders"), fetchedAtOf("cs")].filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0];
    return Response.json({
      ok: true,
      asOf: now,
      counts: { approve: count(approve), invoice: count(invoice), inquiry: count(inquiry), return: count(returns) },
      approve,
      invoice,
      inquiry,
      return: returns,
      couriers,
      vendorMissing: null,
      coupangFetchedAt: fetched ? fetched.toISOString() : null,
    } satisfies OrdersRes);
  } catch (error) {
    return fail(`주문·문의를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
