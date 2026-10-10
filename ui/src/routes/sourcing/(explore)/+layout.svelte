<script lang="ts">
  import { tick } from "svelte";
  import { fade } from "svelte/transition";
  import { MediaQuery } from "svelte/reactivity";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { KeywordRow } from "$lib/api/contract/keywords";
  import type { CollectRes } from "$lib/api/contract/keywordDetail";
  import type { CallFail } from "$lib/api/client";
  import { startCollect } from "$lib/api/sourcing";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { getStatusStream } from "$lib/shell/statusStream.svelte";
  import ExploreList from "$lib/sourcing/ExploreList.svelte";
  import KeywordSearchPopup from "$lib/sourcing/KeywordSearchPopup.svelte";
  import { Explorer, setExplorer } from "$lib/sourcing/explorer.svelte";
  import { scopeTitle } from "$lib/sourcing/filters";
  import { apiParams, parseExplore, toSearchParams, withScope, type ExploreQuery } from "$lib/sourcing/query";
  import ScopeList from "$lib/sourcing/ScopeList.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { slashFocus } from "$lib/ui/keys";
  import { DUR_FAST, easeOut, ms } from "$lib/ui/motion";
  import SplitView from "$lib/ui/SplitView.svelte";
  import type { LayoutProps } from "./$types";

  /**
   * S2 소싱 탐색 + S3 키워드 상세가 함께 쓰는 틀(A-4 규칙 6). 목록 상태(Explorer)는 여기 하나 — S3 를 오가도 표를 다시 받지 않는다.
   * 범위·필터는 주소 쿼리, 연 키워드는 경로(/sourcing/k/:keyword). ≥1024px 는 좁은 목록(순위·키워드만) 옆에 넓은 상세, 좁으면 상세가 목록 자리를 대신한다.
   * 🔴 진입만으로 쓰기 0(C-4): 검색 조회(#11)는 Enter, 수집(#8)은 버튼에서만.
   * 검색 결과는 팝업(KeywordSearchPopup)으로 바로 보인다 — 판정이 제외여도 숨지 않는다. 도매·시장가는 팝업의 버튼에서만.
   */
  let { children }: LayoutProps = $props();

  const explorer = setExplorer(new Explorer());
  /** 좁은 화면: 범위 목록을 접어 표를 먼저 보인다 */
  const compact = new MediaQuery("max-width: 1023.98px");
  const stream = getStatusStream();

  const parsed = $derived(parseExplore(page.url.searchParams));
  const query = $derived(parsed.query);
  const keyword = $derived(page.params.keyword ?? null);
  const qs = (q: ExploreQuery) => {
    const s = toSearchParams(q).toString();
    return s ? `?${s}` : "";
  };
  const listHref = (q: ExploreQuery) => `${resolve("/sourcing")}${qs(q)}`;
  const detailHref = (kw: string, q: ExploreQuery) => `${resolve("/sourcing")}/k/${encodeURIComponent(kw)}${qs(q)}`;

  // 범위·필터가 바뀔 때만 표를 부른다(S2 완료 조건 ③) — 상세를 여닫아도 key 가 같아 다시 부르지 않는다
  $effect(() => {
    if (query.scope === "search" && !query.q) explorer.clear();
    else explorer.show(apiParams(query));
  });
  $effect(() => {
    explorer.loadTree();
  });

  $effect(() => {
    if (keyword !== null) return; // S3 는 자기 화면 이름·기준 시각을 넣는다
    const res = explorer.list?.res;
    setPage("소싱", res?.ok ? res.asOf : null, res && !res.ok ? res.reason : "표를 받는 중");
  });

  /** 범위·필터를 바꾼다 — 열린 상세는 그대로 두고 쿼리만 바꾼다(넓은 화면에서 목록 옆 상세 유지) */
  function go(q: ExploreQuery) {
    void goto(keyword === null ? listHref(q) : detailHref(keyword, q), { keepFocus: true, noScroll: true });
  }

  function open(row: KeywordRow) {
    void goto(detailHref(row.keyword, query), { noScroll: true });
  }

  let listView = $state<ExploreList | null>(null);
  async function close() {
    await goto(listHref(query), { noScroll: true });
    await tick();
    listView?.focusActive();
  }

  // ───── 검색(#11) — 결과는 팝업 ─────
  let searchInput = $state<HTMLInputElement | null>(null);
  let searchText = $state("");
  let searchPopup = $state(false);
  $effect(() => {
    if (query.scope === "search") searchText = query.q ?? "";
  });

  async function submitSearch(event: SubmitEvent) {
    event.preventDefault();
    const q = searchText.trim();
    if (!q || explorer.search.phase === "running") return;
    // 조회를 먼저 시작해(검색 상태가 곧바로 "조회 중") 팝업이 직전 검색 결과를 그리지 않게 한 뒤 연다
    const run = explorer.runSearch(q);
    searchPopup = true;
    await goto(listHref(withScope(query, "search", { q })), { keepFocus: true, noScroll: true });
    await run;
  }

  async function retrySearch(q: string) {
    if (explorer.search.phase === "running") return;
    await explorer.runSearch(q);
  }

  /** 상세가 열려 있는데 포커스가 어디에도 없으면(누른 버튼이 사라진 뒤 등) Esc 도 상세를 닫는다 */
  function onKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented || keyword === null) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    event.preventDefault();
    void close();
  }

  // ───── 수집(#8) ─────
  const collectJob = $derived(stream.status?.ok ? (stream.status.jobs.find((j) => j.kind === "collect") ?? null) : null);
  const collecting = $derived(collectJob?.running === true);
  let collectRes = $state<CollectRes | CallFail | null>(null);
  let sending = $state(false);
  let wasCollecting = false;
  $effect(() => {
    // 수집이 끝나면 표·범위 목록을 새로 받는다(새 스냅샷)
    if (wasCollecting && !collecting) {
      explorer.invalidate();
      explorer.loadTree(true);
    }
    wasCollecting = collecting;
  });

  async function collect() {
    sending = true;
    collectRes = await startCollect();
    sending = false;
  }
