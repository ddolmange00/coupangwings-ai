<script lang="ts">
  import { PROXY_STAGE_LABEL, type ProxyStage, type ProxyTasksRes } from "../api/contract/operations";
  import type { CallFail } from "../api/client";
  import EmptyState from "../ui/EmptyState.svelte";
  import FilterChip from "../ui/FilterChip.svelte";
  import ProxyTaskItem from "./ProxyTaskItem.svelte";
  import { splitCustomsWarnings } from "./modes";

  /**
   * 해외 구매 할 일 보드 — 송장 대기(상품준비중) 구매대행 주문을 단계별로.
   * 기본은 "진행 중"(구매 전·구매함·배대지 도착) — 발송·취소는 칩을 눌러 본다. 단계마다 묶음 머리(건수)를 둔다.
   */
  let { res, ondone, onretry }: { res: ProxyTasksRes | CallFail; ondone: (text: string) => Promise<void>; onretry: () => void } = $props();

  type Filter = "open" | ProxyStage;
  let filter = $state<Filter>("open");
  const OPEN: readonly ProxyStage[] = ["todo", "bought", "warehouse"];
  const ok = $derived(res.ok ? res : null);
  const shown = $derived(ok ? ok.rows.filter((r) => (filter === "open" ? OPEN.includes(r.stage) : r.stage === filter)) : []);
  const groups = $derived(
    (filter === "open" ? OPEN : [filter]).map((s) => ({ stage: s, rows: shown.filter((r) => r.stage === s) })).filter((g) => g.rows.length > 0),
  );
  const late = $derived(ok ? ok.rows.filter((r) => r.due === "over").length : 0);
  const soon = $derived(ok ? ok.rows.filter((r) => r.due === "soon").length : 0);
  const openCount = $derived(ok ? OPEN.reduce((n, s) => n + ok.counts[s], 0) : 0);
  // 늘 붙는 통관 안내(우편번호 대조 불가)는 행마다 되풀이하지 않고 보드에 한 번
  const customsNotes = $derived(ok ? [...new Set(ok.rows.flatMap((r) => splitCustomsWarnings(r.warnings).notes))] : []);
  const spent = $derived(ok ? ok.rows.reduce((n, r) => n + (r.stage !== "canceled" ? (r.paidKrw ?? 0) : 0), 0) : 0);
</script>

{#if !res.ok}
  <EmptyState kind="fetch-failed" title="해외 구매 할 일을 읽지 못했습니다" reason={res.reason} {onretry} />
{:else if ok}
  <div class="board">
    <p class="lede">
      {#if openCount === 0}
        지금 해외에서 살 주문이 없습니다.
      {:else}
        해외에서 처리할 주문 <b class="num">{openCount}건</b>
        {#if late}· <span class="danger">기한 지남 <b class="num">{late}</b></span>{/if}
        {#if soon}· <span class="warn">임박 <b class="num">{soon}</b></span>{/if}
        {#if spent > 0}· <span class="aux">적어 둔 실결제 {spent.toLocaleString("ko-KR")}원</span>{/if}
      {/if}
    </p>
    <div class="chips" role="group" aria-label="단계로 거르기">
      <FilterChip label="진행 중" on={filter === "open"} count={openCount} onchange={() => (filter = "open")} />
      {#each ["todo", "bought", "warehouse", "shipped", "canceled"] as const as s (s)}
        <FilterChip label={PROXY_STAGE_LABEL[s]} on={filter === s} count={ok.counts[s]} onchange={(on) => (filter = on ? s : "open")} />
      {/each}
    </div>
    {#each customsNotes as n (n)}<p class="note">{n}</p>{/each}
    {#if ok.reason}<p class="bad" role="alert">{ok.reason}</p>{/if}
    {#each ok.skipped as s (s)}<p class="bad">{s}</p>{/each}

    {#if ok.rows.length === 0 && !ok.reason}
      <EmptyState
        kind="first-use"
        title="송장을 기다리는 구매대행 주문이 없습니다"
        body="해외 구매대행으로 등록한 상품(판매자 상품코드 OVS-P-…)에 주문이 들어와 상품준비중이 되면 여기에 할 일로 뜹니다. 결제완료 주문은 '결제완료 승인' 탭에서 먼저 승인하십시오."
      />
    {:else if groups.length === 0}
      <EmptyState kind="filter-zero" title="이 단계에 있는 주문이 없습니다" onclear={() => (filter = "open")} clearLabel="진행 중 보기" />
    {:else}
      {#each groups as g (g.stage)}
        <section class="group" aria-labelledby="stage-{g.stage}">
          <h3 id="stage-{g.stage}">{PROXY_STAGE_LABEL[g.stage]} <span class="num">{g.rows.length}</span></h3>
          <ul class="list">
            {#each g.rows as r (r.key)}<ProxyTaskItem row={r} {ondone} />{/each}
          </ul>
        </section>
      {/each}
    {/if}
  </div>
{/if}

<style>
  .board {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .lede {
    margin: 0;
    font-size: var(--fs-body);
  }
  .lede b {
    font-weight: 700;
  }
  .danger {
    color: var(--danger);
  }
  .warn {
    color: var(--warn);
  }
  .aux {
    color: var(--ink-3);
    font-size: var(--fs-table);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .note {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
    max-width: 90ch;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .group h3 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 0 0 4px;
    font-size: var(--fs-section);
    font-weight: 600;
  }
  .group h3 .num {
    color: var(--ink-3);
    font-size: var(--fs-table);
    font-weight: 500;
  }
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  @media (max-width: 767.98px) {
    .chips {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .chips > :global(*) {
      flex: none;
    }
  }
</style>
