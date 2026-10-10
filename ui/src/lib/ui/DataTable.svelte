<script lang="ts" generics="T">
  import { tick, type Snippet } from "svelte";
  import type { AnimationConfig } from "svelte/animate";
  import { MediaQuery } from "svelte/reactivity";
  import { fade } from "svelte/transition";
  import Icon from "./Icon.svelte";
  import { DUR, DUR_FAST, easeOut, ms } from "./motion";
  import Skeleton from "./Skeleton.svelte";
  import {
    VIRTUAL_THRESHOLD,
    formatCell,
    nextSort,
    rowOffset,
    sortRows,
    windowRange,
    type Column,
    type SortState,
  } from "./dataTable";

  /**
   * 공용 표 — 키워드·SKU·초안·상품 목록이 모두 이 표 하나를 쓴다(A-4 규칙 1).
   *
   * 키보드(APG Grid, 행 포커스형): 표 안 Tab 정지 1개(마지막으로 있던 행 또는 열 머리).
   *   ↑↓ 행 · Home/End 처음/끝 · PageUp/PageDown · Enter 열기 · Space 선택 · Esc 목록 복귀(onescape)
   *   첫 행에서 ↑ = 열 머리로, 열 머리에서 ←→ 이동 · Enter/Space 정렬 · ↓ 행으로
   *   좁은 화면(또는 detail 이 있으면 모든 폭): → 나머지 열·detail 펼치기 · ← 접기
   * 200행 초과면 가상 스크롤(행 40px, 터치 48px — 고정 높이). 좁은 화면(<768px)은 core 열(≤3)만 + 행 펼침.
   * 선택 = accent-tint 배경 한 단계, 키보드 포커스 = 2px 강조 외곽선(선택과 별개).
   * 모션(B-7): 정렬·필터·새 데이터로 행 순서가 바뀌면 남아 있는 행이 200ms 에 새 자리로 미끄러지고(보이는 칸보다 멀리
   * 가는 행은 이동 대신 제자리에서 나타남), 새로 들어온 행은 150ms 에 나타난다. 불러오기가 끝나면 행이 150ms 에 나타난다.
   * 스크롤(가상 창 이동)·행 펼침으로 DOM 이 바뀔 때는 움직이지 않는다. 사라지는 행은 바로 빠진다
   * (표 칸을 겹쳐 둘 수 없어 — 남은 행이 올라오는 이동이 사라짐을 대신 보여 준다).
   */
  type Props = {
    rows: readonly T[];
    columns: readonly Column<T>[];
    key: (row: T) => string;
    /** 표 이름(화면 읽기용) */
    label: string;
    sort?: SortState | null;
    selectedKey?: string | null;
    loading?: boolean;
    /** 스크롤 칸 최대 높이(CSS) */
    maxHeight?: string;
    /** 넓은 화면에서 표 최소 폭 — 좁아지면 표 안에서만 가로 스크롤 */
    minWidth?: string;
    /** 표가 놓인 칸이 이 폭(px)보다 좁으면 좁은 화면처럼 core 열만 + 행 펼침(분할 칸 안 표 — 가로 잘림 대신) */
    foldBelow?: number;
    onopen?: (row: T) => void;
    onescape?: () => void;
    /** 행이 0개일 때(불러오는 중 아님) 표 아래에 그릴 빈 상태 */
    empty?: Snippet;
    /**
     * 행 펼침 칸에 더 그릴 것(키워드 사유 카드 등). 있으면 넓은 화면에서도 행을 펼칠 수 있다(→·← · 끝 칸 단추).
     * 좁은 화면은 접힌 열 목록 아래에 그린다. detailLabel = 펼침 단추의 화면 읽기 말(예: "추천 사유").
     */
    detail?: Snippet<[T]>;
    detailLabel?: string;
    /** 행 높이(px) — 두세 줄 칸을 쓰는 표(키워드 결론 등). 없으면 40px(터치 48px). 가상 스크롤도 이 높이로 센다 */
    rowHeight?: number;
  };

  let {
    rows,
    columns,
    key,
    label,
    sort = $bindable(null),
    selectedKey = $bindable(null),
    loading = false,
    maxHeight = "calc(100dvh - 220px)",
    minWidth,
    foldBelow,
    onopen,
    onescape,
    empty,
    detail,
    detailLabel = "자세히",
    rowHeight,
  }: Props = $props();

  const narrow = new MediaQuery("max-width: 767.98px");
  const coarse = new MediaQuery("pointer: coarse");
  const rowH = $derived(rowHeight ?? (coarse.current ? 48 : 40));
  let boxW = $state(0);
  const fold = $derived(narrow.current || (foldBelow !== undefined && boxW > 0 && boxW < foldBelow));

  const shown = $derived(fold ? columns.filter((c) => c.core) : columns);
  const folded = $derived(fold ? columns.filter((c) => !c.core) : []);
  const expandable = $derived(folded.length > 0 || detail !== undefined);
  /** 펼침 단추·머리 칸의 화면 읽기 말 — 무엇이 펼쳐지는지 */
  const expandLabel = $derived([folded.length > 0 ? "나머지 열" : null, detail ? detailLabel : null].filter(Boolean).join("·"));
  const span = $derived(shown.length + (expandable ? 1 : 0));
  const titleColumn = $derived(columns.find((c) => c.rowHeader) ?? columns[0]);
  const sortable = $derived(shown.filter((c) => c.sortable !== false));

  const sorted = $derived(sortRows(rows, columns, sort));
  const virtual = $derived(sorted.length > VIRTUAL_THRESHOLD);

  let scroller = $state<HTMLDivElement | null>(null);
  let scrollTop = $state(0);
  let viewportH = $state(0);
  let expandedKey = $state<string | null>(null);
  let expandedH = $state(0);
  const expandedIndex = $derived(expandedKey === null ? -1 : sorted.findIndex((r) => key(r) === expandedKey));

  const range = $derived(
    virtual
      ? windowRange({
          count: sorted.length,
          rowH,
          scrollTop,
          viewportH,
          headH: rowH,
          overscan: 8,
          expandedIndex,
          expandedH: expandedIndex >= 0 ? expandedH : 0,
        })
      : { start: 0, end: sorted.length, padTop: 0, padBottom: 0 },
  );
  const slice = $derived(sorted.slice(range.start, range.end));

  /**
   * 행 모션은 데이터·정렬·불러오기 상태가 바뀐 그 갱신에서만 — 가상 스크롤로 창이 옮겨 가거나 행을 펼칠 때는 0.
   * 같은 갱신 안에서 animate(마이크로태스크)·intro(효과)가 이 값을 읽고, 다음 매크로태스크에서 끈다.
   */
  let dataMotion = false;
  $effect.pre(() => {
    void sorted;
    void loading;
    dataMotion = true;
    const t = setTimeout(() => (dataMotion = false), 0);
    return () => clearTimeout(t);
  });

  /** 행 이동 — 세로로만(행은 가로로 움직이지 않는다). tbody 에 transform 을 건다. */
  function rowMove(_node: Element, { from, to }: { from: DOMRect; to: DOMRect }): AnimationConfig {
    const dy = from.top - to.top;
    if (!dataMotion || ms(DUR) === 0 || dy === 0) return { duration: 0 };
    // 보이는 칸보다 멀리서 오는 행이 화면을 가로질러 날아가면 어지럽다 — 제자리에서 나타나게
    if (scroller && Math.abs(dy) > scroller.clientHeight) {
      return { duration: DUR_FAST, easing: easeOut, css: (t) => `opacity: ${t}` };
    }
    return { duration: DUR, easing: easeOut, css: (_t, u) => `transform: translateY(${u * dy}px)` };
  }
  const rowFade = () => (dataMotion ? ms(DUR_FAST) : 0);

  // 표 안 Tab 정지 1개 — 행(body) 또는 열 머리(head) 중 한 곳만 tabindex=0
  let activeKey = $state<string | null>(null);
  let zone = $state<"body" | "head">("body");
  let headAt = $state(0);
  const activeIndex = $derived.by(() => {
    if (activeKey === null) return 0;
    const i = sorted.findIndex((r) => key(r) === activeKey);
    return i < 0 ? 0 : i;
  });
  const tabZone = $derived(sorted.length === 0 ? "head" : zone);
  // 가상 스크롤로 활성 행이 DOM 밖이면 보이는 첫 행이 Tab 정지를 맡는다(표 안 Tab 정지가 늘 1개)
  const tabRow = $derived(activeIndex >= range.start && activeIndex < range.end ? activeIndex : range.start);

  let frame = 0;
  // 숨겨졌다(display:none — 좁은 화면에서 상세로 넘어감) 다시 보이면 스크롤 위치를 되돌린다
  let savedTop = 0;
  let wasHidden = false;
  $effect(() => {
    if (viewportH === 0) {
      wasHidden = true;
      return;
    }
    if (wasHidden && scroller && savedTop > 0 && scroller.scrollTop === 0) {
      scroller.scrollTop = savedTop;
      scrollTop = scroller.scrollTop;
    }
    wasHidden = false;
  });

  function onscroll() {
    if (scroller && viewportH > 0) savedTop = scroller.scrollTop;
    if (!virtual || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (scroller) scrollTop = scroller.scrollTop;
    });
  }

  async function focusRow(i: number) {
    if (sorted.length === 0) return;
    const idx = Math.min(sorted.length - 1, Math.max(0, i));
    const row = sorted[idx];
    if (row === undefined) return;
    activeKey = key(row);
    zone = "body";
    if (virtual && scroller && (idx < range.start || idx >= range.end)) {
      const top = rowOffset(idx, rowH, expandedIndex, expandedIndex >= 0 ? expandedH : 0);
      scroller.scrollTop = Math.max(0, top - (viewportH - rowH) / 2);
      scrollTop = scroller.scrollTop;
    }
    await tick();
    const el = scroller?.querySelector<HTMLElement>(`tr[data-index="${idx}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }

  async function focusHead(j: number) {
    if (sortable.length === 0) return;
    headAt = Math.min(sortable.length - 1, Math.max(0, j));
    zone = "head";
    await tick();
    scroller?.querySelector<HTMLElement>(`button[data-head="${headAt}"]`)?.focus();
  }

  /** 밖에서 표로 돌아올 때(상세 닫기·검색 Esc) — 선택된 행, 없으면 마지막 행 위치로. */
  export function focusActive() {
    const i = selectedKey === null ? -1 : sorted.findIndex((r) => key(r) === selectedKey);
    void focusRow(i >= 0 ? i : activeIndex);
  }

  function open(row: T) {
    activeKey = key(row);
    selectedKey = key(row);
    onopen?.(row);
  }

  function toggleExpand(k: string, force?: boolean) {
    const next = force ?? expandedKey !== k;
    expandedKey = next ? k : null;
  }

  function toggleSort(col: Column<T>) {
    sort = nextSort(sort, col.id, col.numeric === true);
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target as HTMLElement;
    // 펼침 칸 안의 단추·링크(★ 확정 등)는 자기 키를 쓴다 — 표의 Enter(열기)·Space(선택)가 가로채지 않게
    if (target.closest(".expansion")) return;
    const pageRows = Math.max(1, Math.floor((viewportH - rowH) / rowH) - 1);

    if (target.closest("thead")) {
      const keys: Record<string, () => void> = {
        ArrowLeft: () => void focusHead(headAt - 1),
        ArrowRight: () => void focusHead(headAt + 1),
        Home: () => void focusHead(0),
        End: () => void focusHead(sortable.length - 1),
        ArrowDown: () => void focusRow(activeIndex),
        Escape: () => onescape?.(),
      };
      const act = keys[event.key];
      if (act) {
        event.preventDefault();
        act();
      }
      return;
    }

    const row = sorted[activeIndex];
    if (row === undefined) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => void focusRow(activeIndex + 1),
      ArrowUp: () => {
        if (activeIndex === 0 && sortable.length > 0) {
          const current = sortable.findIndex((c) => c.id === sort?.id);
          void focusHead(current >= 0 ? current : 0);
        } else void focusRow(activeIndex - 1);
      },
      Home: () => void focusRow(0),
      End: () => void focusRow(sorted.length - 1),
      PageDown: () => void focusRow(activeIndex + pageRows),
      PageUp: () => void focusRow(activeIndex - pageRows),
      Enter: () => open(row),
      " ": () => {
        selectedKey = key(row);
      },
    };
    if (onescape) keys.Escape = () => onescape();
    if (expandable) {
      keys.ArrowRight = () => toggleExpand(key(row), true);
      keys.ArrowLeft = () => toggleExpand(key(row), false);
    }
    const act = keys[event.key];
    if (act) {
      event.preventDefault();
      act();
    }
  }

  function onRowClick(row: T) {
    activeKey = key(row);
    zone = "body";
    if (fold && !onopen && expandable) toggleExpand(key(row));
    else open(row);
  }

  function ariaSort(col: Column<T>): "ascending" | "descending" | "none" | undefined {
    if (col.sortable === false) return undefined;
    if (sort?.id !== col.id) return "none";
    return sort.dir === "asc" ? "ascending" : "descending";
  }
</script>

{#snippet value(row: T, col: Column<T>)}
  {#if col.cell}
    {@render col.cell(row)}
  {:else}
    {@const v = col.value(row)}
    {#if v === null}
      <span class="missing" title={col.missing?.(row)}>—<span class="visually-hidden">값 없음{col.missing ? ` — ${col.missing(row)}` : ""}</span></span>
    {:else}
      {formatCell(v, col.numeric, col.unit)}
    {/if}
  {/if}
{/snippet}

<!-- folded = 좁은 칸(핵심 열만) — 칸 그림이 :global(.folded) 로 좁을 때만 보일 줄(예: 행 제목 아래 결론)을 켤 수 있다 -->
<div
  class="scroller"
  class:folded={fold}
  class:clickable={onopen !== undefined || expandable}
  bind:this={scroller}
  bind:clientHeight={viewportH}
  bind:clientWidth={boxW}
  style:max-height={maxHeight}
  style:--row-h="{rowH}px"
  {onscroll}
>
  <table
    role="grid"
    aria-label={label}
    aria-rowcount={sorted.length + 1}
    aria-busy={loading || undefined}
    style:min-width={fold ? undefined : minWidth}
    {onkeydown}
  >
    <colgroup>
      {#each shown as col (col.id)}
        <!-- 좁은 화면은 % 너비를 버린다(3열이 좁은 폭을 나눠 쓰도록) — px 너비만 유지 -->
        <col style:width={fold && !col.width?.endsWith("px") ? undefined : col.width} />
      {/each}
      {#if expandable}<col style:width="44px" />{/if}
    </colgroup>
    <thead>
      <tr aria-rowindex={1}>
        {#each shown as col (col.id)}
          {@const j = sortable.indexOf(col)}
          <th scope="col" class:num={col.numeric} aria-sort={ariaSort(col)} title={col.help}>
            {#if col.sortable !== false}
              <button
                type="button"
                class="sort"
                class:help={col.help !== undefined}
                data-head={j}
                tabindex={tabZone === "head" && headAt === j ? 0 : -1}
                onclick={() => {
                  headAt = j;
                  zone = "head";
                  toggleSort(col);
                }}
              >
                <span class="head-label">{col.header}</span>
                {#if col.help}<span class="visually-hidden"> — {col.help}</span>{/if}
                <span class="sort-mark" class:on={sort?.id === col.id}>
                  <Icon name={sort?.id !== col.id ? "sort-none" : sort.dir === "asc" ? "arrow-up" : "arrow-down"} size={14} />
                </span>
              </button>
            {:else}
              <span class="head-label" class:help={col.help !== undefined}>{col.header}</span>
              {#if col.help}<span class="visually-hidden"> — {col.help}</span>{/if}
            {/if}
          </th>
        {/each}
        {#if expandable}<th scope="col"><span class="visually-hidden">{expandLabel}</span></th>{/if}
      </tr>
    </thead>
    <!-- 행마다 tbody 하나 — 펼침 행이 같은 묶음에 붙어 함께 움직인다(animate: 는 each 의 유일한 자식 요소에만 걸린다) -->
    {#if loading}
      <tbody>
        {#each { length: 8 } as _, i (i)}
          <tr class="skeleton-row" aria-hidden="true">
            {#each shown as col (col.id)}
              <td class:num={col.numeric}><Skeleton width={col.numeric ? "56px" : "72%"} /></td>
            {/each}
            {#if expandable}<td></td>{/if}
          </tr>
        {/each}
      </tbody>
    {:else if range.padTop > 0}
      <tbody>
        <tr class="spacer" aria-hidden="true"><td colspan={span} style:height="{range.padTop}px"></td></tr>
      </tbody>
    {/if}
    {#each loading ? [] : slice as row, n (key(row))}
      {@const idx = range.start + n}
      {@const k = key(row)}
      {@const isOpen = expandable && expandedKey === k}
      <tbody animate:rowMove in:fade={{ duration: rowFade(), easing: easeOut }}>
        <tr
          data-index={idx}
          aria-rowindex={idx + 2}
          aria-selected={selectedKey === k}
          aria-expanded={expandable ? isOpen : undefined}
          tabindex={tabZone === "body" && tabRow === idx ? 0 : -1}
          onclick={() => onRowClick(row)}
          onfocus={() => {
            activeKey = k;
            zone = "body";
          }}
        >
          {#each shown as col (col.id)}
            {#if col.rowHeader}
              <th scope="row" class="row-head" class:num={col.numeric} class:wrap={col.wrap}>{@render value(row, col)}</th>
            {:else}
              <td class:num={col.numeric} class:wrap={col.wrap}>{@render value(row, col)}</td>
            {/if}
          {/each}
          {#if expandable}
            <td class="expand-cell">
              <button
                type="button"
                class="expand"
                class:open={isOpen}
                tabindex={-1}
                aria-label="{titleColumn ? formatCell(titleColumn.value(row), false, undefined) : ''} {expandLabel} {isOpen ? '접기' : '펼치기'}"
                onclick={(event) => {
                  event.stopPropagation();
                  activeKey = k;
                  toggleExpand(k);
                }}
              >
                <Icon name="chevron-down" size={18} />
              </button>
            </td>
          {/if}
        </tr>
        {#if isOpen}
          <tr
            class="expansion"
            bind:offsetHeight={() => expandedH, (h) => {
              if (h > 0) expandedH = h;
            }}
          >
            <td colspan={span}>
              {#if folded.length > 0}
                <dl>
                  {#each folded as col (col.id)}
                    <div class="pair">
                      <dt>{col.header}</dt>
                      <dd class:num={col.numeric}>{@render value(row, col)}</dd>
                    </div>
                  {/each}
                </dl>
              {/if}
              {#if detail}
                <div class="detail" class:after-pairs={folded.length > 0}>{@render detail(row)}</div>
              {/if}
            </td>
          </tr>
        {/if}
      </tbody>
    {/each}
    {#if !loading && range.padBottom > 0}
      <tbody>
        <tr class="spacer" aria-hidden="true"><td colspan={span} style:height="{range.padBottom}px"></td></tr>
      </tbody>
    {/if}
  </table>
</div>
{#if !loading && rows.length === 0 && empty}
  {@render empty()}
{/if}

<style>
  .scroller {
    overflow: auto;
    min-width: 0;
    background: var(--surface);
    border-block: var(--line);
  }
  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: separate;
    border-spacing: 0;
    font-size: var(--fs-table);
    line-height: var(--lh-table);
  }
  th,
  td {
    height: var(--row-h);
    padding: 0 12px;
    border-bottom: var(--line);
    text-align: start;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 400;
  }
  .num {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  /* 두 줄 칸 — 칸 높이는 행 높이로 고정(가상 스크롤 계산이 맞도록), 넘치는 글은 칸 안의 그림이 줄 수를 자른다 */
  td.wrap,
  th.wrap {
    white-space: normal;
    text-overflow: clip;
    padding-block: 8px;
    vertical-align: middle;
  }
  /* 열 머리 설명이 있다 — 점선 밑줄로 "가리키면 설명" 을 알린다 */
  .help .head-label,
  .head-label.help {
    text-decoration: underline dotted var(--rule-strong);
    text-underline-offset: 3px;
  }

  thead th {
    position: sticky;
    top: 0;
    z-index: var(--z-sticky);
    background: var(--head);
    border-bottom: 1px solid var(--ink);
    font-size: var(--fs-aux);
    font-weight: 500;
    color: var(--ink-2);
  }
  .sort {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-icon);
    max-width: calc(100% + 16px);
    height: 32px;
    margin: 0 -8px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .num .sort {
    flex-direction: row-reverse;
  }
  .sort:hover {
    background: var(--rule);
    color: var(--ink);
  }
  .sort:focus-visible {
    outline-offset: -2px;
  }
  .head-label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sort-mark {
    color: var(--ink-3);
  }
  .sort-mark.on {
    color: var(--accent);
  }

  /* 행 묶음은 불투명 — 정렬 이동 중 겹친 행의 글자가 비쳐 섞이지 않게(가만히 있을 때는 표 바탕과 같은 색) */
  tbody {
    background: var(--surface);
  }
  tbody tr {
    cursor: default;
    scroll-margin-top: var(--row-h);
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .clickable tbody tr {
    cursor: pointer;
  }
  .clickable tbody tr:hover {
    background: var(--hover);
  }
  .clickable tbody tr:hover .row-head {
    font-weight: 700;
  }
  .clickable tbody tr.skeleton-row,
  .clickable tbody tr.expansion {
    cursor: default;
  }
  .clickable tbody tr.skeleton-row:hover {
    background: none;
  }
  /* 역할 "선택" — 굵은 검정 테두리 2px + 행 제목 굵게 (포커스 외곽선보다 먼저 선언해 포커스가 이긴다) */
  tbody tr[aria-selected="true"] > * {
    box-shadow:
      inset 0 2px 0 var(--select-line),
      inset 0 -2px 0 var(--select-line);
  }
  tbody tr[aria-selected="true"] > :first-child {
    box-shadow:
      inset 2px 0 0 var(--select-line),
      inset 0 2px 0 var(--select-line),
      inset 0 -2px 0 var(--select-line);
  }
  tbody tr[aria-selected="true"] > :last-child {
    box-shadow:
      inset -2px 0 0 var(--select-line),
      inset 0 2px 0 var(--select-line),
      inset 0 -2px 0 var(--select-line);
  }
  tbody tr[aria-selected="true"] .row-head {
    font-weight: 700;
  }
  tbody tr:focus {
    outline: none;
  }
  /* 행 포커스 — 셀마다 안쪽 2px 선을 그어 행 둘레를 만든다(tr 외곽선은 브라우저마다 다르게 그려짐) */
  tbody tr:focus-visible > * {
    box-shadow:
      inset 0 2px 0 var(--accent),
      inset 0 -2px 0 var(--accent);
  }
  tbody tr:focus-visible > :first-child {
    box-shadow:
      inset 2px 0 0 var(--accent),
      inset 0 2px 0 var(--accent),
      inset 0 -2px 0 var(--accent);
  }
  tbody tr:focus-visible > :last-child {
    box-shadow:
      inset -2px 0 0 var(--accent),
      inset 0 2px 0 var(--accent),
      inset 0 -2px 0 var(--accent);
  }
  .row-head {
    font-weight: 500;
    color: var(--ink);
  }
  .missing {
    color: var(--ink-3);
  }

  .spacer td,
  .skeleton-row td {
    border-bottom: 0;
  }
  .spacer td {
    padding: 0;
  }
  .num :global(.skeleton) {
    margin-left: auto;
  }

  .expand-cell {
    padding: 0;
    text-align: center;
  }
  .expand {
    display: inline-grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-2);
    cursor: pointer;
  }
  .expand :global(svg) {
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .expand.open :global(svg) {
    transform: rotate(180deg);
  }

  @media (max-width: 767.98px) {
    th,
    td {
      padding: 0 8px;
    }
    .expand-cell {
      padding: 0;
    }
  }

  .expansion,
  .expansion:hover {
    background: var(--surface-2);
  }
  .expansion td {
    height: auto;
    padding: 8px 12px 16px;
    white-space: normal;
  }
  dl {
    display: grid;
    gap: var(--sp-1);
    margin: 0;
  }
  .pair {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    align-items: baseline;
  }
  dt {
    font-size: var(--fs-aux);
    font-weight: 500;
    color: var(--ink-2);
  }
  dd {
    margin: 0;
    text-align: end;
  }
  .detail.after-pairs {
    margin-top: var(--sp-1);
    padding-top: var(--sp-1);
    border-top: var(--line);
  }
</style>
