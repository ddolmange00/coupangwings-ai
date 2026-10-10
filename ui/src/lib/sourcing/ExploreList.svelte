<script lang="ts">
  import type { Snippet } from "svelte";
  import { fade } from "svelte/transition";
  import type { KeywordRow, WatchStatus } from "../api/contract/keywords";
  import { setWatch } from "../api/sourcing";
  import EmptyState from "../ui/EmptyState.svelte";
  import FilterChip from "../ui/FilterChip.svelte";
  import Icon from "../ui/Icon.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import type { SortState } from "../ui/dataTable";
  import type { Explorer } from "./explorer.svelte";
  import { marketEntries, marketOf, NUM_CHIP_HELP, numChipLabel, partOn, partQuery, recommendLine, scopeTitle, toggleNum, toggleVerdict, VERDICT_CHIPS, type NumFilter } from "./filters";
  import { count, excludedParts } from "./format";
  import KeywordTable from "./KeywordTable.svelte";
  import { DUR_FAST, easeOut, ms } from "../ui/motion";
  import { clearFilters, filtersActive, groupRows, type ExploreQuery } from "./query";

  /**
   * S2 표 영역 — 조건 칩 · 정렬 · 요약 한 줄(목록 기준은 접힘) · 통과 표(기본) · 확인 대기 / 분류 대기 / 팔지 않는 키워드 접힘(A-3 4단계).
   * 판정 필터를 걸었거나 검색·★ 범위면 묶지 않고 한 표로 보인다(이미 한 판정뿐이거나 사람이 고른 것).
   * 대표 후보(#17k)는 여기서 한 번 받아 모든 표가 같이 쓴다. "후보 상품 있는 것만"은 화면 안 조건(#10 에 보내지 않는다).
   */
  let {
    explorer,
    query,
    selectedKeyword,
    go,
    onopen,
    collectAction,
    narrow = false,
  }: {
    explorer: Explorer;
    query: ExploreQuery;
    selectedKeyword: string | null;
    go: (q: ExploreQuery) => void;
    onopen: (row: KeywordRow) => void;
    collectAction: Snippet;
    /** 상세가 옆에 열린 좁은 목록 — 조건·정렬·목록 기준을 숨기고 표는 순위·키워드만 */
    narrow?: boolean;
  } = $props();

  $effect(() => {
    explorer.loadEconomics();
  });

  const res = $derived(explorer.list?.res ?? null);
  const ok = $derived(res?.ok ? res : null);
  const econ = $derived(explorer.economics);
  const econOk = $derived(econ?.ok ? econ : null);
  const econOf = (kw: string) => explorer.econOf(kw);
  /** 지금 시장(카테고리 범위) — 세부 분류가 둘 이상이면 표 위 칩으로 고른다(좌측 목록은 움직이지 않는다) */
  const market = $derived(explorer.tree?.ok ? marketOf(marketEntries(explorer.tree.markets), query) : null);
  const hasCandidate = (r: KeywordRow) => {
    const e = explorer.econOf(r.keyword);
    return e.kind === "ok" && e.row !== null;
  };
  const shownRows = $derived(ok ? (query.cand ? ok.rows.filter(hasCandidate) : ok.rows) : []);
  const withCandidate = $derived(ok && econOk ? ok.rows.filter(hasCandidate).length : null);
  const groups = $derived(ok ? groupRows(shownRows) : null);
  // 추천·카테고리만 판정별로 묶는다. 검색·★ 는 사람이 고른 것이라 한 표로 모두 보인다.
  const grouped = $derived(query.verdict === null && (query.scope === "recommend" || query.scope === "cat"));
  const openFolds = $derived(groups !== null && groups.pass.length === 0);
  const excluded = $derived(ok ? excludedParts(ok.excluded) : null);
  const NUMS: readonly NumFilter[] = ["minQc", "minSupply", "minCoverage"];
  const VERDICT_HELP: Readonly<Record<string, string>> = {
    통과: "수요·판매 흔적·가격 여유 기준을 넘은 키워드",
    "확인 대기": "좋은 신호는 있지만 판단 재료가 모자란 키워드",
    제외: "법무·범위·비상품 등으로 빠진 키워드",
  };

  /** 정렬 — 모든 표가 같은 정렬을 쓴다. null = 서버 순서(판정 → 추천 점수) */
  let sort = $state<SortState | null>(null);
  const SORTS: readonly { id: string; label: string; state: SortState | null }[] = [
    { id: "score", label: "추천 점수 순", state: null },
    { id: "products", label: "남는 상품 많은 순", state: { id: "products", dir: "desc" } },
    { id: "qc", label: "월 검색 많은 순", state: { id: "qc", dir: "desc" } },
  ];
  const sortId = $derived(sort === null ? "score" : sort.dir === "desc" && (sort.id === "products" || sort.id === "qc") ? sort.id : null);

  async function onwatch(kw: string, status: WatchStatus): Promise<string | null> {
    const r = await setWatch(kw, status);
    if (!r.ok) return r.reason;
    explorer.invalidate();
    return r.logReason ? `바꿨지만 기록은 못 남겼습니다 — ${r.logReason}` : null;
  }

  let passTable = $state<KeywordTable | null>(null);
  export function focusActive() {
    passTable?.focusActive();
  }
