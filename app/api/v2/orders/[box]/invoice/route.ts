import type { NextRequest } from "next/server";
import { POST as legacy } from "@/app/api/orders/invoice/route";
import { modeOfListing, modeOfVendorSku } from "@/ui/src/lib/api/contract/operations";
import { readListings } from "@/lib/listings";
import { proxyKeyOf, recordShipped, saveProxyProgress } from "@/lib/operations";
import { fail, logWrite, message, workerName } from "../../../_lib/http";
import { forwardPost } from "../../../_lib/legacy";
import { instructInvoiceRows, openOperationsDb } from "../../../_lib/operations";
import { idAfter, overseasTaskOf, sheetItemOf } from "../../../_lib/orders";

export const dynamic = "force-dynamic";

/** 같은 엔드포인트 연타는 429 — 발주서를 실제로 불렀으면 송장 쓰기 전에 v2/orders 와 같은 간격을 둔다 */
const CALL_GAP_MS = 250;

type AfterPlan =
  | { kind: "stock"; ref: string; vendorSku: string; qty: number; name: string }
  | { kind: "proxy"; ref: string }
  | { kind: "none" }
  | { kind: "unknown"; reason: string };

/**
 * 송장 등록 뒤 할 일을 **등록 전에** 정한다 — 성공하면 옛 라우트가 주문 캐시를 비워 이 박스를 다시 못 찾는다.
 * 같은 캐시 키(orders:ordersheets:INSTRUCT:d7)라 주문 화면에서 왔으면 쿠팡 실호출이 없다.
 * 🔴 품목은 (shipmentBoxId, vendorItemId) 가 둘 다 맞는 것만 — 여러 품목 박스에서 다른 품목의 코드·수량을 쓰지 않는다.
 */
async function planAfterInvoice(box: number, vendorItemId: unknown): Promise<AfterPlan> {
  try {
    if (typeof vendorItemId !== "number") return { kind: "unknown", reason: "옵션ID(vendorItemId)가 숫자가 아닙니다" };
    const inv = await instructInvoiceRows("orders");
    if (!inv.cached) await new Promise((r) => setTimeout(r, CALL_GAP_MS));
    if (!inv.rows) return { kind: "unknown", reason: inv.reason ?? "송장 대기 주문을 읽지 못했습니다" };
    const hit = sheetItemOf(inv.sheets, box, vendorItemId);
    if (!hit) return { kind: "unknown", reason: `송장 대기 목록에서 박스 ${box} · 옵션 ${vendorItemId} 품목을 찾지 못했습니다` };
    const sku = hit.item.externalVendorSkuCode?.trim() || null;
    const mode = modeOfVendorSku(sku);
    const ref = proxyKeyOf(box, vendorItemId);
    if (!ref) return { kind: "unknown", reason: "주문 아이템 키를 만들 수 없습니다" };
    if (mode === "overseas_stock" && sku) {
      const task = overseasTaskOf(hit.sheet, readListings(), hit.item);
      if (!task) return { kind: "unknown", reason: `사입 코드 ${sku} 를 읽지 못했습니다` };
      return { kind: "stock", ref, vendorSku: sku, qty: task.qty, name: hit.item.vendorItemName ?? hit.item.sellerProductName ?? "사입 상품" };
    }
    if (mode === "overseas_proxy") return { kind: "proxy", ref };
    return { kind: "none" };
  } catch (error) {
    return { kind: "unknown", reason: message(error) };
  }
}

const FIX_BY_ADJUST = "사입 재고 화면에서 '조정'으로 빼 맞추십시오";

