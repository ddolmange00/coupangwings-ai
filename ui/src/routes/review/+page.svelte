<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { DraftListRow, DraftStatus } from "$lib/api/contract/drafts";
  import { imgSrc } from "$lib/api/drafts";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import { BASIS_LABEL, STATUS_TABS, pct, weakBasis, won } from "$lib/review/labels";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { slashFocus } from "$lib/ui/keys";
  import type { PageProps } from "./$types";

  /**
   * S7 검수 큐 — 상태 탭 5개(건수) · 검색 · 초안 표 한 벌(A-5 S7). 행 → S8 /review/:id.
   * 승인·반려·등록은 여기서 하지 않는다(S8). 처리자·시각은 행마다.
   */
  let { data }: PageProps = $props();

  const ok = $derived(data.res.ok ? data.res : null);
  $effect(() => {
    setPage("검수·등록", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const href = (status: DraftStatus, q: string | null) => {
    const sp = new URLSearchParams();
    if (status !== "ai_reviewed") sp.set("status", status);
    if (q) sp.set("q", q);
    const s = sp.toString();
    return `${resolve("/review")}${s ? `?${s}` : ""}`;
  };
  const tabIndex = $derived(STATUS_TABS.findIndex((t) => t.id === data.status));
  const tab = $derived(STATUS_TABS[tabIndex] ?? STATUS_TABS[0]!);

  let searchText = $state("");
  $effect(() => {
    searchText = data.q ?? "";
  });
  function submit(event: SubmitEvent) {
    event.preventDefault();
    void goto(href(data.status, searchText.trim() || null), { keepFocus: true, noScroll: true });
  }

  function open(row: DraftListRow) {
    void goto(`${resolve("/review")}/${encodeURIComponent(row.id)}`);
  }

  const columns: Column<DraftListRow>[] = [
    { id: "img", header: "사진", value: () => null, cell: imgCell, sortable: false, width: "64px" },
    { id: "title", header: "상품명", value: (r) => r.title, rowHeader: true, core: true, cell: titleCell },
    { id: "supply", header: "매입처", value: (r) => r.supplySource, width: "84px" },
    { id: "price", header: "매입 → 판매", value: (r) => r.price.mid, numeric: true, cell: priceCell, width: "184px" },
    { id: "margin", header: "마진", value: (r) => r.marginRate, numeric: true, core: true, cell: marginCell, width: "72px", missing: () => "마진율 모름" },
    { id: "basis", header: "가격 근거", value: (r) => BASIS_LABEL[r.priceBasis], cell: basisCell, width: "140px" },
    { id: "ai", header: "AI 재검증", value: (r) => r.blockers * 100 + r.warnings, numeric: true, core: true, cell: aiCell, width: "112px" },
    { id: "handled", header: "마지막 처리", value: (r) => r.handled?.at ?? null, cell: handledCell, width: "148px", missing: () => "아직 아무도 처리하지 않았습니다" },
  ];
</script>

{#snippet imgCell(r: DraftListRow)}
  {#if r.heroImage}
    <img class="thumb" src={imgSrc(r.heroImage)} alt="" width="48" height="48" loading="lazy" decoding="async" />
  {:else}
    <span class="thumb none">사진 없음</span>
  {/if}
{/snippet}

{#snippet titleCell(r: DraftListRow)}
  <span class="tt">
    <span class="name" title={r.title}>{r.title}</span>
    <span class="kw">{r.keyword} · {r.supplyNo}</span>
  </span>
{/snippet}

{#snippet priceCell(r: DraftListRow)}
  <span class="num">{won(r.supplyCost)} → <b>{won(r.price.mid)}</b></span>
{/snippet}

{#snippet marginCell(r: DraftListRow)}
  <span class="num">{pct(r.marginRate)}</span>
{/snippet}

{#snippet basisCell(r: DraftListRow)}
  <span class:weak={weakBasis(r.priceBasis)}>{BASIS_LABEL[r.priceBasis]}</span>
{/snippet}

{#snippet aiCell(r: DraftListRow)}
  <span class="ai">
    {#if r.blockers > 0}<span class="tag block">차단 {r.blockers}</span>{/if}
    {#if r.warnings > 0}<span class="tag warn">경고 {r.warnings}</span>{/if}
    {#if r.blockers === 0 && r.warnings === 0}<span class="clean">걸린 것 없음</span>{/if}
  </span>
{/snippet}

{#snippet handledCell(r: DraftListRow)}
  {#if r.handled}
    <span class="hd" title={formatAsOf(r.handled.at).full}>{r.handled.action} · <b>{r.handled.name}</b><br /><span class="when">{formatAsOf(r.handled.at).text}</span></span>
  {:else}
    <span class="none-t">—</span>
  {/if}
{/snippet}

<div class="review">
  <nav class="tabs" aria-label="초안 상태">
    {#each STATUS_TABS as t (t.id)}
      <a class="tab" class:on={t.id === data.status} href={href(t.id, data.q)} aria-current={t.id === data.status ? "page" : undefined} data-sveltekit-noscroll>
        {t.label}
        {#if ok}<span class="cnt num">{ok.counts[t.id].toLocaleString("ko-KR")}</span>{/if}
      </a>
    {/each}
    <span class="ind" style:--i={tabIndex} aria-hidden="true"></span>
  </nav>

  <div class="bar">
    <form class="search" role="search" onsubmit={submit}>
      <Icon name="search" size={18} />
      <label class="visually-hidden" for="draft-search">초안 검색</label>
      <input id="draft-search" type="search" bind:value={searchText} {@attach slashFocus} placeholder="상품명 · 키워드 · 상품번호" maxlength="100" autocomplete="off" />
    </form>
    <p class="hint">{tab.hint}</p>
  </div>

  {#if ok?.lastRun}
    <p class="lastrun">
      마지막 자동 실행 {formatAsOf(ok.lastRun.startedAt).text}{ok.lastRun.finishedAt ? "" : " · 진행 중이거나 중단됨"}{#if ok.lastRun.note}<span class="bad"> · {ok.lastRun.note}</span>{/if}
      · <a href="/sourcing/drafts" data-sveltekit-reload>자동 실행·폴더 동기화(이전 화면)</a>
    </p>
  {/if}

  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="초안 목록을 읽지 못했습니다" reason={data.res.reason} onretry={() => void invalidate("app:review")} />
  {:else if ok}
    {#if ok.truncated}
      <p class="warnline" role="status"><Icon name="alert" size={16} />{ok.total.toLocaleString("ko-KR")}건 중 최근 {ok.rows.length}건만 보입니다 — 검색으로 좁히십시오</p>
    {/if}
    <DataTable rows={ok.rows} {columns} key={(r) => r.id} label="{tab.label} 초안" onopen={open} minWidth="980px">
      {#snippet empty()}
        {#if data.q}
          <EmptyState kind="filter-zero" title="‘{data.q}’ 에 맞는 초안이 없습니다" onclear={() => void goto(href(data.status, null))} clearLabel="검색 지우기" />
        {:else if data.status === "ai_reviewed"}
          <EmptyState
            kind="first-use"
            title="검수할 초안이 없습니다"
            body="마지막 자동 실행 {ok.lastRun ? formatAsOf(ok.lastRun.startedAt).text : '기록 없음'} · 전체 초안 {Object.values(ok.counts).reduce((a, b) => a + b, 0).toLocaleString('ko-KR')}건"
          />
        {:else}
          <EmptyState kind="first-use" title="{tab.label} 초안이 없습니다" body={tab.hint} />
        {/if}
      {/snippet}
    </DataTable>
  {/if}
</div>

<style>
  .review {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .tabs {
    position: relative;
    display: flex;
    border-bottom: var(--line);
    --w: 140px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tab {
    display: inline-flex;
    flex: none;
    width: var(--w);
    min-height: 48px;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
    transition: background-color var(--dur-fast) var(--ease-out-quart);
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
  .cnt {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .on .cnt {
    color: var(--accent-strong);
    font-weight: 700;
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
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  .search {
    display: flex;
    flex: 1 1 280px;
    max-width: 420px;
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
  .hint,
  .lastrun {
    margin: 0;
    color: var(--ink-3);
    font-size: 13px;
  }
  .bad {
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
  .thumb {
    display: block;
    width: 48px;
    height: 48px;
    border-radius: var(--radius-sm);
    object-fit: cover;
  }
  .thumb.none {
    display: flex;
    align-items: center;
    justify-content: center;
    border: var(--line);
    color: var(--ink-3);
    font-size: 10px;
    text-align: center;
  }
  .tt {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kw,
  .when {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .weak {
    color: var(--warn);
  }
  .ai {
    display: inline-flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .tag {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .tag.block {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .tag.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .clean,
  .none-t {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .hd {
    font-size: 13px;
    line-height: 1.3;
  }
  @media (max-width: 767.98px) {
    .tabs {
      --w: 116px;
    }
    .hint {
      display: none;
    }
  }
</style>
