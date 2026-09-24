<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { invalidateCache } from "$lib/api/today";
  import { resultsSearch, TABS, type ResultsQuery, type ResultsTab } from "$lib/results/labels";
  import MoneyView from "$lib/results/MoneyView.svelte";
  import SalesView from "$lib/results/SalesView.svelte";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import type { PageProps } from "./$types";

  /**
   * S12 성과 — 무엇이 잘 팔리고, 남고, 덜 돌아왔나 · 얼마가 들어오나(A-5 S12). 탭 3개(판매 기록 · 정산 · 부가세), 지금 탭만 부른다.
   * 판매 기록은 운영 원장(외부 호출 0), 정산·부가세는 쿠팡 정산 조회(서버 캐시 1회).
   */
  let { data }: PageProps = $props();
  const res = $derived(data.guest ?? data.sales ?? data.settlement ?? data.tax);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("성과", res?.ok ? res.asOf : null, res && !res.ok ? res.reason : "");
  });

  const href = (patch: Partial<ResultsQuery>) => `${resolve("/results")}${resultsSearch({ ...data.q, ...patch })}`;
  const tabHref = (t: ResultsTab) => `${resolve("/results")}${resultsSearch({ ...data.q, tab: t, at: null })}`;
  const tabIndex = $derived(TABS.findIndex((t) => t.id === data.q.tab));
  const tab = $derived(TABS[tabIndex] ?? TABS[0]!);

  let refreshing = $state(false);
  async function refresh() {
    refreshing = true;
    if (data.q.tab === "settlement") await invalidateCache("profit");
    if (data.q.tab === "tax") await invalidateCache("tax");
    await invalidate("app:results");
    refreshing = false;
  }
  const vendorMissing = $derived(
    data.settlement?.ok ? data.settlement.vendorMissing : data.tax?.ok ? data.tax.vendorMissing : null,
  );
</script>

<div class="results">
  <div class="top">
    <nav class="tabs" aria-label="성과 구역">
      {#each TABS as t (t.id)}
        <a class="tab" class:on={t.id === data.q.tab} href={tabHref(t.id)} aria-current={t.id === data.q.tab ? "page" : undefined} data-sveltekit-noscroll>{t.label}</a>
      {/each}
      <span class="ind" style:--i={tabIndex} aria-hidden="true"></span>
    </nav>
    <Button kind="secondary" icon="clock" busy={refreshing} busyLabel="새로 받는 중…" onclick={() => void refresh()}>
      {data.q.tab === "sales" ? "다시 읽기" : "새로고침"}
    </Button>
  </div>

  {#if !res || !res.ok}
    <EmptyState kind="fetch-failed" title="{tab.label}을 읽지 못했습니다" reason={res?.reason ?? "불러오지 않았습니다"} onretry={() => void refresh()} />
  {:else if vendorMissing}
    {#if owner}
      <EmptyState kind="needs-setup" title="쿠팡 업체코드가 설정되지 않았습니다" body={vendorMissing} href="{resolve('/settings')}?tab=keys" linkLabel="설정 열기" />
    {:else}
      <EmptyState kind="first-use" title="쿠팡 업체코드가 설정되지 않았습니다" body="대표님께 설정을 부탁하십시오." />
    {/if}
  {:else if data.sales?.ok}
    <SalesView res={data.sales} q={data.q} {href} onreload={() => invalidate("app:results")} />
  {:else if data.settlement?.ok}
    <MoneyView settlement={data.settlement} />
  {:else if data.tax?.ok}
    <MoneyView tax={data.tax} />
  {/if}
</div>

<style>
  .results {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1180px;
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .tabs {
    position: relative;
    display: flex;
    border-bottom: var(--line);
    --w: 120px;
  }
  .tab {
    display: inline-flex;
    flex: none;
    width: var(--w);
    min-height: 48px;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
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
    bottom: 0;
    left: 0;
    width: var(--w);
    height: 3px;
    background: var(--accent);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur) var(--ease-out-quart);
  }
  @media (max-width: 767.98px) {
    .tabs {
      --w: 96px;
    }
  }
</style>
