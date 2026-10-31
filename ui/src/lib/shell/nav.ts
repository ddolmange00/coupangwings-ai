import type { IconName } from "../ui/icons";

/**
 * 사이드바 — 브리핑 · 소싱 · 판매현황 · CS · 설정.
 * 예전 화면은 지우지 않고 더보기(sidebar false)에 둔다.
 */
export type NavGroupId = "briefing" | "sourcing" | "selling" | "cs" | "settings";
export type DockId = "briefing" | "sourcing" | "selling" | "settings" | "partner" | "cs";

export interface NavItem {
  id: string;
  label: string;
  /** 새 앱 안 경로(base 제외) */
  route: string;
  /** 이 쿼리가 모두 있을 때만 이 항목(같은 경로를 탭이 나눌 때) */
  search?: string;
  legacy: string;
  icon: IconName;
  spa: boolean;
  group: NavGroupId;
  dock: DockId;
  sidebar: boolean;
  ownerOnly?: boolean;
}

export const NAV_GROUPS: readonly { id: NavGroupId; label: string | null }[] = [
  { id: "briefing", label: null },
  { id: "sourcing", label: "소싱" },
  { id: "selling", label: "판매현황" },
  { id: "cs", label: null },
  { id: "settings", label: null },
];

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "briefing", label: "브리핑", route: "/", legacy: "/", icon: "today", spa: true, group: "briefing", dock: "briefing", sidebar: true },
  { id: "keywords", label: "추천 키워드", route: "/sourcing", legacy: "/sourcing", icon: "sourcing", spa: true, group: "sourcing", dock: "sourcing", sidebar: true },
  { id: "find", label: "검색", route: "/sourcing", search: "scope=search", legacy: "/sourcing", icon: "search", spa: true, group: "sourcing", dock: "sourcing", sidebar: true },
  { id: "ai", label: "AI 소싱", route: "/sourcing/ai", legacy: "/review", icon: "review", spa: true, group: "sourcing", dock: "sourcing", sidebar: true },
  { id: "selling", label: "내 상품", route: "/products", legacy: "/products", icon: "products", spa: true, group: "selling", dock: "selling", sidebar: true },
  { id: "orders", label: "주문·발주", route: "/orders", legacy: "/orders", icon: "orders", spa: true, group: "selling", dock: "selling", sidebar: true },
  { id: "stock", label: "사입재고", route: "/stock", legacy: "/stock", icon: "stock", spa: true, group: "selling", dock: "selling", sidebar: true },
  { id: "results", label: "성과", route: "/results", legacy: "/ops", icon: "results", spa: true, group: "selling", dock: "selling", sidebar: true },
  { id: "ops", label: "운영 현황", route: "/ops", legacy: "/", icon: "today", spa: true, group: "selling", dock: "selling", sidebar: true },
  { id: "cs", label: "CS", route: "/orders", search: "tab=inquiry", legacy: "/orders", icon: "inbox", spa: true, group: "cs", dock: "cs", sidebar: true },
  { id: "review", label: "검수 목록", route: "/review", legacy: "/sourcing/drafts", icon: "review", spa: true, group: "sourcing", dock: "sourcing", sidebar: false },
  { id: "skus", label: "후보 SKU", route: "/sourcing/skus", legacy: "/sourcing", icon: "sourcing", spa: true, group: "sourcing", dock: "sourcing", sidebar: false },
  { id: "setup", label: "소싱 기준", route: "/sourcing/setup", legacy: "/sourcing/criteria", icon: "sliders", spa: true, group: "settings", dock: "settings", sidebar: false },
  { id: "partner", label: "파트너", route: "/partner", legacy: "/partner", icon: "partner", spa: true, group: "settings", dock: "partner", sidebar: false },
  { id: "settings", label: "설정", route: "/settings", legacy: "/settings", icon: "settings", spa: true, group: "settings", dock: "settings", sidebar: true, ownerOnly: true },
];

