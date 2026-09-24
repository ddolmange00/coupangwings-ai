<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { TodayRow } from "$lib/api/contract/today";
  import { invalidateCache } from "$lib/api/today";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import { allClear, elapsed, stale, won } from "$lib/today/format";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import TweenedNumber from "$lib/ui/TweenedNumber.svelte";
  import type { PageProps } from "./$types";

  /**
   * S1 오늘 — 지금 사람이 처리할 일이 몇 건이고 어디서 처리하나(A-5 S1).
   * 한 패널 안 8행(건수 · 가장 오래된 건 · 이동 · 실패 사유) + 이번 달 목표 1줄 + 소싱 1줄. 첫 진입 요청 1회(#7).
   * 0 건 행도 지우지 않고 흐린 숫자로 둔다. 실패한 행은 건수 대신 사유.
   * 모션: 새로고침으로 건수·30일 매출이 바뀌면 200ms 에 새 값으로 흐르고 목표 막대도 따라간다(첫 화면은 바로 최종값).
   */
  let { data }: PageProps = $props();

  const ok = $derived(data.res.ok ? data.res : null);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("오늘", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  let refreshing = $state(false);
  let refreshFail = $state<string | null>(null);
  async function refresh() {
    refreshing = true;
    refreshFail = null;
    const r = await invalidateCache("home");
    if (!r.ok) refreshFail = r.reason;
    await invalidate("app:today");
    refreshing = false;
  }

  const count = (n: number) => n.toLocaleString("ko-KR");
  const rowHref = (r: TodayRow) => (r.spa ? `${resolve("/")}${r.href.replace(/^\//, "")}` : r.href);
  function openRow(r: TodayRow) {
    if (r.spa) void goto(rowHref(r));
    else window.location.assign(r.href);
  }
</script>

<div class="today">
  <div class="bar">
    {#if ok?.coupangFetchedAt}
      <p class="stamp">쿠팡 값 {formatAsOf(ok.coupangFetchedAt).text} 기준(저장해 둔 조회)</p>
    {:else if ok}
      <p class="stamp">방금 조회</p>
    {/if}
    <Button kind="secondary" icon="clock" busy={refreshing} busyLabel="새로 받는 중…" onclick={() => void refresh()}>새로고침</Button>
  </div>
  {#if refreshFail}<p class="bad" role="alert">캐시를 비우지 못했습니다 — {refreshFail}</p>{/if}

  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="오늘 할 일을 읽지 못했습니다" reason={data.res.reason} onretry={() => void refresh()} />
  {:else if ok}
    <section class="panel" aria-labelledby="todo-title">
      <div class="ph">
        <h2 id="todo-title">처리할 일</h2>
        <span class="sub">행을 누르면 그 화면으로 이동합니다</span>
      </div>
      {#if ok.vendorMissing}
        <p class="vendor">
          <Icon name="plug" size={16} />{ok.vendorMissing}
          {#if owner}<a href="{resolve('/settings')}?tab=keys">설정</a>{:else}<span class="sub">— 대표님께 설정을 부탁하십시오</span>{/if}
        </p>
      {/if}
      <ul class="rows" role="list">
        <li class="head" aria-hidden="true"><span>대기열</span><span>가장 오래된 건</span><span class="r">건수</span></li>
        {#each ok.rows as r (r.id)}
          <li>
            <a class="row" class:zero={r.count === 0} class:failed={r.reason !== null} href={rowHref(r)} data-sveltekit-reload={r.spa ? undefined : true} onclick={(e) => { e.preventDefault(); openRow(r); }}>
              <span class="what">
                <span class="label">{r.label}</span>
                {#if r.reason}<span class="reason">{r.reason}</span>{:else}<span class="note">{r.note}</span>{/if}
              </span>
              <span class="age" class:old={stale(r.oldestAt)}>{r.reason ? "—" : elapsed(r.oldestAt)}</span>
              <span class="n num"><TweenedNumber value={r.count} format={count} /></span>
              <Icon name={r.spa ? "chevron-right" : "outbound"} size={16} />
            </a>
          </li>
        {/each}
      </ul>
      {#if allClear(ok.rows)}
        <p class="clear">처리할 일이 없습니다 · 마지막 확인 {formatAsOf(ok.asOf).text}</p>
      {/if}
    </section>

    <div class="pair">
      <section class="block" aria-labelledby="goal-title">
        <h2 id="goal-title">이번 달 목표</h2>
        <p class="money"><span class="lbl">최근 30일 매출</span><span class="key num"><TweenedNumber value={ok.goal.sales} format={won} /></span></p>
        {#if ok.goal.reason}<p class="bad">정산 조회 실패 — {ok.goal.reason}</p>{/if}
        <dl class="facts">
          <div><dt>목표</dt><dd class="num">{won(ok.goal.target)}{ok.goal.isSet ? "" : " (기본값)"}</dd></div>
          <div><dt>남은 거리</dt><dd class="num">{won(ok.goal.gap)}</dd></div>
          <div><dt>남은 일수</dt><dd class="num">{ok.goal.daysLeft}일</dd></div>
        </dl>
        {#if ok.goal.sales !== null && ok.goal.target > 0}
          <span class="meter" aria-hidden="true"><span style:transform="scaleX({Math.min(1, Math.max(0, ok.goal.sales / ok.goal.target))})"></span></span>
        {/if}
        <p class="sub">출처 {ok.goal.source}{owner ? " · 목표 바꾸기는 설정" : ""}</p>
      </section>

      <section class="block" aria-labelledby="src-title">
        <h2 id="src-title">소싱</h2>
        <dl class="facts">
          <div><dt>마지막 수집</dt><dd>{ok.sourcing.lastScoredAt ? formatAsOf(ok.sourcing.lastScoredAt).text : "—"}</dd></div>
          <div><dt>통과 키워드</dt><dd class="num">{ok.sourcing.passed === null ? "—" : `${ok.sourcing.passed.toLocaleString("ko-KR")}개`}</dd></div>
          <div><dt>마진+ 같은 상품 SKU</dt><dd class="num">{ok.sourcing.profitableSkus === null ? "—" : `${ok.sourcing.profitableSkus.toLocaleString("ko-KR")}개`}</dd></div>
        </dl>
        {#if ok.sourcing.reason}<p class="sub">{ok.sourcing.reason}</p>{/if}
        <p class="links">
          <a href={resolve("/sourcing")}>소싱 탐색 열기</a> · <a href={resolve("/review")}>검수 큐</a>
        </p>
      </section>
    </div>
  {/if}
</div>

<style>
  .today {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    max-width: 1080px;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }
  .stamp {
    margin: 0;
    color: var(--ink-3);
    font-size: 13px;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .ph {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
    margin-bottom: var(--sp-1);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-section);
    font-weight: 600;
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .vendor {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    flex-wrap: wrap;
    margin: 0 0 var(--sp-1);
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .rows {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .head,
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 120px 72px 20px;
    gap: var(--sp-2);
    align-items: center;
    padding: 0 12px;
  }
  .head {
    min-height: 32px;
    background: var(--head);
    border-bottom: 1px solid var(--ink);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .head .r {
    grid-column: 3;
    text-align: right;
  }
  .row {
    min-height: 56px;
    border-bottom: var(--line);
    color: var(--ink);
    text-decoration: none;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .row:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .row:hover .label {
    font-weight: 700;
  }
  .row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .what {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .label {
    font-size: var(--fs-table);
    font-weight: 500;
  }
  .note,
  .reason {
    font-size: var(--fs-aux);
    color: var(--ink-3);
  }
  .reason {
    color: var(--danger);
    word-break: break-all;
  }
  .age {
    color: var(--ink-2);
    font-size: 13px;
  }
  .age.old {
    color: var(--warn);
    font-weight: 600;
  }
  .n {
    text-align: right;
    font-size: 18px;
    font-weight: 700;
  }
  .zero .n {
    color: var(--ink-3);
    font-weight: 400;
  }
  .failed .n {
    color: var(--ink-3);
  }
  .row :global(svg) {
    color: var(--ink-3);
  }
  .clear {
    margin: var(--sp-1) 0 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-3);
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-2);
    border-top: var(--line);
  }
  .money {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
    margin: 0;
  }
  .lbl {
    color: var(--ink-2);
    font-size: 13px;
  }
  /* 역할 "핵심 숫자": 화면당 1곳 — 최근 30일 매출 */
  .key {
    font-size: 22px;
    font-weight: 700;
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-3);
    margin: 0;
    font-size: 13px;
  }
  .facts div {
    display: flex;
    gap: 6px;
  }
  .facts dt {
    color: var(--ink-3);
  }
  .facts dd {
    margin: 0;
    font-weight: 600;
  }
  .meter {
    display: block;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--rule);
    overflow: hidden;
  }
  /* 막대 길이는 transform 으로 — 값이 바뀔 때만 200ms 에 따라간다(처음 그릴 때는 전환 없이 제 길이) */
  .meter span {
    display: block;
    height: 100%;
    background: var(--ink);
    transform-origin: left center;
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .links {
    margin: 0;
    font-size: 13px;
  }
  @media (max-width: 767.98px) {
    .head,
    .row {
      grid-template-columns: minmax(0, 1fr) 76px 48px 16px;
      gap: var(--sp-1);
      padding: 0 4px;
    }
    .pair {
      grid-template-columns: minmax(0, 1fr);
    }
    .bar {
      justify-content: space-between;
    }
  }
</style>
