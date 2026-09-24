<script lang="ts">
  import type { Snippet } from "svelte";
  import type { KeywordRow } from "../api/contract/keywords";
  import DataTable from "../ui/DataTable.svelte";
  import type { Column } from "../ui/dataTable";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import { categoryCell, laneTitle } from "./format";

  /**
   * 공용 키워드 표 8열(A-4 규칙 1) — 추천·★·카테고리·검색 네 범위가 이 표 하나를 쓴다.
   * 키워드 · 상위›중위(출처 툴팁) · 월 검색 · 클릭단가 3위(수익성 증거) · 공급 후보 · 근거 % · 점수·등급 · 판정·사유.
   * 🔴 매입가·판매가·마진 열은 없다(S2 안 들어가는 기능). 행 모양은 서버가 만든 그대로(A-4 ①).
   */
  let {
    rows,
    label,
    selectedKey = null,
    onopen,
    empty,
    maxHeight,
    foldBelow = 720,
  }: {
    rows: readonly KeywordRow[];
    label: string;
    selectedKey?: string | null;
    onopen: (row: KeywordRow) => void;
    empty?: Snippet;
    maxHeight?: string;
    foldBelow?: number;
  } = $props();

  let table = $state<DataTable<KeywordRow> | null>(null);
  export function focusActive() {
    table?.focusActive();
  }

  const noScore = (r: KeywordRow) => (r.lane === "제외" ? "제외된 키워드는 채점 값을 싣지 않습니다" : "채점 전입니다 — 수집 끝 채점 뒤에 채워집니다");

  const columns: Column<KeywordRow>[] = [
    { id: "keyword", header: "키워드", value: (r) => r.keyword, rowHeader: true, core: true, cell: kwCell, width: "18%" },
    { id: "cat", header: "상위 › 중위", value: (r) => categoryCell(r).text, cell: catCell, missing: () => "쿠팡 판정·수집 계보 모두 없음" },
    { id: "qc", header: "월 검색", value: (r) => r.monthlyQc, numeric: true, core: true, width: "96px", missing: () => "검색량 미확인" },
    { id: "bid3", header: "클릭단가 3위", value: (r) => r.bid3, numeric: true, unit: "원", width: "116px", missing: () => "입찰가 미확인 — 광고 클릭이 없거나 아직 받지 않음" },
    { id: "supply", header: "공급 후보", value: (r) => r.supplyCount, numeric: true, width: "96px", missing: () => "도매 매물 미확인(0 이 아님)" },
    { id: "coverage", header: "근거", value: (r) => (r.coverage === null ? null : Math.round(r.coverage * 100)), numeric: true, unit: "%", width: "76px", missing: noScore },
    { id: "score", header: "점수·등급", value: (r) => r.score, numeric: true, cell: scoreCell, width: "104px", missing: noScore },
    { id: "lane", header: "판정", value: (r) => r.lane ?? "분류 대기", core: true, cell: laneCell, width: "112px" },
  ];
</script>

{#snippet kwCell(r: KeywordRow)}
  <span class="kw">
    {#if r.watch === "starred"}<span class="star" title="★ 확정한 키워드" aria-label="★ 확정">★</span>{/if}
    <span class="t">{r.keyword}</span>
    {#if r.watch === "excluded"}<span class="hid">숨김</span>{/if}
  </span>
{/snippet}

{#snippet catCell(r: KeywordRow)}
  {@const c = categoryCell(r)}
  <span class="cat" title={c.title}>{c.text ?? "—"}</span>
{/snippet}

{#snippet scoreCell(r: KeywordRow)}
  {#if r.score === null}
    <span class="none" title={noScore(r)}>—</span>
  {:else}
    <span class="num">{Math.round(r.score)}</span>{#if r.grade}&nbsp;<span class="grade">· {r.grade}</span>{/if}
  {/if}
{/snippet}

{#snippet laneCell(r: KeywordRow)}
  <span title={laneTitle(r)}>
    {#if r.lane}<VerdictBadge verdict={r.lane} />{:else}<span class="wait">분류 대기</span>{/if}
  </span>
{/snippet}

<DataTable
  bind:this={table}
  {rows}
  {columns}
  key={(r) => r.keyword}
  {label}
  {selectedKey}
  {onopen}
  {empty}
  {maxHeight}
  {foldBelow}
  minWidth="860px"
/>

<style>
  .kw {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    min-width: 0;
  }
  .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .star {
    color: var(--ink);
  }
  .hid {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .cat {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-2);
  }
  .grade {
    color: var(--ink-2);
  }
  .none,
  .wait {
    color: var(--ink-3);
  }
</style>
