<script lang="ts">
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import { appPath } from "$lib/shell/appPath";
  import { SOURCING_TABS } from "$lib/shell/nav";
  import Icon from "$lib/ui/Icon.svelte";
  import type { LayoutProps } from "./$types";

  /**
   * 소싱 3탭(A-2: 탐색 · 후보 SKU · 기준). 지금 탭 = E-1 "위치"(accent 3px 밑줄, 옮겨 가며 움직인다).
   * 아직 옮기지 않은 탭은 옛 화면으로 전체 이동(바깥 화살표로 표시).
   */
  let { children }: LayoutProps = $props();

  const path = $derived(appPath(page.url.pathname));
  const ai = $derived(path === "/sourcing/ai" || path.startsWith("/sourcing/ai/"));
  const here = $derived.by(() => {
    // SKU 상세(/sourcing/sku/…)는 후보 SKU 탭 아래다
    if (path.startsWith("/sourcing/sku/")) return "skus";
    const hit = SOURCING_TABS.filter((t) => t.spa && t.route !== "/sourcing").find((t) => path === t.route || path.startsWith(`${t.route}/`));
    return hit?.id ?? "explore";
  });
  const index = $derived(SOURCING_TABS.findIndex((t) => t.id === here));
</script>

<div class="sourcing">
  {#if !ai}
  <nav class="tabs" aria-label="소싱 구역">
    {#each SOURCING_TABS as t (t.id)}
      {#if t.spa}
        <a class="tab" class:on={t.id === here} href={resolve(t.route as "/sourcing")} aria-current={t.id === here ? "page" : undefined}>{t.label}</a>
      {:else}
        <a class="tab" href={t.legacy} data-sveltekit-reload title="아직 이전 화면입니다">{t.label}<Icon name="outbound" size={14} /></a>
      {/if}
    {/each}
    <span class="ind" style:--i={index} aria-hidden="true"></span>
  </nav>
  {/if}
  {@render children()}
</div>

<style>
  .sourcing {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .tabs {
    position: relative;
    display: flex;
    border-bottom: var(--line);
    --w: 112px;
  }
  .tab {
    display: inline-flex;
    width: var(--w);
    min-height: 44px;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
    transition:
      background-color var(--dur-fast) var(--ease-out-quart),
      color var(--dur-fast) var(--ease-out-quart);
  }
  .tab:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .tab.on {
    color: var(--ink);
    font-weight: 700;
  }
  .tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
  .ind {
    position: absolute;
    bottom: -1px;
    left: 0;
    width: var(--w);
    height: 3px;
    background: var(--accent);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur) var(--ease-out-quart);
  }
  @media (max-width: 767.98px) {
    .tabs {
      --w: calc(100% / 3);
    }
  }
</style>