</script>

{#snippet fold(title: string, rows: readonly KeywordRow[], note: string | null)}
  {#if rows.length > 0}
    <details class="fold disclosure" open={openFolds || rows.some((r) => r.keyword === selectedKeyword)}>
      <summary><Icon name="chevron-right" size={16} /><span>{title} <span class="num">{rows.length.toLocaleString("ko-KR")}</span>개</span></summary>
      {#if note}<p class="note">{note}</p>{/if}
      <KeywordTable {rows} label={title} selectedKey={selectedKeyword} {onopen} {econOf} {onwatch} {narrow} bind:sort maxHeight="560px" />
    </details>
  {/if}
{/snippet}

{#if market && market.parts.length > 1 && !narrow}
  <div class="subcats" role="group" aria-label="{market.label} 세부 분류">
    <span class="flabel">{market.label}</span>
    {#each market.parts as p (`${p.top}|${p.mid ?? ""}`)}
      <FilterChip
        label={p.label}
        count={p.passed}
        title="통과 {p.passed ?? '—'} / 전체 {p.keywords ?? '—'} 키워드{p.partial ? ` — 이 분류의 일부만 ${market.label} 시장입니다(표는 분류 전체를 보입니다)` : ''}"
        on={partOn(p, query)}
        onchange={() => go(partQuery(query, market, p))}
      />
    {/each}
  </div>
{/if}

<div class="tools" hidden={narrow}>
  <div class="filters" role="group" aria-label="조건">
    {#each VERDICT_CHIPS as lane (lane)}
      <FilterChip label={lane} title={VERDICT_HELP[lane]} on={query.verdict === lane} onchange={() => go(toggleVerdict(query, lane))} />
    {/each}
    <span class="gap" aria-hidden="true"></span>
    <FilterChip
      label="후보 상품 있는 것만"
      title="이 키워드로 찾은 상품(초안·상품 대조)이 하나라도 있는 키워드만"
      count={withCandidate}
      on={query.cand}
      onchange={() => go({ ...query, cand: !query.cand })}
    />
    {#each NUMS as kind (kind)}
      <FilterChip label={numChipLabel(kind, query[kind])} title={NUM_CHIP_HELP[kind]} on={query[kind] !== null} onchange={() => go(toggleNum(query, kind))} />
    {/each}
    {#if filtersActive(query)}
      <button type="button" class="clear" onclick={() => go(clearFilters(query))}>조건 지우기</button>
    {/if}
  </div>
  <div class="sorts" role="group" aria-label="정렬">
    <span class="flabel">정렬</span>
    {#each SORTS as o (o.id)}
      <button type="button" class="seg" aria-pressed={sortId === o.id} onclick={() => (sort = o.state)}>{o.label}</button>
    {/each}
  </div>
</div>

{#if ok}
  <div class="summary">
    <p class="count">
      <b>{scopeTitle(query)}</b>
      {count(shownRows.length)}개{#if groups}&nbsp;— 통과 {count(groups.pass.length)} · 확인 대기 {count(groups.pending.length)}{#if groups.unclassified.length > 0}&nbsp;· 분류 대기 {count(groups.unclassified.length)}{/if}{/if}{#if withCandidate !== null}&nbsp;· <span class="cand">후보 상품 있는 키워드 {count(withCandidate)}</span>{/if}
      {#if explorer.loading}<span class="loading">새로 받는 중</span>{/if}
    </p>
    <details class="basis" hidden={narrow}>
      <summary>이 목록은 어떻게 골랐나</summary>
      <ul>
        <li>{ok.populationLabel}{#if ok.scoredSnapshotDate}&nbsp;· 채점 {ok.scoredSnapshotDate}{/if}</li>
        {#if recommendLine(ok)}<li>{recommendLine(ok)}</li>{/if}
        <li>순위 = 이 표 안에서 추천 점수가 높은 순서. 등급(A~D)은 전체 후보 기준이라{ok.gradeBasis === "reference" ? "(표본 20건 미만 — 기준표로 매김)" : ""} 펼침에만 둡니다.</li>
        <li>키워드 줄에는 찾은 상품 수만 둡니다. 매입가·판매가·남는 돈은 상품마다 다르니 줄을 펼쳐 상품별로 봅니다.</li>
      </ul>
    </details>
  </div>
  {#if ok.recommend && ok.recommend.unresolved.length > 0}
    <p class="warnline" role="status"><Icon name="alert" size={16} />뽑혔지만 수집 행이 없어 표에 못 넣은 키워드: {ok.recommend.unresolved.join(", ")}</p>
  {/if}
  {#if ok.portfolio?.warning}
    <p class="warnline" role="status"><Icon name="alert" size={16} />{ok.portfolio.warning}</p>
  {/if}
  {#if ok.truncated}
    <p class="warnline" role="status"><Icon name="alert" size={16} />조건에 맞는 {ok.total.toLocaleString("ko-KR")}행 중 앞 400행만 보입니다 — 조건을 좁히십시오</p>
  {/if}
  {#if econ && !econ.ok}
    <p class="warnline" role="status"><Icon name="alert" size={16} />찾은 상품 정보를 못 읽었습니다 — {econ.reason}. 키워드 판정은 그대로 보입니다.</p>
  {:else if econOk && (econOk.skuReason || econOk.draftReason)}
    <p class="warnline" role="status"><Icon name="alert" size={16} />후보 상품 일부만 셌습니다 — {[econOk.skuReason, econOk.draftReason].filter(Boolean).join(" · ")}</p>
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
    {#if shownRows.length === 0}
      {#if filtersActive(query)}
        <EmptyState
          kind="filter-zero"
          title="조건에 맞는 키워드 0"
          body={query.cand ? "이 범위에는 아직 후보 상품을 찾은 키워드가 없습니다 — 키워드를 열어 [빠른 조회]로 상품을 찾으십시오." : "이 범위에는 키워드가 있지만 지금 조건을 넘는 것이 없습니다."}
          onclear={() => go(clearFilters(query))}
          clearLabel="조건 지우기"
        />
      {:else if query.scope === "starred"}
        <EmptyState kind="first-use" title="★ 확정한 키워드가 없습니다" body="키워드를 펼치거나 상세에서 [★ 확정]을 누르면 여기에 모입니다." />
      {:else if query.scope === "search"}
        <EmptyState kind="first-use" title="‘{query.q}’ 저장분이 없습니다" body="검색창에서 Enter 를 누르면 그 자리에서 조회해 저장합니다." />
      {:else}
        <EmptyState kind="first-use" title="이 범위에 보일 키워드가 없습니다" body="팔지 않는 키워드는 아래 접힘에서 건수와 사유를 봅니다." />
      {/if}
    {:else if !grouped}
      <KeywordTable bind:this={passTable} rows={shownRows} label="{scopeTitle(query)}{query.verdict ? ` · ${query.verdict}` : ''}" selectedKey={selectedKeyword} {onopen} {econOf} {onwatch} {narrow} bind:sort />
    {:else}
      {#if groups.pass.length > 0}
        <KeywordTable bind:this={passTable} rows={groups.pass} label="{scopeTitle(query)} · 통과" selectedKey={selectedKeyword} {onopen} {econOf} {onwatch} {narrow} bind:sort />
      {:else}
        <p class="none">통과한 키워드가 없습니다 — 확인 대기·분류 대기를 펼쳐 보십시오</p>
      {/if}
      {@render fold("확인 대기 — 좋은 신호는 있지만 판단 재료가 모자란 키워드", groups.pending, null)}
      {@render fold("분류 대기 — 상품성 판정 전", groups.unclassified, groups.unclassified[0]?.reason ?? null)}
    {/if}

    {#if excluded && (excluded.total > 0 || groups.excluded.length > 0 || excluded.unknown.length > 0)}
      <details class="fold disclosure" open={groups.excluded.some((r) => r.keyword === selectedKeyword)}>
        <summary>
          <Icon name="chevron-right" size={16} />
          <span>팔지 않는 키워드 <span class="num">{excluded.total.toLocaleString("ko-KR")}</span>개{#each excluded.parts as p (p.kind)}<span class="part">&nbsp;· {p.label} {p.n.toLocaleString("ko-KR")}</span>{/each}</span>
        </summary>
        {#if excluded.unknown.length > 0}
          <p class="note">이 범위는 {excluded.unknown.join(" · ")} 를 세지 않습니다 — 0 이 아니라 모름</p>
        {/if}
        {#if ok.excluded.unclassified > 0}
          <p class="note">분류 대기 {ok.excluded.unclassified.toLocaleString("ko-KR")}개는 제외가 아닙니다 — 상품성 분류 뒤 추천 풀에 들어옵니다</p>
        {/if}
        {#if grouped && groups.excluded.length > 0}
          <KeywordTable rows={groups.excluded} label="제외" selectedKey={selectedKeyword} {onopen} {econOf} {narrow} bind:sort maxHeight="480px" />
        {:else if grouped && ok.scope === "recommend"}
          <p class="note">추천 범위는 제외된 행을 싣지 않고 건수만 셉니다. 행은 왼쪽 카테고리에서 봅니다.</p>
        {/if}
      </details>
    {/if}
  </div>
{/if}

<style>
  .tools[hidden],
  .basis[hidden] {
    display: none;
  }
  .subcats {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    margin-bottom: var(--sp-1);
    padding-bottom: var(--sp-1);
    border-bottom: var(--line);
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
    margin-bottom: var(--sp-1);
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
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
  /* 정렬 — 하나만 켜지는 세그먼트(역할 "켜진 조건" = ink 채움) */
  .sorts {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .sorts .flabel {
    padding: 0 6px 0 4px;
  }
  .seg {
    min-height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .seg:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .seg[aria-pressed="true"] {
    background: var(--ink);
    color: var(--surface);
    font-weight: 700;
  }
  .seg[aria-pressed="true"]:hover {
    background: var(--ink-hover);
  }
  .seg:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .summary {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px var(--sp-2);
    margin: var(--sp-1) 0;
  }
  .count {
    margin: 0;
    font-size: var(--fs-table);
  }
  .cand {
    font-weight: 700;
  }
  .loading {
    margin-left: var(--sp-1);
    color: var(--accent-strong);
    font-size: var(--fs-aux);
  }
  .basis {
    color: var(--ink-2);
    font-size: 13px;
  }
  .basis summary {
    cursor: pointer;
    text-decoration: underline dotted var(--rule-strong);
    text-underline-offset: 3px;
  }
  .basis summary:hover {
    color: var(--ink);
  }
  .basis summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .basis ul {
    max-width: 72ch;
    margin: 6px 0 0;
    padding-left: 18px;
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
    min-height: 44px;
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
    flex: none;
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
    color: var(--ink-2);
    font-size: 13px;
  }
</style>
