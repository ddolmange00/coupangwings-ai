import { DatabaseSync } from "node:sqlite";
import type { InvoiceRow } from "@/ui/src/lib/api/contract/orders";
import { cachedCall } from "@/lib/coupangCache";
import { fetchOrders, unwrap, type OrderSheet } from "@/lib/coupangOps";
import { DB_PATH } from "@/lib/db";
import { env } from "@/lib/env";
import { readListings } from "@/lib/listings";
import { ensureOperationsSchema } from "@/lib/operations";
import { invoiceRows } from "./orders";

/**
 * 운영(매입 방식별) 라우트 공통 — 쓰기용 DB 와 송장 대기 주문.
 * 🔴 GET 은 http.ts openReadOnly 로 연다(표를 만들지 않는다). 쓰기만 여기서 열고 표를 보장한다.
 */
export function openOperationsDb(): DatabaseSync {
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA busy_timeout=5000");
  ensureOperationsSchema(db);
  return db;
}

const hint = (r: string) => (r.includes("429") ? `${r} — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오` : r);

/**
 * 송장 대기(상품준비중) 주문 — 쿠팡 조회 캐시 경유. 키는 그 화면과 같은 키를 쓴다(주문 화면 "orders:…", 홈 "home:…") —
 * 같은 화면 안에서 쿠팡을 두 번 부르지 않는다.
 */
export async function instructInvoiceRows(
  scope: "orders" | "home",
): Promise<{ rows: InvoiceRow[] | null; sheets: OrderSheet[]; reason: string | null; cached: boolean }> {
  if (!env().COUPANG_VENDOR_ID) return { rows: null, sheets: [], reason: "쿠팡 업체코드가 설정되지 않아 주문을 부르지 못했습니다", cached: true };
  const key = scope === "orders" ? "orders:ordersheets:INSTRUCT:d7" : "home:orders:INSTRUCT:d7";
  const r = await cachedCall(key, () => fetchOrders("INSTRUCT", 7));
  const got = unwrap<OrderSheet>(r.data);
  if (got.error) return { rows: null, sheets: [], reason: hint(got.error), cached: r.cached };
  return { rows: invoiceRows(got.rows, readListings()), sheets: got.rows, reason: null, cached: r.cached };
}
