<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { slide } from "svelte/transition";
  import type { StockRow } from "$lib/api/contract/operations";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import StockDetail from "$lib/stock/StockDetail.svelte";
  import { STATUS_LABEL, daysText, filterRows, salesText, summarize, won, type StockFilter } from "$lib/stock/stock";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { DUR, easeOut, ms } from "$lib/ui/motion";
  import type { PageProps } from "./$types";

  /**
   * S15 사입 재고 `/stock` — 이 화면의 질문: "미리 들여온 물건이 얼마나 남았고, 언제 다시 시켜야 하나?"
   *   [읽] 상품별 재고 · 오는 중 · 하루 판매 · 버틸 날 · 묶인 돈 · 상태(없음·부족·충분·모름)
   *   [쓰] 해외 발주 · 입고(발주 받기) · 조정 · 다시 주문 기준 — 전부 이 앱 장부(sourcing.db)만 바꾼다(쿠팡 쓰기 아님)
   *   안 들어가는 것: 출고 입력(송장 등록이 자동으로 적는다 → S11 해외 사입) · 원가 장부(S10) · 판매 집계(S12)
   * 재고 = 입고 + 조정 − 출고. 쿠팡 주문 기록은 하루 판매와 "앱 밖 출고" 대조에만 쓴다(서버 lib/operations.ts).
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  $effect(() => {
    setPage("사입 재고", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const FILTERS: readonly { id: StockFilter; label: string }[] = [
    { id: "all", label: "전체" },
    { id: "out", label: "없음" },
    { id: "low", label: "부족" },
    { id: "unknown", label: "모름" },
    { id: "ok", label: "충분" },
  ];
  const filter = $derived<StockFilter>(FILTERS.find((f) => f.id === data.filter)?.id ?? "all");
  const rows = $derived(ok ? filterRows(ok.rows, filter) : []);
  const sum = $derived(ok ? summarize(ok.rows) : null);
  const setFilter = (f: StockFilter) => void goto(f === "all" ? resolve("/stock") : `${resolve("/stock")}?filter=${f}`, { noScroll: true, keepFocus: true, replaceState: true });

  let openSku = $state<string | null>(null);
  let done = $state<string | null>(null);
  async function ondone(text: string) {
    done = text;
    await invalidate("app:stock");
  }
  let refreshing = $state(false);
  async function refresh() {
    refreshing = true;
    await invalidate("app:stock");
    refreshing = false;
  }
  const onHandText = (r: StockRow) => (r.onHand === null ? "모름" : `${r.onHand.toLocaleString("ko-KR")}개`);
</script>

<div class="stock">
  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="사입 재고를 읽지 못했습니다" reason={data.res.reason} onretry={() => void refresh()} />
  {:else if ok && sum && ok.rows.length === 0}
    <section class="intro" aria-labelledby="intro-t">
      <EmptyState
        kind="first-use"
        title="사입 상품이 아직 없습니다"
        body="해외에서 미리 사서 국내에 쌓아 두고 파는 상품이 여기에 모입니다. 검수·등록 화면에서 매입 방식을 '해외 사입'으로 골라 쿠팡에 올리면 이 목록에 자동으로 생깁니다."
      >
        {#snippet action()}
          <Button kind="primary" href={resolve("/review")}>검수·등록 열기</Button>
        {/snippet}
      </EmptyState>
      <h2 id="intro-t">사입 재고는 이렇게 돕니다</h2>
      <ol class="flow">
        <li><b><span class="n">1</span>해외 발주</b><span>판매처에 주문하면 '해외 발주'로 적습니다. 재고는 그대로, '오는 중'에 잡힙니다.</span></li>
        <li><b><span class="n">2</span>입고</b><span>물건이 창고에 들어오면 그 발주를 '입고'로 받습니다. 개당 원가(관부가세·운송 포함)를 적으면 묶인 돈이 계산됩니다.</span></li>
        <li><b><span class="n">3</span>출고는 자동</b><span>주문·발주 화면 해외 사입에서 송장을 올리면 주문 수량 × 묶음 개수만큼 재고에서 빠집니다. 앱 밖에서 보냈으면 '조정'으로 뺍니다.</span></li>
      </ol>
      {#if ok.reason}<p class="reason">{ok.reason}</p>{/if}
    </section>
  {:else if ok && sum}
    <header class="sum">
      <p class="line">
        사입 상품 <b class="num">{sum.skus}개</b> · 재고에 묶인 돈 <b class="num key">{won(sum.capital)}</b>
        {#if sum.capitalUnknown}<span class="aux">(원가 모르는 {sum.capitalUnknown}개 뺌)</span>{/if}
        {#if sum.inbound}· 오는 중 <b class="num">{sum.inbound.toLocaleString("ko-KR")}개</b>{/if}
      </p>
      <div class="bar">
        <Button kind="quiet" icon="orders" href="{resolve('/orders')}?mode=overseas_stock">출고할 주문</Button>
        <Button kind="secondary" icon="clock" busy={refreshing} busyLabel="새로 읽는 중…" onclick={() => void refresh()}>새로고침</Button>
      </div>
    </header>
    {#if ok.reason}<p class="reason">{ok.reason}</p>{/if}
    <div class="chips" role="group" aria-label="상태로 거르기">
      {#each FILTERS as f (f.id)}
        <FilterChip label={f.label} on={filter === f.id} count={f.id === "all" ? sum.skus : sum.counts[f.id]} onchange={(on) => setFilter(on ? f.id : "all")} />
      {/each}
    </div>
    {#if done}<p class="done" role="status">{done}</p>{/if}

    {#if rows.length === 0}
      <EmptyState kind="filter-zero" title="'{STATUS_LABEL[filter as StockRow['status']]}' 상태인 상품이 없습니다" onclear={() => setFilter("all")} clearLabel="전체 보기" />
    {:else}
      <div class="table" role="table" aria-label="사입 재고">
        <div class="hrow" role="row">
          <span role="columnheader">상품</span>
          <span role="columnheader">상태</span>
          <span role="columnheader" class="r">재고</span>
          <span role="columnheader" class="r">오는 중</span>
          <span role="columnheader" class="r">판매</span>
          <span role="columnheader" class="r">버틸 날</span>
          <span role="columnheader" class="r">다시 주문</span>
          <span role="columnheader" class="r">묶인 돈</span>
          <span role="columnheader"><span class="visually-hidden">기록</span></span>
        </div>
        {#each rows as r (r.vendorSku)}
          {@const open = openSku === r.vendorSku}
          <div class="srow {r.status}" class:open role="rowgroup">
            <div class="cells" role="row">
              <span class="c-name" role="cell">
                <b>{r.name}</b>
                <span class="sku mono">{r.vendorSku}</span>
                {#if r.coupangProductId}<a class="aux" href="{resolve('/products')}/{r.coupangProductId}">쿠팡 상품 {r.coupangProductId}</a>{:else}<span class="aux">등록 장부에 없음 — 재고 기록만 있음</span>{/if}
              </span>
              <span class="c-status" role="cell"><span class="badge {r.status}">{STATUS_LABEL[r.status]}</span></span>
              <span class="c-hand r" role="cell"><span class="lbl">재고</span><b class="num">{onHandText(r)}</b></span>
              <span class="c-in r" role="cell"><span class="lbl">오는 중</span><span class="num">{r.inbound ? `${r.inbound}개` : "—"}</span></span>
              <span class="c-sales r" role="cell"><span class="lbl">판매</span><span class="num">{salesText(r.dailySales)}</span></span>
              <span class="c-days r" role="cell"><span class="lbl">버틸 날</span><span class="num" class:danger={r.daysLeft !== null && r.daysLeft < 7}>{daysText(r)}</span></span>
              <span class="c-re r" role="cell"><span class="lbl">다시 주문</span><span class="num">{r.reorderAtSet ? `${r.reorderAt}개 이하` : "안 정함"}</span></span>
              <span class="c-cap r" role="cell"><span class="lbl">묶인 돈</span><span class="num">{won(r.capital)}</span></span>
              <span class="c-act" role="cell">
                <button type="button" class="expand" aria-expanded={open} aria-controls="d-{r.vendorSku}" onclick={() => (openSku = open ? null : r.vendorSku)}>
                  {open ? "접기" : "기록·이력"}<Icon name="chevron-down" size={16} />
                </button>
              </span>
            </div>
            {#if r.reason && !open}<p class="row-reason">{r.reason}</p>{/if}
            {#if open}
              <div id="d-{r.vendorSku}" class="d" transition:slide={{ duration: ms(DUR), easing: easeOut }}>
                <StockDetail row={r} lots={ok.lots} {ondone} />
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</div>

<style>
  .stock {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1280px;
  }
  .aux {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .reason {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .done {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--ok-tint);
    color: var(--ok);
    font-size: 13px;
  }

  /* 첫 사용 — 빈 상태 + 실제 순서(발주 → 입고 → 출고 자동) */
  .intro {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 760px;
  }
  .intro h2 {
    margin: var(--sp-1) 0 0;
    font-size: var(--fs-section);
    font-weight: 600;
  }
  .flow {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .flow li {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 12px;
    border-top: 2px solid var(--ink);
    font-size: var(--fs-table);
    color: var(--ink-2);
  }
  .flow b {
    color: var(--ink);
    font-weight: 600;
  }
  .n {
    margin-right: 6px;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }

  .sum {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
  }
  .line {
    margin: 0;
    font-size: var(--fs-body);
  }
  .line b {
    font-weight: 600;
  }
  .line .key {
    font-size: 20px;
    font-weight: 700;
  }
  .bar {
    display: flex;
    gap: var(--sp-1);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }

  /* 표 — 같은 비교 속성의 레코드(B-6). 펼친 행은 아래에 기록 칸 */
  .table {
    --cols: minmax(0, 2.6fr) 64px minmax(0, 0.8fr) minmax(0, 0.8fr) minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 0.9fr) minmax(0, 1.1fr) 112px;
  }
  .hrow,
  .cells {
    display: grid;
    grid-template-columns: var(--cols);
    align-items: center;
    gap: 0 12px;
    padding: 0 8px;
  }
  .hrow {
    min-height: 36px;
    border-bottom: 1px solid var(--ink);
    background: var(--head);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
    position: sticky;
    top: 0;
    z-index: var(--z-sticky);
  }
  .srow {
    border-bottom: var(--line);
  }
  .srow.open {
    border-bottom-color: transparent;
  }
  .cells {
    min-height: 56px;
    padding-top: 8px;
    padding-bottom: 8px;
    font-size: var(--fs-table);
  }
  .srow:hover .cells {
    background: var(--hover);
  }
  .srow.open .cells {
    outline: 2px solid var(--select-line);
    outline-offset: -2px;
    border-radius: var(--radius-sm);
  }
  .r {
    text-align: right;
  }
  .c-name {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .c-name b {
    font-weight: 600;
  }
  .sku {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    overflow-wrap: anywhere;
  }
  .lbl {
    display: none;
  }
  .c-hand b {
    font-size: var(--fs-body);
    font-weight: 700;
  }
  .danger {
    color: var(--danger);
    font-weight: 600;
  }
  .badge {
    display: inline-block;
    padding: 1px 8px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
    white-space: nowrap;
  }
  .badge.out {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .badge.low {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .badge.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .badge.unknown {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .expand {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: 100%;
    min-height: 36px;
    padding: 0 8px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--fs-aux);
    font-weight: 600;
    cursor: pointer;
  }
  .expand:hover {
    background: var(--hover);
  }
  .expand :global(svg) {
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .expand[aria-expanded="true"] :global(svg) {
    transform: rotate(180deg);
  }
  .row-reason {
    margin: -4px 0 0;
    padding: 0 8px 10px;
    color: var(--warn);
    font-size: 13px;
  }
  .d {
    padding: 8px 0 16px;
  }

  @media (max-width: 1099.98px) {
    .table {
      --cols: minmax(0, 2.2fr) 60px minmax(0, 0.8fr) minmax(0, 0.8fr) minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 1fr) 104px;
    }
    .hrow > :nth-child(7),
    .c-re {
      display: none;
    }
  }
  /* 폰 — 표 → 카드: 이름·상태 / 큰 재고 숫자 / 버틸 날·오는 중 / 펼치기 */
  @media (max-width: 767.98px) {
    .flow {
      grid-template-columns: minmax(0, 1fr);
    }
    .bar {
      width: 100%;
    }
    .bar > :global(*) {
      flex: 1;
    }
    .chips {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .chips > :global(*) {
      flex: none;
    }
    .hrow {
      display: none;
    }
    .srow {
      margin-bottom: 12px;
      border: var(--line);
      border-radius: var(--radius-lg);
      padding: 4px;
    }
    .srow.open {
      border-color: var(--select-line);
    }
    .srow.open .cells {
      outline: 0;
    }
    .srow:hover .cells {
      background: transparent;
    }
    .cells {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-areas:
        "name name"
        "status status"
        "hand in"
        "days sales"
        "cap re"
        "act act";
      gap: 10px 12px;
      padding: 12px;
    }
    .c-name {
      grid-area: name;
    }
    .c-status {
      grid-area: status;
    }
    .c-hand {
      grid-area: hand;
    }
    .c-in {
      grid-area: in;
    }
    .c-sales {
      grid-area: sales;
    }
    .c-days {
      grid-area: days;
    }
    .c-re {
      grid-area: re;
      display: flex;
    }
    .c-cap {
      grid-area: cap;
    }
    .c-act {
      grid-area: act;
    }
    .r {
      text-align: left;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .lbl {
      display: block;
      color: var(--ink-3);
      font-size: var(--fs-aux);
      font-weight: 500;
    }
    .c-hand b {
      font-size: 22px;
    }
    .expand {
      min-height: 48px;
      font-size: var(--fs-table);
    }
    .row-reason {
      padding: 0 12px 12px;
    }
    .d {
      padding: 0;
    }
  }
</style>
