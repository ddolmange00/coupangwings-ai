<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { slide } from "svelte/transition";
  import { stockKeyOf, type StockRow } from "$lib/api/contract/operations";
  import type { OrdersTab } from "$lib/api/contract/orders";
  import { actOnReturn, approveOrder, fetchReturnOne } from "$lib/api/orders";
  import { invalidateCache } from "$lib/api/today";
  import InquiryItem from "$lib/orders/InquiryItem.svelte";
  import InvoiceItem from "$lib/orders/InvoiceItem.svelte";
  import { TABS } from "$lib/orders/labels";
  import CsQueueItem from "$lib/orders/CsQueueItem.svelte";
  import OrderCancel from "$lib/orders/OrderCancel.svelte";
  import PickupInvoice from "$lib/orders/PickupInvoice.svelte";
  import Reread from "$lib/orders/Reread.svelte";
  import ShippingItem from "$lib/orders/ShippingItem.svelte";
  import { MODE_HINT, MODE_TABS, inMode, modeCounts, ordersHref, viewsFor, type ModeFilter, type OrdersView } from "$lib/orders/modes";
  import ProxyBoard from "$lib/orders/ProxyBoard.svelte";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
  import { DUR, easeOut, ms } from "$lib/ui/motion";
  import type { PageProps } from "./$types";

  /**
   * S11 주문·문의 — 오늘 손으로 처리할 주문·송장·문의·반품(A-5 S11) + 매입 방식 구분(2026-10-10).
   *   위: 방식(?mode=) 전체 · 국내 위탁 · 해외 구매대행 · 해외 사입 — 승인·송장 큐를 판매자 상품코드로 나눈다.
   *   아래: 큐 탭(?tab=). 해외 구매대행은 맨 앞에 "해외 구매 할 일" 보드, 해외 사입은 송장 입력에 지금 재고를 붙인다.
   * 🔴 모든 쿠팡 쓰기 = 인라인 2단 확인(브라우저 대화상자 0) · 처리자는 서버가 approvals.log 에 남긴다.
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("주문·발주", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const base = resolve("/orders");
  const stockHref = resolve("/stock");

  // 좁은 화면: 지금 탭·방식이 가로 스크롤 밖이면 보이게
  let tabsEl = $state<HTMLElement | null>(null);
  let modesEl = $state<HTMLElement | null>(null);
  $effect(() => {
    void data.view;
    void data.mode;
    tabsEl?.querySelector<HTMLElement>("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    modesEl?.querySelector<HTMLElement>("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const VIEW_LABEL: Record<OrdersView, string> = {
    proxy: "해외 구매 할 일",
    ...(Object.fromEntries(TABS.map((t) => [t.id, t.label])) as Record<OrdersTab, string>),
  };
  const views = $derived(viewsFor(data.mode));
  const tabIndex = $derived(Math.max(0, views.indexOf(data.view)));

  // 방식으로 거른 큐 — 문의·반품은 상품코드가 없어 거르지 않는다
  const approveRows = $derived(ok ? ok.approve.rows.filter((r) => inMode(r, data.mode)) : []);
  const invoiceRows = $derived(ok ? ok.invoice.rows.filter((r) => inMode(r, data.mode)) : []);
  const shippingRows = $derived(ok ? ok.shipping.rows.filter((r) => inMode(r, data.mode)) : []);
  const modeCount = $derived(ok ? modeCounts(ok.approve.reason ? null : ok.approve.rows, ok.invoice.reason ? null : ok.invoice.rows) : null);
  const proxyOk = $derived(data.proxy?.ok ? data.proxy : null);

  function countOf(v: OrdersView): number | null | "!" {
    if (!ok) return null;
    if (v === "proxy") return data.proxy ? (proxyOk ? proxyOk.counts.todo + proxyOk.counts.bought + proxyOk.counts.warehouse : "!") : null;
    if (v === "approve") return ok.approve.reason ? "!" : approveRows.length;
    if (v === "invoice") return ok.invoice.reason ? "!" : invoiceRows.length;
    if (v === "shipping") return ok.shipping.reason ? "!" : shippingRows.length;
    return ok.counts[v] === null ? "!" : ok.counts[v];
  }

  // 사입 — 재고 키로 지금 수량을 찾는다
  const stockOk = $derived(data.stock?.ok ? data.stock : null);
  const stockBySku = $derived(new Map<string, StockRow>((stockOk?.rows ?? []).map((r) => [r.vendorSku, r])));
  const stockOf = (sku: string | null) => {
    if (data.mode !== "overseas_stock" || !stockOk) return null;
    const key = stockKeyOf(sku);
    const r = key ? stockBySku.get(key) : undefined;
    return { onHand: r?.onHand ?? null, status: r?.status ?? ("unknown" as const), href: stockHref };
  };
  const stockAlerts = $derived(stockOk ? { low: stockOk.rows.filter((r) => r.status === "low").length, out: stockOk.rows.filter((r) => r.status === "out").length } : null);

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
  const EMPTY: Record<OrdersTab, string> = Object.fromEntries(TABS.map((t) => [t.id, t.empty])) as Record<OrdersTab, string>;
  const modeLabel = (m: ModeFilter) => MODE_TABS.find((x) => x.id === m)?.label ?? "";
</script>

<div class="orders">
  <nav class="modes" aria-label="매입 방식" bind:this={modesEl}>
    {#each MODE_TABS as m (m.id)}
      {@const c = modeCount?.[m.id] ?? null}
      <a class="mode" class:on={m.id === data.mode} href={ordersHref(base, m.id, m.id === "overseas_proxy" ? "proxy" : m.id === "overseas_stock" ? "invoice" : "approve")} aria-current={m.id === data.mode ? "page" : undefined} data-sveltekit-noscroll>
        <span class="long">{m.label}</span><span class="short">{m.short}</span>
        {#if c !== null}<span class="cnt num">{c}</span>{/if}
      </a>
    {/each}
  </nav>
  <div class="hint-row">
    <p class="hint">{MODE_HINT[data.mode]}</p>
    {#if data.mode === "overseas_stock"}
      {#if stockAlerts}
        <a class="stock-link" href={stockHref}>
          사입 재고
          {#if stockAlerts.out}<span class="pill danger">없음 {stockAlerts.out}</span>{/if}
          {#if stockAlerts.low}<span class="pill warn">부족 {stockAlerts.low}</span>{/if}
          {#if !stockAlerts.out && !stockAlerts.low}<span class="pill">이상 없음</span>{/if}
          →
        </a>
      {:else if data.stock && !data.stock.ok}
        <span class="bad">재고를 읽지 못했습니다 — {data.stock.reason}</span>
      {/if}
    {/if}
  </div>

  <div class="top">
    <nav class="tabs" aria-label="주문·발주 구역" bind:this={tabsEl} style:--n={views.length}>
      {#each views as v (v)}
        {@const c = countOf(v)}
        <a class="tab" class:on={v === data.view} href={ordersHref(base, data.mode, v)} aria-current={v === data.view ? "page" : undefined} data-sveltekit-noscroll>
          {VIEW_LABEL[v]}
          {#if c !== null}<span class="cnt num">{c}</span>{/if}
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
  {:else if ok && data.view === "proxy"}
    {#if data.proxy}<ProxyBoard res={data.proxy} {ondone} onretry={() => void refresh()} />{/if}
  {:else if ok && data.view !== "proxy"}
    {@const tab = data.view}
    {@const q = ok[tab]}
    {@const rows = tab === "approve" ? approveRows : tab === "invoice" ? invoiceRows : tab === "shipping" ? shippingRows : q.rows}
    {#if data.mode !== "all" && tab !== "approve" && tab !== "invoice" && tab !== "shipping"}
      <p class="note">문의·반품은 쿠팡이 판매자 상품코드를 주지 않아 방식으로 나누지 못합니다 — 모든 방식의 {VIEW_LABEL[tab]}을 보여 줍니다.</p>
    {/if}
    {#if q.reason}
      <EmptyState kind="fetch-failed" title="{VIEW_LABEL[tab]} 목록을 읽지 못했습니다" reason={q.reason} onretry={() => void refresh()} />
    {:else if q.rows.length === 0}
      <EmptyState kind="first-use" title={EMPTY[tab]} />
    {:else if rows.length === 0}
      <EmptyState
        kind="filter-zero"
        title="{modeLabel(data.mode)} 주문 중 {VIEW_LABEL[tab]}할 것이 없습니다"
        body="다른 방식의 주문 {q.rows.length}건이 있습니다."
        onclear={() => void goto(ordersHref(base, "all", tab), { noScroll: true })}
        clearLabel="전체 방식 보기"
      />
    {:else if tab === "approve"}
      <ul class="list">
        {#each approveRows as r (r.shipmentBoxId)}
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
            <OrderCancel box={r.shipmentBoxId} orderId={r.orderId} items={r.cancelItems} {ondone} />
          </li>
        {/each}
      </ul>
    {:else if tab === "invoice"}
      <ul class="list">{#each invoiceRows as r (r.shipmentBoxId)}<InvoiceItem row={r} couriers={ok.couriers} {ondone} stock={stockOf(r.vendorSku)} /><li class="cxrow"><OrderCancel box={r.shipmentBoxId} orderId={r.orderId} items={r.cancelItems ?? []} {ondone} /></li>{/each}</ul>
    {:else if tab === "shipping"}
      <ul class="list">{#each shippingRows as r (r.shipmentBoxId)}<ShippingItem row={r} couriers={ok.couriers} {ondone} />{/each}</ul>
    {:else if tab === "cancel"}
      <ul class="list">{#each ok.cancel.rows as r, i (r.receiptId ?? i)}<CsQueueItem kind="cancel" row={r} couriers={ok.couriers} {ondone} />{/each}</ul>
    {:else if tab === "exchange"}
      <ul class="list">{#each ok.exchange.rows as r (r.exchangeId)}<CsQueueItem kind="exchange" row={r} couriers={ok.couriers} {ondone} />{/each}</ul>
    {:else if tab === "callcenter"}
      <ul class="list">{#each ok.callcenter.rows as r (r.inquiryId)}<CsQueueItem kind="callcenter" row={r} {ondone} />{/each}</ul>
    {:else if tab === "inquiry"}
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
            {#if r.receiptId !== null}
              {@const id = r.receiptId}
              {#if r.canPickup}<PickupInvoice type="RETURN" {id} couriers={ok.couriers} {ondone} />{/if}
              <Reread
                load={async () => {
                  const res = await fetchReturnOne(id);
                  if (!res.ok) return { ok: false, reason: res.reason };
                  if (!res.row) return { ok: true, text: "쿠팡에서 이 반품을 찾지 못했습니다(철회됐거나 취소 접수일 수 있습니다)" };
                  return { ok: true, text: `${res.row.statusLabel} · ${res.row.items || "상품 —"}${res.row.next === null ? " · 여기서 할 일 없음" : ""}` };
                }}
              />
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<style>
  .cxrow {
    list-style: none;
    padding: 0 0 8px;
  }
  .orders {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1180px;
  }

  /* 방식 — 분절 컨트롤(켜진 조건 = 잉크 채움). 큐 탭(밑줄)과 모양을 달리해 두 층이 섞이지 않게 */
  .modes {
    display: inline-flex;
    align-self: flex-start;
    max-width: 100%;
    padding: 3px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface-2);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .mode {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border-radius: 6px;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      color var(--dur-hover) var(--ease-out-quart);
  }
  .mode:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .mode.on {
    background: var(--ink);
    color: var(--surface);
    font-weight: 700;
  }
  .mode.on:hover {
    background: var(--ink-hover);
  }
  .mode:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .mode .cnt {
    color: inherit;
    opacity: 0.75;
    font-size: var(--fs-aux);
  }
  .mode .short {
    display: none;
  }
  .hint-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
    margin-top: -8px;
  }
  .hint {
    margin: 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    max-width: 75ch;
  }
  .stock-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink);
    font-size: var(--fs-table);
    font-weight: 600;
    text-decoration: none;
  }
  .stock-link:hover {
    background: var(--hover);
  }
  .pill {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .pill.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .pill.danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .note {
    margin: 0;
    color: var(--ink-3);
    font-size: 13px;
  }
  .bad {
    color: var(--danger);
    font-size: 13px;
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
  .tab.on .cnt {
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
    .modes {
      align-self: stretch;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .mode {
      min-height: 44px;
      padding: 0 4px;
    }
    .mode .long {
      display: none;
    }
    .mode .short {
      display: inline;
    }
    .hint-row {
      margin-top: -4px;
    }
    .stock-link {
      min-height: 44px;
    }
    /* 폰: 탭 폭을 글자에 맞추고(줄바꿈 없음) 미끄러지는 밑줄 대신 지금 탭에 밑줄 */
    .tab {
      width: auto;
      padding: 0 14px;
      white-space: nowrap;
    }
    .tab.on {
      box-shadow: inset 0 -3px 0 var(--accent);
    }
    .ind {
      display: none;
    }
    .bar {
      width: 100%;
      justify-content: space-between;
    }
  }
</style>
