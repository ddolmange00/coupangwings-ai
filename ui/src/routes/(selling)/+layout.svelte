<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { Pathname } from "$app/types";
  import { appPath } from "$lib/shell/appPath";
  import { SELLING_TABS } from "$lib/shell/nav";

  let { children } = $props();
  const path = $derived(appPath(page.url.pathname));
  const here = $derived(SELLING_TABS.find((t) => (t.route === "/products" ? path === "/products" || path.startsWith("/products/") : path === t.route || path.startsWith(`${t.route}/`)))?.id ?? "");
</script>

<div class="selling">
  <nav class="tabs" aria-label="판매 중">
    {#each SELLING_TABS as t (t.id)}
      <a href={resolve(t.route as Pathname)} aria-current={here === t.id ? "page" : undefined}>{t.label}</a>
    {/each}
  </nav>
  {@render children()}
</div>

<style>
  .selling {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    min-width: 0;
  }
  .tabs {
    display: flex;
    gap: 4px;
    overflow-x: auto;
    border-bottom: var(--line);
  }
  a {
    flex: none;
    min-height: 40px;
    padding: 8px 12px;
    border-bottom: 2px solid transparent;
    color: var(--ink-2);
    font-size: 0.875rem;
    text-decoration: none;
    white-space: nowrap;
  }
  a[aria-current="page"] {
    border-bottom-color: var(--accent);
    color: var(--accent-strong);
    font-weight: 700;
  }
  a:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