</script>

<svelte:window onkeydown={onKey} />

{#snippet collectButton(kind: "primary" | "secondary")}
  <Button {kind} icon="sourcing" busy={sending || collecting} busyLabel={collecting ? "수집 중" : "시작하는 중"} onclick={collect}>최신 수집</Button>
{/snippet}

{#snippet collectAction()}
  {@render collectButton("primary")}
{/snippet}

<div class="bar">
  <form class="search" role="search" onsubmit={submitSearch}>
    <Icon name="search" size={18} />
    <label class="visually-hidden" for="kw-search">키워드 검색</label>
    <input
      id="kw-search"
      bind:this={searchInput}
      {@attach slashFocus}
      bind:value={searchText}
      type="search"
      placeholder="키워드 검색 — 수집 안 된 것도 조회"
      maxlength="100"
      autocomplete="off"
      enterkeyhint="search"
      onkeydown={(e) => {
        if (e.key === "Escape") {
          searchInput?.blur();
          listView?.focusActive();
        }
      }}
    />
    <kbd aria-hidden="true">/</kbd>
  </form>
  <div class="collect">
    {@render collectButton("secondary")}
  </div>
</div>
{#if collectRes}
  <p class="collect-msg" class:bad={!collectRes.ok || !collectRes.started} role="status">
    {#if !collectRes.ok}
      수집을 시작하지 못했습니다 — {collectRes.reason}
    {:else}
      {collectRes.reason}{#if collectRes.previousError} · 직전 실패: {collectRes.previousError}{/if}{#if collectRes.logReason} · 기록 실패: {collectRes.logReason}{/if}
    {/if}
  </p>
{/if}
{#if parsed.problems.length > 0}
  <ul class="problems" role="status">
    {#each parsed.problems as p (p)}<li><Icon name="alert" size={16} />{p}</li>{/each}
  </ul>
{/if}

<KeywordSearchPopup bind:open={searchPopup} search={explorer.search} detailHref={(kw) => detailHref(kw, query)} onretry={(q) => void retrySearch(q)} />

<!-- 키워드를 열면 목록은 순위·키워드만 남기고(좁은 칸) 상세가 나머지 폭을 다 쓴다 — 대표님 2026-10-10 "패널이 너무 좁아" -->
<SplitView open={keyword !== null} detailLabel={keyword ? `키워드 ${keyword} 상세` : "키워드 상세"} onclose={() => void close()} listWidth="clamp(260px, 22vw, 340px)" wideMin={1024}>
  {#snippet list()}
    <div class="explore" class:detail-open={keyword !== null}>
      {#if compact.current}
        <details class="scope-fold disclosure">
          <summary><Icon name="chevron-right" size={16} />범위 · <b>{scopeTitle(query)}</b></summary>
          <ScopeList tree={explorer.tree} {query} hrefFor={listHref} onretry={() => explorer.loadTree(true)} />
        </details>
      {:else}
        <div class="scope">
          <ScopeList tree={explorer.tree} {query} hrefFor={listHref} onretry={() => explorer.loadTree(true)} />
        </div>
      {/if}
      <section class="table" aria-label="{scopeTitle(query)} 키워드">
        <ExploreList bind:this={listView} {explorer} {query} selectedKeyword={keyword} {go} onopen={open} {collectAction} narrow={keyword !== null} />
      </section>
    </div>
  {/snippet}
  {#snippet detail()}
    <!-- 상세가 열린 채 키워드만 바뀌면 내용을 크로스페이드(나가는 쪽 없음 — B-7a) -->
    {#key keyword}
      <div in:fade={{ duration: ms(DUR_FAST), easing: easeOut }}>
        {@render children()}
      </div>
    {/key}
  {/snippet}
</SplitView>
{#if keyword === null}
  {@render children()}
{/if}

<style>
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  .search {
    position: relative;
    display: flex;
    flex: 1 1 320px;
    max-width: 520px;
    align-items: center;
    gap: var(--sp-1);
    height: var(--control-h);
    padding: 0 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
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
  kbd {
    padding: 0 6px;
    border: var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink-3);
    font: inherit;
    font-size: var(--fs-aux);
  }
  .collect {
    margin-left: auto;
  }
  .collect-msg {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .collect-msg.bad {
    color: var(--warn);
  }
  .problems {
    margin: 0;
    padding: 0;
    list-style: none;
    color: var(--warn);
    font-size: 13px;
  }
  .problems li {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
  }
  .explore {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    gap: var(--sp-3);
    min-width: 0;
  }
  .scope {
    min-width: 0;
    overflow: hidden;
    transition:
      opacity var(--dur-fast) var(--ease-out-quart);
  }
  /* 넓은 화면에서 상세가 열리면 범위 목록을 접어 표 폭을 지킨다(목업 S2/S3) */
  .explore.detail-open {
    grid-template-columns: minmax(0, 1fr);
  }
  .explore.detail-open .scope {
    display: none;
  }
  .table {
    min-width: 0;
  }
  .scope-fold {
    border-bottom: var(--line);
  }
  .scope-fold summary {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    min-height: 44px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-table);
    list-style: none;
    cursor: pointer;
  }
  .scope-fold summary::-webkit-details-marker {
    display: none;
  }
  .scope-fold summary:hover {
    background: var(--hover);
    font-weight: 700;
  }
  .scope-fold summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .scope-fold[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .scope-fold[open] {
    padding-bottom: var(--sp-1);
  }
  @media (max-width: 1023.98px) {
    .explore {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--sp-2);
    }
  }
  @media (max-width: 767.98px) {
    kbd {
      display: none;
    }
    .collect {
      margin-left: 0;
    }
  }
</style>
