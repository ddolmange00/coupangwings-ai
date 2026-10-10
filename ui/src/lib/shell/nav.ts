import type { IconName } from "../ui/icons";

/**
 * 내비게이션 9항목 — 하는 일 순서로 묶는다(ui/README.md A-2, 2026-10-10 개편): 오늘 · 찾기 · 올리기 · 팔기 · 보기 · (보조).
 * spa = 새 화면이 이 앱 안에 있다. false 면 옛 Next 화면(legacy)으로 가는 링크 + "이전 화면" 표시.
 * 🔴 새 화면을 만들면 그 항목의 spa 를 true 로 바꾼다. 없는 화면을 빈 자리표시로 채우지 않는다.
 * legacy = 옛 화면 주소(ui/README.md A-1 판정표의 정본 화면). paths.base 밖(/v2 가 아닌 /)에 있다. 옛 화면이 없는 새 화면은 route 와 같게 둔다.
 */
export type NavGroupId = "home" | "find" | "list" | "sell" | "see" | "aux";

export interface NavItem {
  id: string;
  label: string;
  /** 새 앱 안 경로(base 제외) */
  route: string;
  legacy: string;
  icon: IconName;
  spa: boolean;
  group: NavGroupId;
  /** 주인만 — 동업자 메뉴에는 없다(서버도 403, ui/README.md E-2) */
  ownerOnly?: boolean;
}

/** 묶음 순서와 이름 — label null = 이름 없이 괘선만(오늘 · 보조) */
export const NAV_GROUPS: readonly { id: NavGroupId; label: string | null }[] = [
  { id: "home", label: null },
  { id: "find", label: "찾기" },
  { id: "list", label: "올리기" },
  { id: "sell", label: "팔기" },
  { id: "see", label: "보기" },
  { id: "aux", label: null },
];

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "today", label: "오늘", route: "/", legacy: "/", icon: "today", spa: true, group: "home" },
  { id: "sourcing", label: "소싱", route: "/sourcing", legacy: "/sourcing", icon: "sourcing", spa: true, group: "find" },
  { id: "review", label: "검수·등록", route: "/review", legacy: "/sourcing/drafts", icon: "review", spa: true, group: "list" },
  { id: "products", label: "내 상품", route: "/products", legacy: "/products", icon: "products", spa: true, group: "sell" },
  { id: "orders", label: "주문·발주", route: "/orders", legacy: "/orders", icon: "orders", spa: true, group: "sell" },
  { id: "stock", label: "사입 재고", route: "/stock", legacy: "/stock", icon: "stock", spa: true, group: "sell" },
  { id: "results", label: "성과", route: "/results", legacy: "/ops", icon: "results", spa: true, group: "see" },
  { id: "partner", label: "파트너", route: "/partner", legacy: "/partner", icon: "partner", spa: true, group: "aux" },
  { id: "settings", label: "설정", route: "/settings", legacy: "/settings", icon: "settings", spa: true, group: "aux", ownerOnly: true },
];

/** 이 역할이 볼 메뉴 */
export function navItemsFor(role: "owner" | "partner"): readonly NavItem[] {
  return NAV_ITEMS.filter((i) => role === "owner" || !i.ownerOnly);
}

/** 묶음별 메뉴 — 빈 묶음은 뺀다. exclude = 이미 다른 곳(좁은 화면 아래 탭 막대)에 있는 항목 */
export function navSections(
  role: "owner" | "partner",
  exclude: readonly string[] = [],
): { id: NavGroupId; label: string | null; items: NavItem[] }[] {
  const items = navItemsFor(role).filter((i) => !exclude.includes(i.id));
  return NAV_GROUPS.map((g) => ({ ...g, items: items.filter((i) => i.group === g.id) })).filter((g) => g.items.length > 0);
}

/**
 * 좁은 화면(<768px) 아래 탭 막대 — 손이 가장 자주 가는 4곳 + 더보기(나머지는 더보기 시트).
 * label 은 막대가 좁아 짧은 이름을 쓴다(같은 항목의 긴 이름은 시트·좌 내비).
 */
export const DOCK_ITEMS: readonly { id: string; label: string }[] = [
  { id: "today", label: "홈" },
  { id: "orders", label: "주문" },
  { id: "review", label: "검수" },
  { id: "products", label: "상품" },
];

/** 아래 탭 막대에서 켜질 칸 — 막대 4곳 중 하나, 아니면 "more"(더보기 시트 안 화면), 어느 메뉴에도 없으면 null */
export function dockTabFor(path: string): string | null {
  const item = navItemFor(path);
  if (item === null) return null;
  return DOCK_ITEMS.some((d) => d.id === item.id) ? item.id : "more";
}

/**
 * 아래 탭 막대를 숨길 화면(라우트 id) — 제 판정 단추를 화면 아래에 붙이는 작업 화면(검수·등록 초안 C-14).
 * 두 막대가 겹치면 판정 단추를 가린다. 숨긴 화면에서는 상단 [뒤로]·브라우저 뒤로가기로 나간다.
 */
export function hidesDock(routeId: string | null): boolean {
  return routeId === "/review/[draftId]";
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
 * 화면 전환 연출(+layout.svelte onNavigate)을 할 이동인가 — 라우트 id(예 "/orders", "/sourcing/(explore)/k/[keyword]") 비교.
 * 하지 않는 이동: 같은 라우트(탭·필터처럼 주소 query 만 바뀜) · 같은 (묶음) 레이아웃 안 이동(분할 칸 목록↔상세 —
 * 목록이 그대로 있는데 본문 전체가 깜박이면 안 된다) · 앱 밖/처음 진입(한쪽이 null).
 */
export function crossesScreens(from: string | null, to: string | null): boolean {
  if (from === null || to === null || from === to) return false;
  const group = (id: string) => /^(.*\/\([^/)]+\))(?:\/|$)/.exec(id)?.[1] ?? null;
  const g = group(from);
  return g === null || g !== group(to);
}

/**
 * 소싱 하위 탭(A-2: 탐색 · 후보 SKU · 기준). 아직 옮기지 않은 탭은 옛 화면으로 — 새 소싱 화면으로 바꾼 뒤에도
 * 옛 화면에만 있는 SKU 손익 카드(/sourcing)·조건·수집 시장(/sourcing/criteria)에 닿을 길을 남긴다.
 */
export const SOURCING_TABS: readonly { id: string; label: string; route: string; legacy: string; spa: boolean }[] = [
  { id: "explore", label: "탐색", route: "/sourcing", legacy: "/sourcing", spa: true },
  { id: "skus", label: "후보 SKU", route: "/sourcing/skus", legacy: "/sourcing", spa: true },
  { id: "setup", label: "기준", route: "/sourcing/setup", legacy: "/sourcing/criteria", spa: true },
];
