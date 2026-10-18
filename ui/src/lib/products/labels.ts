import { MODE_LABEL, type SourcingMode } from "../api/contract/operations.ts";
import type { ListingChip, PriceAction, PriceSuggestion, ProductFilter, ProductItem, ProductModeTab, Registration } from "../api/contract/products";

/**
 * S9·S10 표기와 수정 검사 — 순수 함수(시험 대상).
 */

export const FILTERS: readonly { id: ProductFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "blocked", label: "노출제한" },
  { id: "alert", label: "공급사 경보" },
  { id: "belowFloor", label: "손익분기 미달" },
  { id: "priceCheck", label: "가격 점검 필요" },
  { id: "rejected", label: "반려" },
];

export function filterFrom(raw: string | null): ProductFilter {
  return FILTERS.find((f) => f.id === raw)?.id ?? "all";
}

/** 방식 탭(주소 ?mode=) — "방식 모름"은 그런 상품이 있거나 지금 그 탭일 때만 보인다(modeTabsShown) */
export const MODE_TABS: readonly { id: ProductModeTab; label: string; short: string }[] = [
  { id: "all", label: "전체", short: "전체" },
  { id: "domestic", label: MODE_LABEL.domestic, short: "위탁" },
  { id: "overseas_proxy", label: MODE_LABEL.overseas_proxy, short: "구매대행" },
  { id: "overseas_stock", label: MODE_LABEL.overseas_stock, short: "사입" },
  { id: "unknown", label: "방식 모름", short: "모름" },
];

export function modeTabFrom(raw: string | null): ProductModeTab {
  return MODE_TABS.find((t) => t.id === raw)?.id ?? "all";
}

/** 보일 방식 탭 — 세 방식은 0건이어도 늘 보인다(운영 자리를 알게). "방식 모름"은 1건 이상이거나 지금 고른 탭일 때만 */
export function modeTabsShown(counts: Readonly<Record<ProductModeTab, number>> | null, current: ProductModeTab): typeof MODE_TABS {
  return MODE_TABS.filter((t) => t.id !== "unknown" || current === "unknown" || (counts?.unknown ?? 0) > 0);
}

/** 상품 한 줄의 방식 이름 — 모르면 "방식 모름"(국내로 간주하지 않는다) */
export function modeText(mode: SourcingMode | null): string {
  return mode === null ? "방식 모름" : MODE_LABEL[mode];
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

/**
 * 등록 상태 칩 — 글자 + 판정 모양(색만으로 뜻을 전하지 않는다). tone 은 statusTone 과 같은 역할 어휘.
 * 임시저장은 "승인요청 전"이라는 다음 행동을 함께 말한다.
 */
export const CHIP: Readonly<Record<ListingChip, { label: string; long: string; tone: "ok" | "pend" | "neg" | "neutral" }>> = {
  draft: { label: "임시저장", long: "임시저장 — 승인요청 전", tone: "neutral" },
  pending: { label: "승인 대기", long: "승인 대기 — 쿠팡 심사 중", tone: "pend" },
  approved: { label: "승인완료", long: "승인완료 — 판매 노출", tone: "ok" },
  rejected: { label: "반려", long: "반려 — 고쳐서 다시 요청", tone: "neg" },
  limited: { label: "노출제한", long: "노출제한 — 승인됐지만 노출이 막힘", tone: "neg" },
  deleted: { label: "삭제됨", long: "삭제된 상품", tone: "neutral" },
  unknown: { label: "상태 모름", long: "상태 모름", tone: "neutral" },
};

/** 가격 제안 한 단어 — 표·카드 꼬리표 */
export const PRICE_ACTION: Readonly<Record<PriceAction, { label: string; tone: "warn" | "act" | "quiet" }>> = {
  raise: { label: "올림 · 최소마진 미달", tone: "warn" },
  match: { label: "내림 · 같은 상품이 더 쌈", tone: "act" },
  up: { label: "올림 · 시세보다 쌈", tone: "act" },
  keep: { label: "유지", tone: "quiet" },
  unknown: { label: "모름", tone: "quiet" },
};

export interface PriceGroup {
  /** 같은 제안을 받은 옵션들(판매가·제안가·판정이 같다) */
  items: PriceSuggestion[];
  head: PriceSuggestion;
  /** 한 번에 바꿀 수 있는 옵션ID(바꿀 수 없는 옵션은 빠진다) */
  applicable: string[];
}

/**
 * 옵션이 여럿인 상품은 같은 판정·같은 값끼리 묶는다 — 12색 옵션이 같은 제안이면 한 줄 + "옵션 12개 모두 바꾸기".
 * 순서는 급한 판정 먼저(raise → match → up → keep → unknown), 같은 판정 안에서는 처음 나온 순서.
 */
export function groupSuggestions(items: readonly PriceSuggestion[]): PriceGroup[] {
  const order: PriceAction[] = ["raise", "match", "up", "keep", "unknown"];
  const groups = new Map<string, PriceSuggestion[]>();
  for (const it of items) {
    const key = `${it.action}|${it.salePrice ?? "-"}|${it.suggested ?? "-"}|${it.cost ?? "-"}|${it.applyBlock ?? ""}|${it.coupangMade ? "coupang" : ""}`;
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  return [...groups.values()]
    .map((g) => ({ items: g, head: g[0]!, applicable: g.filter((i) => i.vendorItemId !== null && i.applyBlock === null && i.suggested !== null).map((i) => i.vendorItemId!) }))
    .sort((a, b) => order.indexOf(a.head.action) - order.indexOf(b.head.action));
}

/** "12.3%" — 모르면 "—" */
export function pctText(r: number | null): string {
  return r === null ? "—" : `${(r * 100).toFixed(1)}%`;
}
