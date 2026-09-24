<script lang="ts">
  import { resolve } from "$app/paths";
  import Icon from "../ui/Icon.svelte";
  import BrandMark from "./BrandMark.svelte";
  import NavList from "./NavList.svelte";

  /** 좌 내비 208px / 접으면 56px(B-11 배치). 768px 이상에서만 보인다(좁은 화면은 메뉴 시트). */
  let { collapsed = $bindable(false), role }: { collapsed?: boolean; role: "owner" | "partner" } = $props();
</script>

<nav class="side" class:collapsed aria-label="주 메뉴">
  <a class="brand" href={resolve("/")} aria-label="DDOL X 윙스 — 새 화면 처음으로">
    <BrandMark size={28} compact={collapsed} decorative />
  </a>
  <div class="items">
    <NavList {collapsed} {role} />
  </div>
  <button
    type="button"
    class="fold"
    aria-expanded={!collapsed}
    aria-label={collapsed ? "메뉴 펼치기" : "메뉴 접기"}
    title={collapsed ? "메뉴 펼치기" : "메뉴 접기"}
    onclick={() => (collapsed = !collapsed)}
  >
    <Icon name="panel-left" />
    {#if !collapsed}<span>메뉴 접기</span>{/if}
  </button>
</nav>

<style>
  .side {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    width: var(--nav-w);
    height: 100dvh;
    padding: 12px 8px;
    border-right: var(--line);
    background: var(--side);
  }
  .side.collapsed {
    width: var(--nav-w-collapsed);
  }
  .brand {
    display: flex;
    align-items: center;
    height: 40px;
    margin-bottom: var(--sp-2);
    padding: 0 6px;
    border-radius: var(--radius-sm);
    text-decoration: none;
    overflow: hidden;
  }
  .items {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }
  .fold {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 40px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-2);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
  }
  .fold:hover {
    background: var(--rule);
    color: var(--ink);
  }
</style>
