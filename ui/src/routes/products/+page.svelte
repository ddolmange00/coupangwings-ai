<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { ProductFilter, ProductRow } from "$lib/api/contract/products";
  import { watchCheck } from "$lib/api/products";
  import { invalidateCache } from "$lib/api/today";
  import { FILTERS, registrationText, statusTone } from "$lib/products/labels";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { slashFocus } from "$lib/ui/keys";
  import type { PageProps } from "./$types";

  /**
   * S9 내 상품 — 쿠팡에 올린 상품 중 지금 손봐야 할 것(A-5 S9). 표 1개 + 열·필터(노출제한 · 공급사 경보 · 손익분기 미달).
   * 같은 상품은 한 번만. 앱으로 등록한 상품은 등록 경로·등록자. 행 → S10.
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("내 상품", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const href = (filter: ProductFilter, q: string | null) => {
    const sp = new URLSearchParams();
    if (filter !== "all") sp.set("filter", filter);
    if (q) sp.set("q", q);
    const s = sp.toString();
    return `${resolve("/products")}${s ? `?${s}` : ""}`;
  };
  const go = (filter: ProductFilter, q: string | null) => void goto(href(filter, q), { keepFocus: true, noScroll: true });

  let searchText = $state("");
  $effect(() => {
    searchText = data.q ?? "";
  });

  let busy = $state<"refresh" | "watch" | null>(null);
  let msg = $state<{ bad: boolean; text: string } | null>(null);
  async function refresh() {
    busy = "refresh";
    msg = null;
    const r = await invalidateCache("products");
    if (!r.ok) msg = { bad: true, text: `캐시를 비우지 못했습니다 — ${r.reason}` };
    await invalidate("app:products");
    busy = null;
  }
  async function check() {
    busy = "watch";
    msg = null;
    const r = await watchCheck();
    msg = r.ok ? { bad: false, text: r.started ? r.note : `이미 확인 중입니다 — ${r.note}` } : { bad: true, text: r.reason };
    if (r.ok) await invalidate("app:products");
    busy = null;
  }

  const columns: Column<ProductRow>[] = [
    { id: "name", header: "상품명", value: (r) => r.name, rowHeader: true, core: true, cell: nameCell },
    { id: "status", header: "상태", value: (r) => r.status, cell: statusCell, width: "88px", missing: () => "상태 모름" },
    { id: "vio", header: "노출제한", value: (r) => r.violations.length, cell: vioCell, core: true, width: "150px" },
    { id: "alert", header: "공급사 경보", value: (r) => r.alerts, cell: alertCell, width: "150px" },
    { id: "floor", header: "손익분기", value: (r) => r.floor.status, cell: floorCell, width: "148px" },
    { id: "cost", header: "원가", value: (r) => (r.costSet ? "등록" : "없음"), cell: costCell, width: "72px" },
    { id: "reg", header: "등록", value: (r) => registrationText(r.registration), cell: regCell, core: true, width: "116px" },
    { id: "created", header: "등록일", value: (r) => r.createdAt, width: "116px", missing: () => "쿠팡 응답에 등록일 없음" },
  ];
</script>

{#snippet nameCell(r: ProductRow)}
  <span class="nm">
    <span class="name" title={r.name}>{r.name}</span>
    <span class="sub">{r.sellerProductId}{r.brand ? ` · ${r.brand}` : ""}</span>
  </span>
{/snippet}
{#snippet statusCell(r: ProductRow)}
  <span class="st st-{statusTone(r.status)}">{r.status ?? "—"}</span>
{/snippet}
{#snippet vioCell(r: ProductRow)}
  {#if r.violations.length === 0}
    <span class="none">—</span>
  {:else}
    <span class="tags">
      {#each r.violations as v (v.code)}<span class="tag" class:neg={v.severity === "노출제한"} class:pend={v.severity !== "노출제한"} title={v.code}>{v.label}</span>{/each}
    </span>
  {/if}
{/snippet}
{#snippet alertCell(r: ProductRow)}
  {#if r.alerts === 0}<span class="none">—</span>{:else}<span class="tag neg" title={r.alertLabel ?? ""}>{r.alertLabel}{r.alerts > 1 ? ` 외 ${r.alerts - 1}` : ""}</span>{/if}
{/snippet}
{#snippet floorCell(r: ProductRow)}
  {#if r.floor.status === "below"}<span class="tag neg" title={r.floor.reason}>미달{r.floor.floor ? ` · 하한 ${r.floor.floor.toLocaleString("ko-KR")}` : ""}</span>
  {:else if r.floor.status === "ok"}<span class="okt">통과</span>
  {:else}<span class="none" title={r.floor.reason}>판정 불가</span>{/if}
{/snippet}
{#snippet costCell(r: ProductRow)}
  {#if r.costSet}<span>등록</span>{:else}<span class="none">없음</span>{/if}
{/snippet}
{#snippet regCell(r: ProductRow)}
  <span class:none={r.registration.via === "external"}>{registrationText(r.registration)}</span>
{/snippet}

<div class="products">
  <div class="bar">
    <form class="search" role="search" onsubmit={(e) => { e.preventDefault(); go(data.filter, searchText.trim() || null); }}>
      <Icon name="search" size={18} />
      <label class="visually-hidden" for="p-search">상품 검색</label>
      <input id="p-search" type="search" bind:value={searchText} {@attach slashFocus} placeholder="상품명 · 쿠팡 상품ID" maxlength="100" autocomplete="off" />
    </form>
    <span class="grow"></span>
    {#if ok?.coupangFetchedAt}<span class="stamp">쿠팡 값 {formatAsOf(ok.coupangFetchedAt).text} 기준</span>{/if}
    <Button kind="quiet" busy={busy === "watch"} busyLabel="확인 중…" disabled={busy !== null} onclick={() => void check()} title="등록 상품의 도매 원상품 재고·가격을 지금 확인합니다(도매꾹 조회)">공급사 재고 지금 확인</Button>
    <Button kind="secondary" icon="clock" busy={busy === "refresh"} busyLabel="새로 받는 중…" disabled={busy !== null} onclick={() => void refresh()}>새로고침</Button>
  </div>
  {#if msg}<p class="msg" class:bad={msg.bad} role="status">{msg.text}</p>{/if}

  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="내 상품을 읽지 못했습니다" reason={data.res.reason} onretry={() => void refresh()} />
  {:else if ok?.vendorMissing}
    {#if owner}
      <EmptyState kind="needs-setup" title="쿠팡 업체코드가 설정되지 않았습니다" body={ok.vendorMissing} href="{resolve('/settings')}?tab=keys" linkLabel="설정 열기" />
    {:else}
      <EmptyState kind="first-use" title="쿠팡 업체코드가 설정되지 않았습니다" body="대표님께 설정을 부탁하십시오." />
    {/if}
  {:else if ok}
    <div class="filters" role="group" aria-label="필터">
      {#each FILTERS as f (f.id)}
        <FilterChip label={f.label} count={ok.counts[f.id]} on={data.filter === f.id} onchange={() => go(f.id, data.q)} />
      {/each}
    </div>
    {#if ok.truncated}<p class="warnline" role="status"><Icon name="alert" size={16} />쿠팡 목록 조회 상한(50건)에 닿았습니다 — 표와 건수는 앞 50건 기준입니다</p>{/if}
    {#each ok.violationErrors as e (e)}<p class="warnline" role="status"><Icon name="alert" size={16} />노출제한 조회 실패 — {e}</p>{/each}
    {#if ok.alertsReason}<p class="warnline" role="status"><Icon name="alert" size={16} />공급사 경보를 읽지 못했습니다 — {ok.alertsReason}</p>{/if}
    {#each ok.fileIssues as e (e)}<p class="warnline" role="status"><Icon name="alert" size={16} />{e}</p>{/each}

    <DataTable rows={ok.rows} {columns} key={(r) => r.sellerProductId} label="내 상품" onopen={(r) => void goto(`${resolve("/products")}/${r.sellerProductId}`)} minWidth="1040px">
      {#snippet empty()}
        {#if data.q || data.filter !== "all"}
          <EmptyState kind="filter-zero" title="조건에 맞는 상품이 없습니다" onclear={() => go("all", null)} clearLabel="조건 지우기" />
        {:else}
          <EmptyState kind="first-use" title="등록된 상품이 없습니다" body="검수·등록에서 승인한 초안을 쿠팡에 올리면 여기에 보입니다.">
            {#snippet action()}<Button kind="primary" href={resolve("/review")}>검수·등록으로</Button>{/snippet}
          </EmptyState>
        {/if}
      {/snippet}
    </DataTable>
    <p class="fine">노출제한은 승인요청을 거친 상품에만 붙습니다(임시저장·반려는 0건). 목록 응답에는 판매가가 없어 손익분기는 대개 "판정 불가"입니다 — 상세에서 옵션 판매가를 봅니다.</p>
  {/if}
</div>

<style>
  .products {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .bar,
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .grow {
    flex: 1;
  }
  .stamp,
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .search {
    display: flex;
    flex: 1 1 260px;
    max-width: 380px;
    align-items: center;
    gap: var(--sp-1);
    height: var(--control-h);
    padding: 0 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
    border-color: transparent;
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    outline: none;
  }
  .msg {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .msg.bad {
    color: var(--danger);
  }
  .warnline {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .nm {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .st,
  .tag {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st-ok,
  .okt {
    color: var(--ok);
  }
  .st-ok {
    background: var(--ok-tint);
  }
  .st-pend,
  .tag.pend {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .st-neg,
  .tag.neg {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .st-neutral {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .tags {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .none {
    color: var(--ink-3);
  }
</style>
