<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { SourcingMode } from "$lib/api/contract/operations";
  import { invalidateCache } from "$lib/api/today";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import { MODE_ALERT, MODE_PLACE, MODE_TODO, buildTasks, modeCells, modeHref, sortTasks, type HomeTask, type SummaryState } from "$lib/today/board";
  import { elapsed, stale, won } from "$lib/today/format";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Funnel from "$lib/today/Funnel.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import type { IconName } from "$lib/ui/icons";
  import Skeleton from "$lib/ui/Skeleton.svelte";
  import TweenedNumber from "$lib/ui/TweenedNumber.svelte";
  import { flip } from "svelte/animate";
  import { DUR, easeOut, ms } from "$lib/ui/motion";
  import type { PageProps } from "./$types";

  /**
   * S1 오늘(2026-10-10 개편) — "지금 무엇을 어디서 처리하나"를 방식(국내 위탁 · 해외 구매대행 · 해외 사입)까지 나눠 한 화면에.
   *   넓은 화면: 방식별 운영 줄(세 방식 나란히 — 할 일 · 경고 · 올린 상품 · 30일 주문·매출, 이름 → 그 방식의 일하는 곳)
   *             + 판매 퍼널 띠(키워드 → 후보 → 초안 → 등록 준비 → 쿠팡 등록 → 판매 · 단계마다 머문 수 · 넘어온 비율 · 막힘 칩 — $lib/today/Funnel.svelte)
   *             + 지금 할 일 목록(오늘 8행 + 방식 할 일, 급한 순서, 0건은 아래에 흐리게) | 이번 달 목표 · 소싱.
   *   좁은 화면: 지금 할 일 카드(처리할 일만, 급한 것 맨 위 · 0건은 한 줄로) → 방식 3칸(누르면 그 방식으로) → 판매 퍼널 세로 단계표 → 목표 · 소싱.
   * 요청: 오늘(#7) 1회 → 방식별 요약 1회 + 판매 퍼널 1회(+page.ts — 퍼널은 저장분만, 쿠팡 호출 없음). 요약이 오기 전 방식 칸은 자리 막대, 실패면 "모름" + 사유 한 줄.
   * 모션: 새로고침으로 건수·매출이 바뀌면 200ms 에 새 값으로 흐르고, 할 일 순서가 바뀌면 행이 200ms 에 새 자리로 미끄러진다.
   */
  let { data }: PageProps = $props();

  const ok = $derived(data.res.ok ? data.res : null);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("오늘", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  // 방식별 요약 — 새로고침 중에는 앞 값을 둔 채 새 값이 오면 바꾼다(빈 칸으로 깜박이지 않게)
  let summary = $state<SummaryState>(null);
  $effect(() => {
    const p = data.summary;
    let live = true;
    void p.then((r) => {
      if (live) summary = r.ok ? r : { ok: false, reason: r.reason };
    });
    return () => {
      live = false;
    };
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

  const cells = $derived(modeCells(summary));
  const tasks = $derived(ok ? sortTasks(buildTasks(ok.rows, summary)) : { active: [], zero: [] });
  const summaryFail = $derived(summary !== null && !summary.ok ? summary.reason : null);
  /** 30일 주문·매출의 기준(운영 원장 적재 시각) — 방식마다 다르면 가장 오래된 것 */
  const ordersAsOf = $derived(
    summary?.ok
      ? (summary.modes
          .map((m) => m.ordersAsOf ?? null)
          .filter((x): x is string => x !== null)
          .sort()[0] ?? null)
      : null,
  );

  const MODE_ICON: Record<SourcingMode, IconName> = { domestic: "truck", overseas_proxy: "globe", overseas_stock: "stock" };
  const count = (n: number) => n.toLocaleString("ko-KR");
  const n = (v: number | null, unit: string) => (v === null ? "모름" : `${v.toLocaleString("ko-KR")}${unit}`);
  /** 앱 안 경로(base 제외, query 포함) → 주소. 옛 화면이면 그대로 */
  const to = (href: string, spa = true) => (spa ? `${resolve("/")}${href.replace(/^\//, "")}` : href);
  const ageOf = (t: HomeTask) => (t.reason || t.loading ? "—" : elapsed(t.oldestAt));
</script>

{#snippet countOf(t: HomeTask, big = false)}
  {#if t.loading}
    <Skeleton width={big ? "40px" : "28px"} height={big ? "28px" : "18px"} />
  {:else if t.reason}
    <span class="unk">모름</span>
  {:else}
    <TweenedNumber value={t.count} format={count} />
  {/if}
{/snippet}

{#snippet taskRow(t: HomeTask)}
  <a class="row" class:zero={!t.loading && !t.reason && t.count === 0} class:failed={t.reason !== null} class:warn={t.warn && (t.count ?? 0) > 0} href={to(t.href, t.spa)} data-sveltekit-reload={t.spa ? undefined : true} title={!t.loading && !t.reason && t.count === 0 ? t.note : undefined}>
    <span class="what">
      <span class="label">{t.label}{#if t.mode}<span class="mtag">{cells.find((c) => c.mode === t.mode)?.label}</span>{/if}</span>
      {#if t.reason}<span class="reason">{t.reason}</span>{:else}<span class="note">{t.note}</span>{/if}
    </span>
    <span class="age" class:old={stale(t.oldestAt)}>{ageOf(t)}</span>
    <span class="n num">{@render countOf(t)}</span>
    <Icon name={t.spa ? "chevron-right" : "outbound"} size={16} />
  </a>
{/snippet}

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
    {#if ok.vendorMissing}
      <p class="vendor">
        <Icon name="plug" size={16} />{ok.vendorMissing}
        {#if owner}<a href="{resolve('/settings')}?tab=keys">설정</a>{:else}<span class="sub">— 대표님께 설정을 부탁하십시오</span>{/if}
      </p>
    {/if}

    <!-- 방식별 운영 — 세 방식이 같은 칸(할 일 · 경고 · 상품 · 30일 주문 · 매출)을 같은 줄에 맞춰 견준다 -->
    <section class="modes" aria-labelledby="modes-title">
      <div class="ph">
        <h2 id="modes-title">방식별 운영</h2>
        <span class="sub">
          {#if summary?.ok}{formatAsOf(summary.asOf).text} 기준{#if ordersAsOf} · 30일 주문·매출은 주문 장부 {formatAsOf(ordersAsOf).text} 적재분{/if}{:else}최근 30일{/if} · 방식 이름을 누르면 그 방식의 일하는 곳으로
        </span>
      </div>
      {#if summaryFail}<p class="bad" role="status">방식별 요약을 읽지 못했습니다 — {summaryFail}</p>{/if}
      <ul class="mgrid" role="list">
        {#each cells as c (c.mode)}
          <li class="mcol" aria-busy={c.loading}>
            <a class="mhead" href={to(modeHref(c.mode))}>
              <Icon name={MODE_ICON[c.mode]} size={18} />
              <span class="mname">{c.label}</span>
              <span class="go">{MODE_PLACE[c.mode].label}<Icon name="chevron-right" size={16} /></span>
            </a>
            <p class="todo">
              {#if c.loading}<Skeleton width="44px" height="30px" />{:else}<span class="tn num" class:dim={c.todo === 0} class:unk={c.todo === null}>{c.todo === null ? "모름" : count(c.todo)}</span>{/if}
              <span class="tl">{MODE_TODO[c.mode]}</span>
            </p>
            <p class="malert" class:on={(c.alerts ?? 0) > 0}>
              {#if c.loading}<Skeleton width="120px" height="14px" />
              {:else if c.alerts === null}<span class="unk">{MODE_ALERT[c.mode]} 모름</span>
              {:else if c.alerts > 0}<Icon name="alert" size={14} /><span><span class="al-long">{MODE_ALERT[c.mode]}</span><span class="al-short">경고</span> <b class="num">{count(c.alerts)}</b>건</span>
              {:else}{MODE_ALERT[c.mode]} 없음{/if}
            </p>
            <dl class="mfacts">
              <div class="f-listed"><dt>올린 상품</dt><dd class="num">{#if c.loading}<Skeleton width="36px" />{:else if summary?.ok}<a href="{resolve('/products')}?mode={c.mode}">{count(c.listed)}개</a>{:else}모름{/if}</dd></div>
              <div class="f-orders"><dt>30일 주문</dt><dd class="num">{#if c.loading}<Skeleton width="36px" />{:else}{n(c.orders30d, "건")}{/if}</dd></div>
              <div class="f-sales"><dt>30일 매출</dt><dd class="num">{#if c.loading}<Skeleton width="72px" />{:else}{c.sales30d === null ? "모름" : won(c.sales30d)}{/if}</dd></div>
            </dl>
            {#if c.reason && summary?.ok}<p class="mreason">{c.reason}</p>{/if}
          </li>
        {/each}
      </ul>
    </section>

    <div class="funnel-slot"><Funnel promise={data.funnel} /></div>

    <div class="board">
      <section class="tasks" aria-labelledby="todo-title">
        <div class="ph">
          <h2 id="todo-title">지금 할 일</h2>
          <span class="sub">급한 순서 · 누르면 처리하는 화면으로</span>
        </div>

        <!-- 넓은 화면: 한 패널 안 목록(0건 행도 지우지 않고 아래에 흐리게) -->
        <ul class="rows wide" role="list">
          <li class="head" aria-hidden="true"><span>대기열</span><span>가장 오래된 건</span><span class="r">건수</span></li>
          {#each [...tasks.active, ...tasks.zero] as t (t.id)}
            <li animate:flip={{ duration: ms(DUR), easing: easeOut }} class:gap={tasks.active.length > 0 && t.id === tasks.zero[0]?.id}>{@render taskRow(t)}</li>
          {/each}
        </ul>

        <!-- 좁은 화면: 처리할 일만 카드로(맨 위 = 가장 급한 일), 0건은 이름만 한 줄 -->
        <ul class="cards narrow" role="list">
          {#each tasks.active as t, i (t.id)}
            <li animate:flip={{ duration: ms(DUR), easing: easeOut }}>
              <a class="card" class:first={i === 0 && !t.loading && !t.reason} class:failed={t.reason !== null} class:warn={t.warn && (t.count ?? 0) > 0} href={to(t.href, t.spa)} data-sveltekit-reload={t.spa ? undefined : true}>
                <span class="cn num">{@render countOf(t, true)}</span>
                <span class="what">
                  <span class="label">{t.label}</span>
                  {#if t.reason}<span class="reason">{t.reason}</span>
                  {:else}<span class="note">{#if t.mode}<span class="mtag">{cells.find((c) => c.mode === t.mode)?.label}</span>{/if}{t.oldestAt ? `가장 오래된 건 ${elapsed(t.oldestAt)}` : t.note}</span>{/if}
                </span>
                <Icon name={t.spa ? "chevron-right" : "outbound"} size={18} />
              </a>
            </li>
          {/each}
        </ul>
        {#if tasks.zero.length > 0}
          <p class="zeroline narrow"><span class="zl">0건</span>{tasks.zero.map((t) => t.label).join(" · ")}</p>
        {/if}

        {#if tasks.active.length === 0}
          <p class="clear">처리할 일이 없습니다 · 마지막 확인 {formatAsOf(ok.asOf).text}</p>
        {/if}
      </section>

      <aside class="side">
        <section class="block" aria-labelledby="goal-title">
          <h2 id="goal-title">이번 달 목표</h2>
          <p class="money"><span class="lbl">최근 30일 매출</span><span class="key num"><TweenedNumber value={ok.goal.sales} format={won} /></span></p>
          {#if ok.goal.reason}<p class="bad">정산 조회 실패 — {ok.goal.reason}</p>{/if}
          {#if ok.goal.sales !== null && ok.goal.target > 0}
            <span class="meter" aria-hidden="true"><span style:transform="scaleX({Math.min(1, Math.max(0, ok.goal.sales / ok.goal.target))})"></span></span>
          {/if}
          <dl class="facts">
            <div><dt>목표</dt><dd class="num">{won(ok.goal.target)}{ok.goal.isSet ? "" : " (기본값)"}</dd></div>
            <div><dt>남은 거리</dt><dd class="num">{won(ok.goal.gap)}</dd></div>
            <div><dt>남은 일수</dt><dd class="num">{ok.goal.daysLeft}일</dd></div>
          </dl>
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
      </aside>
    </div>
  {/if}
</div>

<style>
  .today {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    max-width: 1280px;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }
  .stamp {
    color: var(--ink-3);
    font-size: 13px;
  }
  .bad {
    color: var(--danger);
    font-size: 13px;
  }
  .ph {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px var(--sp-1);
    margin-bottom: var(--sp-1);
  }
  h2 {
    font-size: var(--fs-section);
    font-weight: 600;
    line-height: var(--lh-section);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .vendor {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    flex-wrap: wrap;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .unk {
    color: var(--ink-3);
    font-weight: 500;
  }

  /* ── 방식별 운영: 한 패널, 세 칸을 세로 괘선으로 나눈다(칸마다 상자를 따로 두지 않는다 — B-6) ── */
  /* 칸 안 줄(이름 · 할 일 · 경고 · 숫자 · 사유)을 세 칸이 같은 높이로 맞춘다(subgrid) — 이름이 두 줄로 접혀도 숫자 줄이 어긋나지 않게 */
  .mgrid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    grid-template-rows: repeat(5, auto);
    row-gap: var(--sp-1);
    margin: 0;
    padding: 0;
    list-style: none;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .mcol {
    position: relative;
    display: grid;
    grid-row: span 5;
    grid-template-rows: subgrid;
    align-content: start;
    min-width: 0;
    padding: 12px var(--sp-2) var(--sp-2);
  }
  .mcol + .mcol {
    border-left: var(--line);
  }
  .mhead {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 var(--sp-1);
    min-height: 40px;
    margin: 0 -8px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    color: var(--ink);
    text-decoration: none;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .mhead :global(svg) {
    color: var(--ink-2);
  }
  .mhead:hover {
    background: var(--hover);
  }
  .mname {
    font-size: 16px;
    font-weight: 600;
    white-space: nowrap;
  }
  .go {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
    color: var(--accent);
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
  }
  .go :global(svg) {
    color: var(--accent);
  }
  .mhead:hover .go {
    color: var(--accent-strong);
    font-weight: 700;
  }
  .todo {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
    min-height: 36px;
  }
  .tn {
    font-size: 28px;
    font-weight: 600;
    line-height: 1.2;
  }
  .tn.dim {
    color: var(--ink-3);
    font-weight: 400;
  }
  .tn.unk {
    font-size: 18px;
  }
  .tl {
    color: var(--ink-2);
    font-size: 13px;
  }
  .malert {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    min-height: 24px;
    color: var(--ink-3);
    font-size: 13px;
  }
  .malert.on {
    justify-self: start;
    padding: 1px 8px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-weight: 600;
  }
  .malert b {
    font-weight: 700;
  }
  .mfacts {
    display: grid;
    gap: 2px;
    margin: 0;
    padding-top: var(--sp-1);
    border-top: var(--line);
    font-size: 13px;
  }
  .mfacts div {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .mfacts dt {
    color: var(--ink-3);
  }
  .mfacts dd {
    margin: 0;
    font-weight: 500;
    text-align: right;
  }
  .mreason {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    word-break: break-all;
  }

  /* ── 할 일 + 옆 칸 ── */
  .board {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(260px, 320px);
    gap: var(--sp-3);
    align-items: start;
  }
  .rows,
  .cards {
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
  .row:focus-visible,
  .card:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .what {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .label {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px var(--sp-1);
    font-size: var(--fs-table);
    font-weight: 500;
  }
  .mtag {
    display: inline-block;
    padding: 0 6px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
    line-height: 18px;
    white-space: nowrap;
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
    display: flex;
    justify-content: flex-end;
    font-size: 18px;
    font-weight: 700;
  }
  .row.warn .n {
    color: var(--warn);
  }
  .zero .n,
  .zero .label {
    color: var(--ink-3);
    font-weight: 400;
  }
  /* 0건 행은 낮게(이름·건수만 — 설명은 행의 툴팁으로 남긴다) */
  .row.zero {
    min-height: 40px;
  }
  .row.zero .note {
    display: none;
  }
  /* 처리할 일과 0건 사이 — 한 칸 띄우고 굵은 괘선 대신 흐린 이름표 */
  li.gap {
    margin-top: var(--sp-1);
    border-top: var(--line);
  }
  .al-short {
    display: none;
  }
  .row :global(svg) {
    color: var(--ink-3);
  }
  .clear {
    margin-top: var(--sp-1);
    color: var(--ink-2);
    font-size: 13px;
  }

  .side {
    display: flex;
    flex-direction: column;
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
    flex-wrap: wrap;
    gap: var(--sp-1);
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
    font-size: 13px;
  }
  .narrow {
    display: none;
  }

  /* 넓은 화면 사이: 옆 칸을 아래로 */
  @media (max-width: 1099.98px) {
    .board {
      grid-template-columns: minmax(0, 1fr);
    }
    .side {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  /* ── 좁은 화면(<768px): 할 일 카드 → 방식 3칸 → 목표·소싱 ── */
  @media (max-width: 767.98px) {
    .today {
      gap: var(--sp-2);
    }
    .bar {
      justify-content: space-between;
      flex-wrap: nowrap;
      gap: var(--sp-1);
    }
    .stamp {
      min-width: 0;
      font-size: var(--fs-aux);
    }
    .board {
      display: contents;
    }
    .tasks {
      order: 1;
    }
    .modes {
      order: 2;
    }
    .funnel-slot {
      order: 2;
    }
    .side {
      order: 3;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--sp-2);
    }
    .wide {
      display: none;
    }
    .narrow {
      display: block;
    }
    .cards {
      display: flex;
      flex-direction: column;
      gap: var(--sp-1);
    }
    .card {
      display: grid;
      grid-template-columns: 56px minmax(0, 1fr) 18px;
      align-items: center;
      gap: 12px;
      min-height: 64px;
      padding: 10px 12px;
      border: var(--line);
      border-radius: var(--radius-md);
      color: var(--ink);
      text-decoration: none;
      -webkit-tap-highlight-color: transparent;
      transition:
        background-color var(--dur-hover) var(--ease-out-quart),
        transform var(--dur-press) var(--ease-out-quart);
    }
    .card:active {
      transform: scale(0.98);
      background: var(--hover);
    }
    .card :global(svg) {
      color: var(--ink-3);
    }
    .cn {
      display: flex;
      justify-content: center;
      font-size: 24px;
      font-weight: 700;
      line-height: 1.2;
    }
    .card .label {
      font-size: 15px;
      font-weight: 600;
    }
    .card .note {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px 6px;
    }
    /* 가장 급한 일 하나 — 역할 "위치" 틴트로 첫눈에 */
    .card.first {
      border-color: var(--accent-line);
      background: var(--accent-tint);
    }
    .card.first .cn {
      color: var(--accent-strong);
    }
    .card.warn .cn {
      color: var(--warn);
    }
    .card.failed .cn {
      font-size: 15px;
    }
    .zeroline {
      margin-top: var(--sp-1);
      color: var(--ink-3);
      font-size: 13px;
    }
    .zl {
      margin-right: 6px;
      padding: 0 6px;
      border: var(--line);
      border-radius: var(--radius-sm);
      font-size: var(--fs-aux);
      font-weight: 600;
    }

    /* 방식 3칸 — 이름 · 할 일 숫자 · 30일 매출만. 칸 전체가 그 방식으로 가는 링크 */
    .mgrid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .mgrid {
      row-gap: 2px;
    }
    .mcol {
      padding: 10px;
    }
    .mhead {
      position: static;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      min-height: 0;
      margin: 0;
      padding: 0;
    }
    .mhead::after {
      content: "";
      position: absolute;
      inset: 0;
    }
    .mhead:active::after {
      background: var(--hover);
      opacity: 0.5;
    }
    .mname {
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
    }
    .go,
    .malert:not(.on),
    .mfacts .f-listed,
    .mfacts .f-orders,
    .mfacts dt,
    .mreason {
      display: none;
    }
    .malert.on {
      padding: 0 4px;
      font-size: var(--fs-aux);
    }
    .malert.on :global(svg) {
      display: none;
    }
    .al-long {
      display: none;
    }
    .al-short {
      display: inline;
    }
    .todo {
      flex-direction: column;
      gap: 0;
      min-height: 0;
    }
    .tn {
      font-size: 22px;
    }
    .tl {
      font-size: var(--fs-aux);
    }
    .mfacts {
      padding-top: 4px;
      font-size: var(--fs-aux);
    }
    .mfacts dd {
      text-align: left;
    }
  }
</style>