/** 등록 성공 뒤 — 사입이면 재고 장부에 출고, 구매대행이면 진행을 "발송"으로. 실패해도 송장 등록 성공은 그대로 알린다 */
function applyAfterInvoice(plan: AfterPlan, worker: string | null): string | null {
  if (plan.kind === "none") return null;
  if (plan.kind === "unknown") {
    // 품목을 못 정했을 때 — 사입 상품이 하나라도 있을 때만 알린다(국내만 파는 동안은 말하지 않는다)
    const hasStock = readListings().some((l) => modeOfListing(l) === "overseas_stock");
    return hasStock ? `사입 상품이었다면 재고에서 자동으로 빼지 못했습니다(${plan.reason}) — ${FIX_BY_ADJUST}` : null;
  }
  try {
    const db = openOperationsDb();
    try {
      if (plan.kind === "stock") {
        const r = recordShipped(db, { ref: plan.ref, vendorSku: plan.vendorSku, qty: plan.qty, note: plan.name }, worker);
        if (!r.ok) return `재고 출고 기록 실패(송장은 등록됨) — ${r.reason} · ${FIX_BY_ADJUST}`;
        if (!r.value.inserted) return "이 주문의 출고는 이미 재고에서 뺐습니다";
        logWrite(worker, "stock-shipped", r.value.vendorSku, `출고 ${plan.qty}개 · 주문 아이템 ${plan.ref}`);
        return `사입 재고에서 ${plan.qty}개를 뺐습니다`;
      }
      const r = saveProxyProgress(db, { key: plan.ref, stage: "shipped" }, worker);
      if (!r.ok) return `구매대행 진행 기록 실패(송장은 등록됨) — ${r.reason}`;
      logWrite(worker, "proxy-stage", plan.ref, "발송(송장 등록)");
      return "구매대행 진행을 '발송'으로 적었습니다";
    } finally {
      db.close();
    }
  } catch (error) {
    return plan.kind === "stock"
      ? `재고 출고 기록 실패(송장은 등록됨) — ${message(error)} · ${FIX_BY_ADJUST}`
      : `구매대행 진행 기록 실패(송장은 등록됨) — ${message(error)}`;
  }
}

/**
 * #44 송장 등록 — 🔴 쿠팡 쓰기(6개월 안 같은 번호 재등록 불가). 옛 orders/invoice 그대로.
 * 성공하면 매입 방식별 뒤처리(사입 재고 출고 · 구매대행 발송)를 sourcing.db 에 적는다 — 같은 주문은 한 번만.
 * 🔴 쿠팡 쓰기가 성공한 뒤에는 어떤 예외도 "실패" 응답이 되지 않게 — 처리자·뒤처리 계획은 쓰기 전에 정하고, 뒤처리는 안에서 삼켜 문장으로 붙인다.
 */
export async function POST(req: NextRequest) {
  const box = idAfter(req.nextUrl.pathname, "orders");
  if (box === null) return fail("shipmentBoxId(숫자)가 필요합니다", 400);
  let body: { orderId?: unknown; vendorItemId?: unknown; deliveryCompanyCode?: unknown; invoiceNumber?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  let res: Response;
  let plan: AfterPlan;
  let worker: string | null;
  try {
    worker = await workerName();
    plan = await planAfterInvoice(box, body.vendorItemId);
    res = await forwardPost(legacy, req, "/api/orders/invoice", { shipmentBoxId: box, orderId: body.orderId, vendorItemId: body.vendorItemId, deliveryCompanyCode: body.deliveryCompanyCode, invoiceNumber: body.invoiceNumber });
  } catch (error) {
    return fail(`송장을 처리하지 못했습니다 — ${message(error)}`, 500);
  }
  try {
    const j = (await res.clone().json()) as { ok?: boolean; done?: string };
    if (!j.ok) return res;
    const note = applyAfterInvoice(plan, worker);
    return note ? Response.json({ ...j, done: `${j.done ?? "완료"} · ${note}` }) : res;
  } catch (error) {
    // 쿠팡 쓰기 결과는 이미 정해졌다 — 뒤처리 오류로 실패를 지어내지 않는다
    console.error("[invoice] 송장 등록 뒤처리 오류", error);
    return res;
  }
}
