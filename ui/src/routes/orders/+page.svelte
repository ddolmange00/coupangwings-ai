<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { slide } from "svelte/transition";
  import type { OrdersTab } from "$lib/api/contract/orders";
  import { actOnReturn, approveOrder } from "$lib/api/orders";
  import { invalidateCache } from "$lib/api/today";
  import InquiryItem from "$lib/orders/InquiryItem.svelte";
  import InvoiceItem from "$lib/orders/InvoiceItem.svelte";
  import { TABS } from "$lib/orders/labels";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
  import { DUR, easeOut, ms } from "$lib/ui/motion";
  import type { PageProps } from "./$types";

  /**
   * S11 주문·문의 — 오늘 손으로 처리할 주문·송장·문의·반품(A-5 S11). 4개 큐 한 화면 · 탭 라벨에 건수.
   * 🔴 모든 쓰기 = 인라인 2단 확인(브라우저 대화상자 0) · 처리자는 서버가 approvals.log 에 남긴다.
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("주문·문의", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  // 좁은 화면: 지금 탭이 가로 스크롤 밖이면 보이게
  let tabsEl = $state<HTMLElement | null>(null);
  $effect(() => {
    void data.tab;
    tabsEl?.querySelector<HTMLElement>("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const tabHref = (t: OrdersTab) => `${resolve("/orders")}${t === "approve" ? "" : `?tab=${t}`}`;
  const tabIndex = $derived(TABS.findIndex((t) => t.id === data.tab));
  const tab = $derived(TABS[tabIndex] ?? TABS[0]!);

  let done = $state<string | null>(null);
  async function ondone(text: string) {
    done = text;
    await invalidate("app:orders");
  }
  let refreshing = $state(false);
  async function refresh() {
    refreshing = true;
    await Promise.all([invalidateCache("orders"), invalidateCache("cs")]);
    await invalidate("app:orders");
    refreshing = false;
  }
  const won = (n: number | null) => (n === null ? "—" : `${Math.round(n).toLocaleString("ko-KR")}원`);
</script>

<div class="orders">
  <div class="top">
    <nav class="tabs" aria-label="주문·문의 구역" bind:this={tabsEl}>
      {#each TABS as t (t.id)}
        <a class="tab" class:on={t.id === data.tab} href={tabHref(t.id)} aria-current={t.id === data.tab ? "page" : undefined} data-sveltekit-noscroll>
          {t.label}
          {#if ok}<span class="cnt num">{ok.counts[t.id] === null ? "!" : ok.counts[t.id]}</span>{/if}
        </a>
      {/each}
      <span class="ind" style:--i={tabIndex} aria-hidden="true"></span>
    </nav>
    <div class="bar">
      {#if ok?.coupangFetchedAt}<span class="stamp">쿠팡 값 {formatAsOf(ok.coupangFetchedAt).text} 기준</span>{/if}
      <Button kind="secondary" icon="clock" busy={refreshing} busyLabel="새로 받는 중…" onclick={() => void refresh()}>새로고침</Button>
    </div>
  </div>
  {#if done}<p class="done" role="status">{done}</p>{/if}

  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="주문·문의를 읽지 못했습니다" reason={data.res.reason} onretry={() => void refresh()} />
  {:else if ok?.vendorMissing}
    {#if owner}
      <EmptyState kind="needs-setup" title="쿠팡 업체코드가 설정되지 않았습니다" body={ok.vendorMissing} href="{resolve('/settings')}?tab=keys" linkLabel="설정 열기" />
    {:else}
      <EmptyState kind="first-use" title="쿠팡 업체코드가 설정되지 않았습니다" body="대표님께 설정을 부탁하십시오." />
    {/if}
  {:else if ok}
    {@const q = ok[data.tab]}
    {#if q.reason}
      <EmptyState kind="fetch-failed" title="{tab.label} 목록을 읽지 못했습니다" reason={q.reason} onretry={() => void refresh()} />
    {:else if q.rows.length === 0}
      <EmptyState kind="first-use" title={tab.empty} />
    {:else if data.tab === "approve"}
      <ul class="list">
        {#each ok.approve.rows as r (r.shipmentBoxId)}
          <!-- 처리해서 목록에서 빠지는 행은 200ms 에 접히며 사라진다(아래 행이 한 번에 튀어 오르지 않게) -->
          <li class="row" out:slide={{ duration: ms(DUR), easing: easeOut }}>
            <div class="what">
              <b>{r.productName}</b>
              <span class="sub">×{r.qty} · {won(r.salesPrice)} · {r.ordererName ?? "주문자 —"}{r.orderedAt ? ` · ${formatAsOf(r.orderedAt).text}` : ""}</span>
            </div>
            <dl class="facts">
              <div><dt>내 상품</dt><dd>{#if r.productId}<a href="{resolve('/products')}/{r.productId}">{r.productStatus ?? "상태 모름"}</a>{:else}<span class="sub">목록에서 못 찾음</span>{/if}</dd></div>
              <div><dt>예상 수익</dt><dd>
                {#if r.margin === null}
                  <span class="sub">계산 불가 — 원가 미입력{#if r.productId} → <a href="{resolve('/products')}/{r.productId}">상품 상세</a>{/if}</span>
                {:else}<b class="num">{won(r.margin)}</b> <span class="sub">({((r.marginRate ?? 0) * 100).toFixed(1)}%)</span>{/if}
              </dd></div>
            </dl>
            <InlineConfirm
              kind="primary"
              label="승인"
              confirmLabel="승인 확정"
              busyLabel="승인하는 중…"
              message="결제완료 → 상품준비중으로 바꿉니다. 결제완료 단계에서는 고객이 배송지를 바꿀 수 있어 전환 뒤 수취인을 다시 확인하십시오."
              onconfirm={async () => {
                const res = await approveOrder(r.shipmentBoxId, { orderId: r.orderId, snapshot: r.snapshot });
                if (!res.ok) return res.reason;
                await ondone(`${r.productName} — ${res.done}`);
                return null;
              }}
            />
          </li>
        {/each}
      </ul>
    {:else if data.tab === "invoice"}
      <ul class="list">{#each ok.invoice.rows as r (r.shipmentBoxId)}<InvoiceItem row={r} couriers={ok.couriers} {ondone} />{/each}</ul>
    {:else if data.tab === "inquiry"}
      <ul class="list">{#each ok.inquiry.rows as r, i (r.inquiryId ?? i)}<InquiryItem row={r} {ondone} />{/each}</ul>
    {:else}
      <ul class="list">
        {#each ok.return.rows as r, i (r.receiptId ?? i)}
          <li class="row" out:slide={{ duration: ms(DUR), easing: easeOut }}>
            <div class="what">
              <b>{r.items || "반품 상품"}</b>
              <span class="st">{r.statusLabel}</span>
              <span class="sub">접수 {r.receiptId ?? "—"} · {r.type ?? "유형 —"} · {r.reason ?? "사유 —"} · {r.requester ?? ""}{r.createdAt ? ` · ${formatAsOf(r.createdAt).text}` : ""}</span>
            </div>
            {#if r.receiptId !== null && r.next === "confirm"}
              <InlineConfirm label="입고 확인" confirmLabel="입고 확인 확정" busyLabel="처리 중…" message="반품 상품이 실제로 들어왔습니까? 입고 확인으로 바꿉니다." onconfirm={async () => {
                const res = await actOnReturn(r.receiptId ?? 0, { action: "confirm" });
                if (!res.ok) return res.reason;
                await ondone(`접수 ${r.receiptId} — ${res.done}`);
                return null;
              }} />
            {:else if r.receiptId !== null && r.next === "approve"}
              <InlineConfirm kind="primary" label="승인(환불)" confirmLabel="환불 확정" busyLabel="처리 중…" message={`${r.count}개 반품을 승인하면 쿠팡이 환불을 진행합니다. 되돌릴 수 없습니다.`} onconfirm={async () => {
                const res = await actOnReturn(r.receiptId ?? 0, { action: "approve", cancelCount: r.count });
                if (!res.ok) return res.reason;
                await ondone(`접수 ${r.receiptId} — ${res.done}`);
                return null;
              }} />
            {:else}
              <p class="sub">이 상태에서 여기서 할 일이 없습니다 — 쿠팡 처리 대기</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<style>
  .orders {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1080px;
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .tabs {
    position: relative;
    display: flex;
    border-bottom: var(--line);
    --w: 132px;
    overflow-x: auto;
    scrollbar-width: none;
    max-width: 100%;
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
    align-items: center;
    gap: var(--sp-1);
  }
  .stamp {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .done {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--ok-tint);
    color: var(--ok);
    font-size: 13px;
  }
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .list > :global(li:first-child) {
    border-top: 0;
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 0;
    border-top: var(--line);
  }
  .what {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-1);
    align-items: baseline;
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: var(--fs-aux);
    font-weight: 600;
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
  }
  @media (max-width: 767.98px) {
    .tabs {
      --w: 108px;
    }
  }
</style>
