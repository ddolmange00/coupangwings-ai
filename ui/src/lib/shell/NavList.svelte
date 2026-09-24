<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { Pathname } from "$app/types";
  import Icon from "../ui/Icon.svelte";
  import { appPath } from "./appPath";
  import { navItemFor, navItemsFor, type NavItem } from "./nav";

  /**
   * 내비 8항목(주 6 · 보조 2). 옮기지 않은 화면은 옛 Next 화면으로 가는 전체 이동 링크 + "이전 화면" 표시.
   * collapsed = 56px 레일(아이콘만, 이름은 툴팁·읽기 글).
   */
  let {
    collapsed = false,
    role,
    onnavigate,
  }: { collapsed?: boolean; role: "owner" | "partner"; onnavigate?: () => void } = $props();

  const current = $derived(navItemFor(appPath(page.url.pathname)));

  const main = $derived(navItemsFor(role).filter((i) => i.group === "main"));
  const aux = $derived(navItemsFor(role).filter((i) => i.group === "aux"));

  function href(item: NavItem): string {
    // 새 화면 라우트는 만들어진 뒤에만 spa=true 가 된다 — 그때 Pathname 타입에 들어 있다
    return item.spa ? resolve(item.route as Pathname) : item.legacy;
  }
</script>

{#snippet link(item: NavItem)}
  {@const here = item.spa && current?.id === item.id}
  <li>
    <a
      class="item"
      class:here
      href={href(item)}
      aria-current={here ? "page" : undefined}
      data-sveltekit-reload={item.spa ? undefined : ""}
      title={collapsed ? `${item.label}${item.spa ? "" : " · 이전 화면"}` : undefined}
      onclick={onnavigate}
    >
      <Icon name={item.icon} />
      <span class="label" class:visually-hidden={collapsed}>{item.label}{#if !item.spa && collapsed}&nbsp;(이전 화면){/if}</span>
      {#if !item.spa && !collapsed}<span class="legacy">이전 화면</span>{/if}
    </a>
  </li>
{/snippet}

<ul class="group">
  {#each main as item (item.id)}{@render link(item)}{/each}
</ul>
<hr />
<ul class="group">
  {#each aux as item (item.id)}{@render link(item)}{/each}
</ul>

<style>
  .group {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  hr {
    margin: var(--sp-1) 12px;
    border: 0;
    border-top: var(--line);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 40px;
    padding: 0 12px;
    border-radius: var(--radius-sm);
    color: var(--ink);
    text-decoration: none;
    transition: background-color var(--dur-fast) var(--ease-out-quart);
  }
  .item :global(svg) {
    color: var(--ink-2);
  }
  /* 역할 "가리킴" — 회색 면 + 굵게 */
  .item:hover {
    background: var(--hover);
    font-weight: 700;
  }
  /* 역할 "위치" — 보라 틴트 + 보라 굵은 글씨 */
  .item.here {
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-weight: 700;
  }
  .item.here:hover {
    background: var(--accent-tint-hover);
  }
  .item.here :global(svg) {
    color: var(--accent);
  }
  .label {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .legacy {
    flex: none;
    font-size: var(--fs-aux);
    font-weight: 500;
    color: var(--ink-2);
  }
  @media (pointer: coarse) {
    .item {
      min-height: 48px;
    }
  }
</style>
