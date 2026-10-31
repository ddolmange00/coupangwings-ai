<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { Pathname } from "$app/types";
  import Icon from "../ui/Icon.svelte";
  import type { IconName } from "../ui/icons";
  import { appPath } from "./appPath";
  import { NAV_ITEMS, dockItemsFor, dockTabFor } from "./nav";

  /**
   * 좁은 화면(<768px) 주 내비 — 화면 아래에 붙은 탭 막대(A-2, 2026-10-10). 홈 · 주문 · 검수 · 상품 + 더보기(나머지는 시트).
   * 엄지가 닿는 자리라 칸마다 높이 56px · 폭은 막대를 5등분. 아이폰 홈 막대 자리(safe-area-inset-bottom)만큼 아래를 띄운다.
   * 지금 화면 = 아이콘 뒤 보라 틴트 알약 + 보라 굵은 글씨(역할 "위치"). 더보기 시트 안 화면(소싱·사입 재고·성과…)이면 더보기가 켜진다.
   */
  let { moreOpen, onmore, role }: { moreOpen: boolean; onmore: () => void; role: "owner" | "partner" } = $props();

  const here = $derived(dockTabFor(appPath(page.url.pathname), role));
  const ICON: Record<string, IconName> = { briefing: "home" };
  const tabs = $derived(
    dockItemsFor(role).map((d) => {
      const item = NAV_ITEMS.find((i) => i.id === d.id) ?? NAV_ITEMS.find((i) => i.dock === d.id && !i.search);
      return { id: d.id, label: d.label, icon: ICON[d.id] ?? item?.icon ?? "more", href: resolve((item?.route ?? "/") as Pathname) };
    }),
  );
</script>

<nav class="dock" aria-label="주 메뉴">
  {#each tabs as t (t.id)}
    <a class="tab" class:on={here === t.id} href={t.href} aria-current={here === t.id ? "page" : undefined}>
      <span class="pill"><Icon name={t.icon} size={22} /></span>
      <span class="lbl">{t.label}</span>
    </a>
  {/each}
  <button type="button" class="tab" class:on={here === "more"} aria-haspopup="dialog" aria-expanded={moreOpen} onclick={onmore}>
    <span class="pill"><Icon name="more" size={22} /></span>
    <span class="lbl">더보기</span>
  </button>
</nav>

<style>
  .dock {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: var(--z-topbar);
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    padding: 4px max(4px, env(safe-area-inset-left)) env(safe-area-inset-bottom) max(4px, env(safe-area-inset-right));
    border-top: var(--line);
    background: var(--canvas);
    /* 화면 전환 때 본문과 함께 사라졌다 나타나지 않게(app.css "화면 전환") */
    view-transition-name: shell-dock;
  }
  .tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-height: 56px;
    padding: 4px 0 6px;
    border: 0;
    background: none;
    color: var(--ink-2);
    font: inherit;
    text-decoration: none;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--dur-press) var(--ease-out-quart);
  }
  .tab:active {
    transform: scale(0.96);
  }
  .tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: var(--radius-md);
  }
  .pill {
    display: grid;
    place-items: center;
    width: 52px;
    height: 28px;
    border-radius: var(--radius-pill);
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .lbl {
    font-size: var(--fs-aux);
    font-weight: 500;
    line-height: var(--lh-aux);
    white-space: nowrap;
  }
  .tab.on {
    color: var(--accent-strong);
  }
  .tab.on .pill {
    background: var(--accent-tint);
  }
  .tab.on .lbl {
    font-weight: 700;
  }
  @media (hover: hover) {
    .tab:hover .pill {
      background: var(--hover);
    }
    .tab.on:hover .pill {
      background: var(--accent-tint-hover);
    }
  }
  @media (min-width: 768px) {
    .dock {
      display: none;
    }
  }
</style>
