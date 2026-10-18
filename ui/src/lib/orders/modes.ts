import { MODE_LABEL, modeOfVendorSku, type ProxyStage, type SourcingMode } from "../api/contract/operations.ts";
import type { ApproveRow, InvoiceRow, OrdersTab } from "../api/contract/orders.ts";

/**
 * S11 매입 방식 구분(?mode=) — 순수 함수(시험 대상).
 * 방식은 판매자 상품코드로만 정한다(contract operations.ts modeOfVendorSku — 두 번째 판정 없음).
 * 문의·반품은 발주서에 상품코드가 없어 방식으로 나누지 않는다(전체를 보여 주고 그렇다고 말한다).
 */

export type ModeFilter = SourcingMode | "all";

export const MODE_ORDER: readonly SourcingMode[] = ["domestic", "overseas_proxy", "overseas_stock"];

export const MODE_TABS: readonly { id: ModeFilter; label: string; short: string }[] = [
  { id: "all", label: "전체", short: "전체" },
  { id: "domestic", label: MODE_LABEL.domestic, short: "위탁" },
  { id: "overseas_proxy", label: MODE_LABEL.overseas_proxy, short: "구매대행" },
  { id: "overseas_stock", label: MODE_LABEL.overseas_stock, short: "사입" },
];

/** 이 화면의 무엇을 하나 — 방식마다 한 줄(화면 머리) */
export const MODE_HINT: Readonly<Record<ModeFilter, string>> = {
  all: "모든 주문 · 방식은 판매자 상품코드로 나눕니다",
  domestic: "주문이 오면 도매매(위탁)에서 고객 주소로 주문하고, 공급사 송장을 아래에 올립니다",
  overseas_proxy: "주문이 오면 해외 판매처에서 사서 배대지로 보냅니다 — 구매·결제는 사람이 하고, 여기서는 한 일을 적습니다",
  overseas_stock: "미리 들여온 국내 재고에서 포장해 보냅니다 — 이 앱에서 송장을 올리면 재고에서 자동으로 빠집니다",
};

export function modeFrom(raw: string | null): ModeFilter {
  return MODE_TABS.find((m) => m.id === raw)?.id ?? "all";
}

/** 방식별 화면 탭 — 구매대행은 맨 앞에 "해외 구매 할 일" 보드가 붙는다 */
export type OrdersView = OrdersTab | "proxy";

export function viewsFor(mode: ModeFilter): readonly OrdersView[] {
  const queues: OrdersView[] = ["approve", "invoice", "shipping", "cancel", "inquiry", "callcenter", "return", "exchange"];
  return mode === "overseas_proxy" ? ["proxy", ...queues] : queues;
}

/** 주소의 tab — 없거나 이 방식에 없는 탭이면 방식의 첫 탭(구매대행 = 보드, 사입 = 송장 입력) */
export function viewFrom(raw: string | null, mode: ModeFilter): OrdersView {
  const views = viewsFor(mode);
  const hit = views.find((v) => v === raw);
  if (hit) return hit;
  if (mode === "overseas_stock") return "invoice";
  return views[0]!;
}

export function inMode(row: { vendorSku: string | null }, mode: ModeFilter): boolean {
  return mode === "all" || modeOfVendorSku(row.vendorSku) === mode;
}

export function ordersHref(base: string, mode: ModeFilter, view: OrdersView): string {
  const q = new URLSearchParams();
  if (mode !== "all") q.set("mode", mode);
  const first = mode === "overseas_proxy" ? "proxy" : mode === "overseas_stock" ? "invoice" : "approve";
  if (view !== first) q.set("tab", view);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

/** 방식 탭 건수 — 승인 + 송장 대기 주문 중 그 방식(상품코드를 모르는 주문은 "전체"에만 든다) */
export function modeCounts(approve: readonly ApproveRow[] | null, invoice: readonly InvoiceRow[] | null): Record<ModeFilter, number | null> {
  if (!approve || !invoice) return { all: null, domestic: null, overseas_proxy: null, overseas_stock: null };
  const rows = [...approve, ...invoice];
  const n = (m: SourcingMode) => rows.filter((r) => modeOfVendorSku(r.vendorSku) === m).length;
  return { all: rows.length, domestic: n("domestic"), overseas_proxy: n("overseas_proxy"), overseas_stock: n("overseas_stock") };
}

// ── 해외 구매 할 일 보드 ─────────────────────────────────────────────

export const STAGE_FLOW: readonly ProxyStage[] = ["todo", "bought", "warehouse", "shipped"];

/** 다음 단계와 그 버튼 말 — 발송·취소 다음은 없다 */
export function nextStage(stage: ProxyStage): { stage: ProxyStage; label: string } | null {
  switch (stage) {
    case "todo":
      return { stage: "bought", label: "해외에서 샀음" };
    case "bought":
      return { stage: "warehouse", label: "배대지에 도착함" };
    case "warehouse":
      return { stage: "shipped", label: "국내로 발송함" };
    default:
      return null;
  }
}

export function prevStage(stage: ProxyStage): ProxyStage | null {
  if (stage === "canceled") return "todo";
  const i = STAGE_FLOW.indexOf(stage);
  return i > 0 ? STAGE_FLOW[i - 1]! : null;
}

/** 실결제액 입력 — 쉼표·원·공백 허용, 비우면 null */
export function parseKrw(raw: string): { ok: true; value: number | null } | { ok: false; reason: string } {
  const v = raw.replace(/[\s,원₩]/g, "");
  if (!v) return { ok: true, value: null };
  if (!/^\d+$/.test(v)) return { ok: false, reason: "실결제액은 숫자(원)만 됩니다" };
  const n = Number(v);
  if (n > 100_000_000) return { ok: false, reason: "실결제액이 1억 원을 넘습니다 — 확인하십시오" };
  return { ok: true, value: n };
}

/** 통관 경고 중 늘 붙는 안내(우편번호 대조 불가)는 문제 목록이 아니라 안내로 따로 보인다 */
export function splitCustomsWarnings(warnings: readonly string[]): { problems: string[]; notes: string[] } {
  const notes = warnings.filter((w) => w.includes("2026-02-02"));
  return { problems: warnings.filter((w) => !notes.includes(w)), notes };
}

/** 통관용 전화(E.164 "+82-10-1111-2222") → 배대지 신청서에 넣는 국내 형식 "010-1111-2222". 못 읽으면 원문 */
export function localPhone(raw: string | null): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("82")) d = `0${d.slice(2).replace(/^0/, "")}`;
  if (/^01\d{8,9}$/.test(d)) return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  return raw;
}
