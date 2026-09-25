<script lang="ts">
  import type { Snippet } from "svelte";
  import { fade } from "svelte/transition";
  import type { KeywordRow } from "../api/contract/keywords";
  import EmptyState from "../ui/EmptyState.svelte";
  import FilterChip from "../ui/FilterChip.svelte";
  import Icon from "../ui/Icon.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import type { Explorer } from "./explorer.svelte";
  import { countLine, numChipLabel, recommendLine, scopeTitle, toggleNum, toggleVerdict, VERDICT_CHIPS, type NumFilter } from "./filters";
  import { excludedParts } from "./format";
  import KeywordTable from "./KeywordTable.svelte";
  import { DUR_FAST, easeOut, ms } from "../ui/motion";
  import { clearFilters, filtersActive, groupRows, type ExploreQuery } from "./query";

  /**
   * S2 표 영역 — 공통 필터 · 분모 한 줄 · 통과 표(기본) · 확인 대기 / 분류 대기 / 제외 접힘(A-3 4단계).
   * 판정 필터를 걸었거나 검색·★ 범위면 묶지 않고 한 표로 보인다(이미 한 판정뿐이거나 사람이 고른 것).
   */
  let {
    explorer,
    query,
    selectedKeyword,
    go,
    onopen,
    collectAction,
  }: {
    explorer: Explorer;
    query: ExploreQuery;
    selectedKeyword: string | null;
    go: (q: ExploreQuery) => void;
    onopen: (row: KeywordRow) => void;
    collectAction: Snippet;
  } = $props();

  const res = $derived(explorer.list?.res ?? null);
  const ok = $derived(res?.ok ? res : null);
  const groups = $derived(ok ? groupRows(ok.rows) : null);
  // 추천·카테고리만 판정별로 묶는다. 검색·★ 는 사람이 고른 것이라 한 표로 모두 보인다.
  const grouped = $derived(query.verdict === null && (query.scope === "recommend" || query.scope === "cat"));
  const openFolds = $derived(groups !== null && groups.pass.length === 0);
  const excluded = $derived(ok ? excludedParts(ok.excluded) : null);
  const NUMS: readonly NumFilter[] = ["minQc", "minSupply", "minCoverage"];

  let passTable = $state<KeywordTable | null>(null);
  export function focusActive() {
    passTable?.focusActive();
  }
</script>

