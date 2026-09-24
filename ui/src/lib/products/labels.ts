import type { ProductFilter, ProductItem, Registration } from "../api/contract/products";

/**
 * S9·S10 표기와 수정 검사 — 순수 함수(시험 대상).
 */

export const FILTERS: readonly { id: ProductFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "blocked", label: "노출제한" },
  { id: "alert", label: "공급사 경보" },
  { id: "belowFloor", label: "손익분기 미달" },
];

export function filterFrom(raw: string | null): ProductFilter {
  return FILTERS.find((f) => f.id === raw)?.id ?? "all";
}

export function registrationText(r: Registration): string {
  if (r.via === "external") return "외부 등록";
  return `이 앱${r.by ? ` · ${r.by}` : ""}`;
}

/** 쿠팡 상태어 → 판정 모양(E-1 판정 역할): ok 승인·판매 · pend 승인대기 · neg 반려 · neutral 그 밖 */
export function statusTone(status: string | null): "ok" | "pend" | "neg" | "neutral" {
  if (!status) return "neutral";
  if (status.includes("반려")) return "neg";
  if (status.includes("대기")) return "pend";
  if (status.includes("승인완료") || status.includes("판매중")) return "ok";
  return "neutral";
}

export type PriceCheck = { ok: true; price: number; ratio: number; needsForce: boolean } | { ok: false; reason: string };

/** 판매가 입력 — 10원 단위 양수. 50% 넘게 바뀌면 강제 체크가 필요하다(쿠팡이 막는다) */
export function checkPrice(raw: string, before: number | null): PriceCheck {
  const price = Number(raw.replace(/[^\d]/g, ""));
  if (!raw.trim() || !Number.isFinite(price) || price <= 0) return { ok: false, reason: "판매가를 숫자로 넣으십시오" };
  if (price % 10 !== 0) return { ok: false, reason: "판매가는 10원 단위입니다" };
  const ratio = before ? (price - before) / before : 0;
  return { ok: true, price, ratio, needsForce: Math.abs(ratio) > 0.5 };
}

export type QtyCheck = { ok: true; quantity: number } | { ok: false; reason: string };

export function checkQuantity(raw: string): QtyCheck {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return { ok: false, reason: "재고는 0 이상 정수입니다" };
  return { ok: true, quantity: Number(t) };
}

/** 수정 가능한 옵션인가 — 임시저장이면 옵션ID 가 없다 */
export function editable(item: ProductItem): boolean {
  return item.vendorItemId !== null;
}