export const SELLING_TABS: readonly { id: string; label: string; route: string }[] = [
  { id: "selling", label: "내 상품", route: "/products" },
  { id: "orders", label: "주문·발주", route: "/orders" },
  { id: "stock", label: "사입재고", route: "/stock" },
  { id: "results", label: "성과", route: "/results" },
  { id: "ops", label: "운영 현황", route: "/ops" },
];

export function navItemsFor(role: "owner" | "partner", sidebarOnly = false): readonly NavItem[] {
  return NAV_ITEMS.filter((i) => {
    if (role !== "owner" && i.ownerOnly) return false;
    if (sidebarOnly && !i.sidebar && !(role === "partner" && i.id === "partner")) return false;
    if (sidebarOnly && role === "owner" && i.id === "partner") return false;
    return true;
  });
}

export function navSections(
  role: "owner" | "partner",
  exclude: readonly string[] = [],
  sidebarOnly = false,
): { id: NavGroupId; label: string | null; items: NavItem[] }[] {
  const items = navItemsFor(role, sidebarOnly).filter((i) => !exclude.includes(i.id));
  return NAV_GROUPS.map((g) => ({ ...g, items: items.filter((i) => i.group === g.id) })).filter((g) => g.items.length > 0);
}

export function dockItemsFor(role: "owner" | "partner"): readonly { id: DockId; label: string }[] {
  const base: { id: DockId; label: string }[] = [
    { id: "briefing", label: "브리핑" },
    { id: "sourcing", label: "소싱" },
    { id: "selling", label: "판매" },
  ];
  return role === "owner" ? [...base, { id: "settings", label: "설정" }] : [...base, { id: "partner", label: "파트너" }];
}

export const DOCK_ITEMS: readonly { id: string; label: string }[] = dockItemsFor("owner");

export function dockTabFor(path: string, role: "owner" | "partner" = "owner", search = ""): string | null {
  const item = navItemFor(path, search);
  if (item === null) return null;
  const dock = role === "owner" && item.dock === "partner" ? "settings" : role === "partner" && item.dock === "settings" ? "partner" : item.dock;
  return dockItemsFor(role).some((d) => d.id === dock) ? dock : "more";
}

export function hidesDock(routeId: string | null): boolean {
  return routeId === "/review/[draftId]";
}

function searchHits(item: NavItem, search: string): boolean {
  if (!item.search) return true;
  const want = new URLSearchParams(item.search);
  const got = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  for (const [key, value] of want) if (got.get(key) !== value) return false;
  return true;
}

/** 앱 안 경로가 어느 항목에 속하나. search 가 있는 항목이 같은 경로의 기본 항목보다 우선한다. */
export function navItemFor(path: string, search = ""): NavItem | null {
  let best: NavItem | null = null;
  let bestScore = -1;
  for (const item of NAV_ITEMS) {
    const hit = item.route === "/" ? path === "/" : path === item.route || path.startsWith(`${item.route}/`);
    if (!hit || !searchHits(item, search)) continue;
    const score = item.route.length + (item.search ? 1_000 : 0);
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}

export function crossesScreens(from: string | null, to: string | null): boolean {
  if (from === null || to === null || from === to) return false;
  const group = (id: string) => /^(.*\/\([^/)]+\))(?:\/|$)/.exec(id)?.[1] ?? null;
  const g = group(from);
  return g === null || g !== group(to);
}

export const SOURCING_TABS: readonly { id: string; label: string; route: string; legacy: string; spa: boolean }[] = [
  { id: "explore", label: "추천 키워드", route: "/sourcing", legacy: "/sourcing", spa: true },
  { id: "skus", label: "후보 SKU", route: "/sourcing/skus", legacy: "/sourcing", spa: true },
  { id: "setup", label: "기준", route: "/sourcing/setup", legacy: "/sourcing/criteria", spa: true },
];