{#snippet fold(title: string, rows: readonly KeywordRow[], note: string | null)}
  {#if rows.length > 0}
    <details class="fold disclosure" open={openFolds || rows.some((r) => r.keyword === selectedKeyword)}>
      <summary><Icon name="chevron-right" size={16} /><span>{title} <span class="num">{rows.length.toLocaleString("ko-KR")}</span>건</span></summary>
      {#if note}<p class="note">{note}</p>{/if}
      <KeywordTable {rows} label={title} selectedKey={selectedKeyword} {onopen} maxHeight="480px" />
    </details>
  {/if}
{/snippet}

<div class="filters" role="group" aria-label="조건">
  <span class="flabel">판정</span>
  {#each VERDICT_CHIPS as lane (lane)}
    <FilterChip label={lane} on={query.verdict === lane} onchange={() => go(toggleVerdict(query, lane))} />
  {/each}
  <span class="gap" aria-hidden="true"></span>
  {#each NUMS as kind (kind)}
    <FilterChip label={numChipLabel(kind, query[kind])} on={query[kind] !== null} onchange={() => go(toggleNum(query, kind))} />
  {/each}
  {#if filtersActive(query)}
    <button type="button" class="clear" onclick={() => go(clearFilters(query))}>조건 지우기</button>
  {/if}
</div>

{#if ok}
  <p class="count">
    <b>{scopeTitle(query)}</b> · {countLine(ok)}
    {#if explorer.loading}<span class="loading">새로 받는 중</span>{/if}
  </p>
  <p class="population">{ok.populationLabel}{#if ok.scoredSnapshotDate} · 채점 {ok.scoredSnapshotDate}{/if}{#if ok.gradeBasis === "reference"} · 등급은 표본 20건 미만이라 기준표로 매김{/if}</p>
  {#if recommendLine(ok)}<p class="population">{recommendLine(ok)}</p>{/if}
  {#if ok.recommend && ok.recommend.unresolved.length > 0}
    <p class="warnline" role="status"><Icon name="alert" size={16} />뽑혔지만 수집 행이 없어 표에 못 넣은 키워드: {ok.recommend.unresolved.join(", ")}</p>
  {/if}
  {#if ok.portfolio?.warning}
    <p class="warnline" role="status"><Icon name="alert" size={16} />{ok.portfolio.warning}</p>
  {/if}
  {#if ok.truncated}
    <p class="warnline" role="status"><Icon name="alert" size={16} />조건에 맞는 {ok.total.toLocaleString("ko-KR")}행 중 앞 400행만 보입니다 — 조건을 좁히십시오</p>
  {/if}
{/if}

{#if explorer.search.phase === "running"}
  <p class="progress" role="status">‘{explorer.search.q}’ 조회 중 — 검색광고·입찰가·도매 매물·12개월 추이를 받아 저장합니다</p>
{:else if explorer.search.phase === "failed" && query.scope === "search" && explorer.search.q === query.q}
  <p class="warnline" role="alert"><Icon name="alert" size={16} />‘{explorer.search.q}’ 외부 조회 실패 — {explorer.search.reason}. 저장된 것이 있으면 아래에 보입니다.</p>
{:else if explorer.search.phase === "done" && query.scope === "search" && explorer.search.q === query.q && !explorer.search.res.stored}
  <p class="warnline" role="status"><Icon name="alert" size={16} />조회는 됐지만 저장하지 못했습니다 — {explorer.search.res.storedReason ?? "사유 없음"}</p>
{/if}

{#if query.scope === "search" && !query.q}
  <EmptyState kind="first-use" title="검색어를 입력하십시오" body="수집된 적 없는 키워드도 그 자리에서 조회해 같은 표에 넣습니다." />
{:else if res === null}
  <div class="sk" aria-hidden="true">
    {#each [0, 1, 2, 3, 4, 5, 6, 7] as i (i)}<Skeleton height="28px" />{/each}
  </div>
{:else if !res.ok}
  {#if "status" in res && res.status === 409}
    <EmptyState kind="first-use" title="아직 수집 전입니다" body={res.reason} action={collectAction} />
  {:else}
    <EmptyState kind="fetch-failed" title="키워드 표를 읽지 못했습니다" reason={res.reason} onretry={() => explorer.invalidate()} />
  {/if}
{:else if ok && groups}
  <!-- 스켈레톤 → 목록: 받은 표가 150ms 에 걸쳐 들어온다(B-7a). 같은 성공 응답끼리 바뀔 때는 다시 돌지 않는다 -->
  <div class="rows" in:fade={{ duration: ms(DUR_FAST), easing: easeOut }}>
  {#if ok.rows.length === 0}
    {#if filtersActive(query)}
      <EmptyState kind="filter-zero" title="조건에 맞는 키워드 0" body="이 범위에는 키워드가 있지만 지금 조건을 넘는 것이 없습니다." onclear={() => go(clearFilters(query))} clearLabel="조건 지우기" />
    {:else if query.scope === "starred"}
      <EmptyState kind="first-use" title="★ 확정한 키워드가 없습니다" body="키워드 상세에서 [★ 확정]을 누르면 여기에 모입니다." />
    {:else if query.scope === "search"}
      <EmptyState kind="first-use" title="‘{query.q}’ 저장분이 없습니다" body="검색창에서 Enter 를 누르면 그 자리에서 조회해 저장합니다." />
    {:else}
      <EmptyState kind="first-use" title="이 범위에 보일 키워드가 없습니다" body="제외된 키워드는 아래 접힘에서 건수와 사유를 봅니다." />
    {/if}
  {:else if !grouped}
    <KeywordTable bind:this={passTable} rows={ok.rows} label="{scopeTitle(query)}{query.verdict ? ` · ${query.verdict}` : ''}" selectedKey={selectedKeyword} {onopen} />
  {:else}
    {#if groups.pass.length > 0}
      <KeywordTable bind:this={passTable} rows={groups.pass} label="{scopeTitle(query)} · 통과" selectedKey={selectedKeyword} {onopen} />
    {:else}
      <p class="none">통과한 키워드가 없습니다 — 확인 대기·분류 대기를 펼쳐 보십시오</p>
    {/if}
    {@render fold("확인 대기", groups.pending, null)}
    {@render fold("분류 대기", groups.unclassified, groups.unclassified[0]?.reason ?? null)}
  {/if}

  {#if excluded && (excluded.total > 0 || groups.excluded.length > 0 || excluded.unknown.length > 0)}
    <details class="fold disclosure" open={groups.excluded.some((r) => r.keyword === selectedKeyword)}>
      <summary>
        <Icon name="chevron-right" size={16} />
        <span>제외 <span class="num">{excluded.total.toLocaleString("ko-KR")}</span>건{#each excluded.parts as p (p.kind)}<span class="part">&nbsp;· {p.label} {p.n.toLocaleString("ko-KR")}</span>{/each}</span>
      </summary>
      {#if excluded.unknown.length > 0}
        <p class="note">이 범위는 {excluded.unknown.join(" · ")} 를 세지 않습니다 — 0 이 아니라 모름</p>
      {/if}
      {#if ok.excluded.unclassified > 0}
        <p class="note">분류 대기 {ok.excluded.unclassified.toLocaleString("ko-KR")}건은 제외가 아닙니다 — 상품성 분류 뒤 추천 풀에 들어옵니다</p>
      {/if}
      {#if grouped && groups.excluded.length > 0}
        <KeywordTable rows={groups.excluded} label="제외" selectedKey={selectedKeyword} {onopen} maxHeight="480px" />
      {:else if grouped && ok.scope === "recommend"}
        <p class="note">추천 범위는 제외된 행을 싣지 않고 건수만 셉니다. 행은 카테고리 범위에서 봅니다.</p>
      {/if}
    </details>
  {/if}
  </div>
{/if}

<style>
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    margin-bottom: var(--sp-1);
  }
  .flabel {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .gap {
    width: var(--sp-1);
  }
  .clear {
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .clear:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .clear:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .count {
    margin: var(--sp-1) 0 0;
    font-size: var(--fs-table);
  }
  .loading {
    margin-left: var(--sp-1);
    color: var(--accent-strong);
    font-size: var(--fs-aux);
  }
  .population {
    margin: 2px 0 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .population:last-of-type {
    margin-bottom: var(--sp-1);
  }
  .warnline {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-icon);
    margin: var(--sp-1) 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .progress {
    margin: var(--sp-1) 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: 13px;
    font-weight: 600;
  }
  .rows {
    min-width: 0;
  }
  .none {
    margin: var(--sp-2) 0;
    color: var(--ink-2);
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: var(--sp-2);
  }
  .fold {
    margin-top: var(--sp-2);
    border-top: var(--line);
  }
  .fold summary {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    min-height: 40px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    color: var(--ink);
    font-size: var(--fs-table);
    font-weight: 600;
    list-style: none;
    cursor: pointer;
  }
  .fold summary::-webkit-details-marker {
    display: none;
  }
  .fold summary:hover {
    background: var(--hover);
    font-weight: 700;
  }
  .fold summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .fold summary :global(svg) {
    transition: transform var(--dur-fast) var(--ease-out-quart);
  }
  .fold[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .part {
    color: var(--ink-2);
    font-weight: 500;
  }
  .note {
    margin: 0 0 var(--sp-1);
    padding: 0 8px;
    color: var(--ink-3);
    font-size: 13px;
  }
</style>
