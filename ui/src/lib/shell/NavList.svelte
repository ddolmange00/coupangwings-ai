<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { Pathname } from "$app/types";
  import { untrack } from "svelte";
  import Icon from "../ui/Icon.svelte";
  import { appPath } from "./appPath";
  import { navItemFor, navSections, type NavItem } from "./nav";

  /**
   * 내비 — 하는 일 순서의 묶음(오늘 · 찾기 · 올리기 · 팔기 · 보기 · 보조, nav.ts NAV_GROUPS). 옮기지 않은 화면은 옛 Next 화면으로 가는 전체 이동 링크 + "이전 화면" 표시.
   * 묶음 이름은 펼친 내비에서만 작은 글씨로(대문자·자간 장식 없이). collapsed = 56px 레일(아이콘만, 이름은 툴팁·읽기 글, 묶음은 괘선).
   * exclude = 다른 곳에 이미 있는 항목(좁은 화면 더보기 시트 — 아래 탭 막대 4곳은 빼고 그린다).
   * 현재 메뉴 표시(역할 "위치" 틴트 면)는 목록 전체에 하나만 두고, 화면을 옮기면 새 항목 자리로 200ms 에 미끄러진다.
   * 처음 그릴 때·보이지 않다가 나타날 때(메뉴 시트 열림)는 미끄러지지 않고 제자리에 바로 선다.
   */
  let {
    collapsed = false,
    role,
    exclude = [],
    sidebarOnly = true,
    onnavigate,
  }: { collapsed?: boolean; role: "owner" | "partner"; exclude?: readonly string[]; sidebarOnly?: boolean; onnavigate?: () => void } = $props();

  const uid = $props.id();
  const current = $derived(navItemFor(appPath(page.url.pathname), page.url.search));
  const sections = $derived(navSections(role, exclude, sidebarOnly));

  let box = $state<HTMLElement | null>(null);
  let boxH = $state(0);
  let mark = $state<{ y: number; h: number } | null>(null);
  let glide = $state(false);

  // DOM 이 새 현재 항목(.here)을 그린 뒤 그 자리를 잰다. 높이 0 = 아직 보이지 않음(닫힌 시트) → 표시 없음.
  $effect(() => {
    void current?.id;
    void collapsed;
    void boxH;
    const el = box?.querySelector<HTMLElement>("a.here");
    const next = el && el.offsetHeight > 0 ? { y: el.offsetTop, h: el.offsetHeight } : null;
    glide = untrack(() => mark) !== null && next !== null;
    mark = next;
  });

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

<div class="list" bind:this={box} bind:clientHeight={boxH}>
  <span
    class="here-mark"
    class:shown={mark !== null}
    class:glide
    style:transform="translateY({mark?.y ?? 0}px)"
    style:height="{mark?.h ?? 0}px"
    aria-hidden="true"
  ></span>
  {#each sections as g, i (g.id)}
    {#if g.label && !collapsed}
      <p class="gh" class:first={i === 0} id="{uid}-{g.id}">{g.label}</p>
    {:else if i > 0}
      <hr />
    {/if}
    <ul class="group" aria-labelledby={g.label && !collapsed ? `${uid}-${g.id}` : undefined}>
      {#each g.items as item (item.id)}{@render link(item)}{/each}
    </ul>
  {/each}
</div>

<style>
  .list {
    position: relative;
  }
  /* 역할 "위치" 면 — 항목 아래에 깔린 하나의 막. 항목 글자·아이콘은 그 위(.item 이 position: relative) */
  .here-mark {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    opacity: 0;
    pointer-events: none;
  }
  .here-mark.shown {
    opacity: 1;
  }
  .here-mark.glide {
    transition:
      transform var(--dur) var(--ease-out-quart),
      height var(--dur) var(--ease-out-quart);
  }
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
  /* 묶음 이름 — 보조 글씨 크기, 흐린 잉크. 대문자·자간 장식 없음(A-2) */
  .gh {
    margin: var(--sp-2) 0 4px;
    padding: 0 12px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 600;
    line-height: var(--lh-aux);
    white-space: nowrap;
  }
  .gh.first {
    margin-top: 0;
  }
  .item {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 40px;
    padding: 0 12px;
    border-radius: var(--radius-sm);
    color: var(--ink);
    text-decoration: none;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .item :global(svg) {
    color: var(--ink-2);
  }
  /* 역할 "가리킴" — 회색 면 + 굵게 */
  .item:hover {
    background: var(--hover);
    font-weight: 700;
  }
  /* 역할 "위치" — 보라 틴트(.here-mark 가 깔아 준다) + 보라 굵은 글씨 */
  .item.here {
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
