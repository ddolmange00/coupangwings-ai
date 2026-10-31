import type { IconName } from "../ui/icons";

/**
 * 주 메뉴 4개(오늘 데스크 · 판매 중 · 직접 찾기 · 설정). 예전 화면 경로는 지우지 않고 판매 중 탭·더보기에 둔다.
 * sidebar false = 좌 내비 4칸에는 없고, 좁은 화면 더보기와 판매 중 탭에서 연다.
 * dock = 좁은 화면 아래 탭이 가리키는 칸.
 */
export type NavGroupId = "desk" | "selling" | "find" | "settings";
export type DockId = "desk" | "selling" | "find" | "settings" | "partner";

export interface NavItem {
  id: string;
  label: string;
  /** 새 앱 안 경로(base 제외) */
  route: string;
  legacy: string;
  icon: IconName;
  spa: boolean;
  group: NavGroupId;
  /** 좁은 화면 아래 탭 */
  dock: DockId;
  /** false 면 좌 내비 4칸에서 뺀다 */
  sidebar: boolean;
  /** 주인만 — 동업자 메뉴에는 없다(서버도 403, ui/README.md E-2) */
  ownerOnly?: boolean;
}

/** 묶음 순서. 좌 내비는 sidebar 항목만 그리므로 묶음 이름은 쓰지 않는다 */
export const NAV_GROUPS: readonly { id: NavGroupId; label: string | null }[] = [
  { id: "desk", label: null },
  { id: "selling", label: "판매 중" },
  { id: "find", label: "직접 찾기" },
  { id: "settings", label: "설정" },
];

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "desk", label: "오늘 데스크", route: "/", legacy: "/", icon: "today", spa: true, group: "desk", dock: "desk", sidebar: true },
  { id: "selling", label: "판매 중", route: "/products", legacy: "/products", icon: "products", spa: true, group: "selling", dock: "selling", sidebar: true },
  { id: "orders", label: "주문·발주", route: "/orders", legacy: "/orders", icon: "orders", spa: true, group: "selling", dock: "selling", sidebar: false },
  { id: "stock", label: "사입 재고", route: "/stock", legacy: "/stock", icon: "stock", spa: true, group: "selling", dock: "selling", sidebar: false },
  { id: "results", label: "성과", route: "/results", legacy: "/ops", icon: "results", spa: true, group: "selling", dock: "selling", sidebar: false },
  { id: "ops", label: "운영 현황", route: "/ops", legacy: "/", icon: "today", spa: true, group: "selling", dock: "selling", sidebar: false },
  { id: "find", label: "직접 찾기", route: "/sourcing", legacy: "/sourcing", icon: "sourcing", spa: true, group: "find", dock: "find", sidebar: true },
  { id: "review", label: "검수·등록", route: "/review", legacy: "/sourcing/drafts", icon: "review", spa: true, group: "desk", dock: "desk", sidebar: false },
  { id: "setup", label: "소싱 기준", route: "/sourcing/setup", legacy: "/sourcing/criteria", icon: "sliders", spa: true, group: "settings", dock: "settings", sidebar: false },
  { id: "partner", label: "파트너", route: "/partner", legacy: "/partner", icon: "partner", spa: true, group: "settings", dock: "partner", sidebar: false },
  { id: "settings", label: "설정", route: "/settings", legacy: "/settings", icon: "settings", spa: true, group: "settings", dock: "settings", sidebar: true, ownerOnly: true },
];

/** 판매 중 화면 위 탭. 경로는 그대로다 */
export const SELLING_TABS: readonly { id: string; label: string; route: string }[] = [
  { id: "selling", label: "내 상품", route: "/products" },
  { id: "orders", label: "주문·발주", route: "/orders" },
  { id: "stock", label: "사입 재고", route: "/stock" },
  { id: "results", label: "성과", route: "/results" },
  { id: "ops", label: "운영 현황", route: "/ops" },
];

/** 이 역할이 볼 메뉴. sidebarOnly 면 좌 내비 4칸만 */
export function navItemsFor(role: "owner" | "partner", sidebarOnly = false): readonly NavItem[] {
  return NAV_ITEMS.filter((i) => {
    if (role !== "owner" && i.ownerOnly) return false;
    if (sidebarOnly && !i.sidebar && !(role === "partner" && i.id === "partner")) return false;
    if (sidebarOnly && role === "owner" && i.id === "partner") return false;
    return true;
  });
}

/** 묶음별 메뉴 — 빈 묶음은 뺀다. exclude = 이미 다른 곳(좁은 화면 아래 탭 막대)에 있는 항목 */
export function navSections(
  role: "owner" | "partner",
  exclude: readonly string[] = [],
  sidebarOnly = false,
): { id: NavGroupId; label: string | null; items: NavItem[] }[] {
  const items = navItemsFor(role, sidebarOnly).filter((i) => !exclude.includes(i.id));
  return NAV_GROUPS.map((g) => ({ ...g, items: items.filter((i) => i.group === g.id) })).filter((g) => g.items.length > 0);
}

/**
 * 좁은 화면 아래 탭 — 주 메뉴 4칸. 동업자는 설정 대신 파트너.
 * 판매 중·직접 찾기 안의 화면은 그 칸이 켜지고, 더보기 시트에 나머지 경로가 있다.
 */
export function dockItemsFor(role: "owner" | "partner"): readonly { id: DockId; label: string }[] {
  const base: { id: DockId; label: string }[] = [
    { id: "desk", label: "데스크" },
    { id: "selling", label: "판매" },
    { id: "find", label: "찾기" },
  ];
  return role === "owner" ? [...base, { id: "settings", label: "설정" }] : [...base, { id: "partner", label: "파트너" }];
}

/** 주인 기준 4칸 — 시트가 빼는 목록의 기본값 */
export const DOCK_ITEMS: readonly { id: string; label: string }[] = dockItemsFor("owner");

/** 아래 탭 막대에서 켜질 칸. 막대에 없는 경로(검수 상세 등)는 more */
export function dockTabFor(path: string, role: "owner" | "partner" = "owner"): string | null {
  const item = navItemFor(path);
  if (item === null) return null;
  const dock = role === "owner" && item.dock === "partner" ? "settings" : role === "partner" && item.dock === "settings" ? "partner" : item.dock;
  return dockItemsFor(role).some((d) => d.id === dock) ? dock : "more";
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
