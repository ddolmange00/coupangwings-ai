import type { IconName } from "../ui/icons";

/**
 * 내비게이션 8항목(주 6 + 보조 2) — ui/README.md A-2.
 * spa = 새 화면이 이 앱 안에 있다. false 면 옛 Next 화면(legacy)으로 가는 링크 + "이전 화면" 표시.
 * 🔴 새 화면을 만들면 그 항목의 spa 를 true 로 바꾼다. 없는 화면을 빈 자리표시로 채우지 않는다.
 * legacy = 옛 화면 주소(ui/README.md A-1 판정표의 정본 화면). paths.base 밖(/v2 가 아닌 /)에 있다.
 */
export interface NavItem {
  id: string;
  label: string;
  /** 새 앱 안 경로(base 제외) */
  route: string;
  legacy: string;
  icon: IconName;
  spa: boolean;
  group: "main" | "aux";
  /** 주인만 — 동업자 메뉴에는 없다(서버도 403, ui/README.md E-2) */
  ownerOnly?: boolean;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "today", label: "오늘", route: "/", legacy: "/", icon: "today", spa: false, group: "main" },
  { id: "sourcing", label: "소싱", route: "/sourcing", legacy: "/sourcing", icon: "sourcing", spa: true, group: "main" },
  { id: "review", label: "검수·등록", route: "/review", legacy: "/sourcing/drafts", icon: "review", spa: false, group: "main" },
  { id: "products", label: "내 상품", route: "/products", legacy: "/products", icon: "products", spa: false, group: "main" },
  { id: "orders", label: "주문·문의", route: "/orders", legacy: "/orders", icon: "orders", spa: false, group: "main" },
  { id: "results", label: "성과", route: "/results", legacy: "/ops", icon: "results", spa: false, group: "main" },
  { id: "partner", label: "파트너", route: "/partner", legacy: "/partner", icon: "partner", spa: false, group: "aux" },
  { id: "settings", label: "설정", route: "/settings", legacy: "/settings", icon: "settings", spa: false, group: "aux", ownerOnly: true },
];

/** 이 역할이 볼 메뉴 */
export function navItemsFor(role: "owner" | "partner"): readonly NavItem[] {
  return NAV_ITEMS.filter((i) => role === "owner" || !i.ownerOnly);
}

/** 앱 안 경로(base 제외)가 어느 항목에 속하나 — 가장 긴 접두어. 없으면 null. */
export function navItemFor(path: string): NavItem | null {
  let best: NavItem | null = null;
  for (const item of NAV_ITEMS) {
    const hit = item.route === "/" ? path === "/" : path === item.route || path.startsWith(`${item.route}/`);
    if (hit && (best === null || item.route.length > best.route.length)) best = item;
  }
  return best;
}

/**
 * 소싱 하위 탭(A-2: 탐색 · 후보 SKU · 기준). 아직 옮기지 않은 탭은 옛 화면으로 — 새 소싱 화면으로 바꾼 뒤에도
 * 옛 화면에만 있는 SKU 손익 카드(/sourcing)·조건·수집 시장(/sourcing/criteria)에 닿을 길을 남긴다.
 */
export const SOURCING_TABS: readonly { id: string; label: string; route: string; legacy: string; spa: boolean }[] = [
  { id: "explore", label: "탐색", route: "/sourcing", legacy: "/sourcing", spa: true },
  { id: "skus", label: "후보 SKU", route: "/sourcing/skus", legacy: "/sourcing", spa: false },
  { id: "setup", label: "기준", route: "/sourcing/setup", legacy: "/sourcing/criteria", spa: false },
];
