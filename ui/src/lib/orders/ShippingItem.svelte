<script lang="ts">
  import type { DeliveryEventRow, ShippingRow } from "../api/contract/orders";
  import { completeLongTerm, fetchDeliveryHistory, fetchSheet, updateInvoice } from "../api/orders";
  import { formatAsOf } from "../shell/time";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { checkInvoice } from "./labels";
  import Reread from "./Reread.svelte";

  /**
   * 배송중 한 줄(배송지시 · 배송중) — 이 건만 다시 읽기 · 배송 이력 · 송장 수정 · 장기 미배송 완료.
   * 🔴 송장 수정 · 장기 미배송 완료 = 쿠팡 쓰기(2단 확인). 실패는 쿠팡 사유 원문을 그 자리에.
   */
  let {
    row,
    couriers,
    ondone,
  }: { row: ShippingRow; couriers: { code: string; name: string; digits: string }[]; ondone: (text: string) => Promise<void> } = $props();

  // 송장 수정 — 지금 택배사(이름을 코드로 되짚은 값)에서 시작
  let courier = $state("");
  let number = $state("");
  $effect(() => {
    if (!courier) courier = row.courierCode ?? couriers[0]?.code ?? "";
  });
  const inv = $derived(checkInvoice(number));
  const courierName = $derived(couriers.find((c) => c.code === courier)?.name ?? courier);

  // 배송 이력 — 펼칠 때 한 번 읽는다
  let history = $state<{ events: DeliveryEventRow[] } | { reason: string } | null>(null);
  let loading = $state(false);
  async function loadHistory(open: boolean) {
    if (!open || history || loading) return;
    loading = true;
    const r = await fetchDeliveryHistory(row.shipmentBoxId);
    history = r.ok ? { events: r.events } : { reason: r.reason };
    loading = false;
  }
</script>

<li class="row">
  <div class="what">
    <b>{row.productName}</b>
    <span class="st" class:late={row.longTerm}>{row.statusLabel}{row.daysSinceShip !== null ? ` · ${row.daysSinceShip}일째` : ""}</span>
    <span class="sub">×{row.qty} · 주문 {row.orderId ?? "—"} · 박스 {row.shipmentBoxId} · {row.courierName ?? "택배사 —"} {row.invoiceNumber ?? "송장 —"}{row.inTransitAt ? ` · 배송지시 ${formatAsOf(row.inTransitAt).text}` : row.orderedAt ? ` · 주문 ${formatAsOf(row.orderedAt).text}` : ""}</span>
  </div>

  <Reread
    load={async () => {
      const r = await fetchSheet(row.shipmentBoxId);
      if (!r.ok) return { ok: false, reason: r.reason };
      const s = r.sheet;
      return { ok: true, text: `${s.statusLabel} · ${s.courierName ?? "택배사 —"} ${s.invoiceNumber ?? "송장 —"}${s.deliveredAt ? ` · 배송완료 ${formatAsOf(s.deliveredAt).text}` : ""}` };
    }}
  />

  <details class="more" ontoggle={(e) => void loadHistory((e.currentTarget as HTMLDetailsElement).open)}>
    <summary>배송 이력</summary>
    {#if loading}
      <p class="sub">쿠팡에서 읽는 중…</p>
    {:else if history && "reason" in history}
      <p class="bad">{history.reason}</p>
    {:else if history && history.events.length === 0}
      <p class="sub">쿠팡에 기록된 배송 상태 변경이 없습니다</p>
    {:else if history}
      <ol class="hist">{#each history.events as e, i (i)}<li><span class="num">{e.at ? formatAsOf(e.at).text : "시각 —"}</span> {e.label}</li>{/each}</ol>
    {/if}
  </details>

  {#if row.orderId !== null && row.vendorItemId !== null}
    {@const orderId = row.orderId}
    {@const vendorItemId = row.vendorItemId}
    <details class="more fix">
      <summary>송장 수정</summary>
      <label><span>택배사</span><select bind:value={courier}>{#each couriers as c (c.code)}<option value={c.code}>{c.name}</option>{/each}</select></label>
      <label><span>새 송장번호</span><input inputmode="numeric" bind:value={number} placeholder={row.invoiceNumber ?? "송장번호"} /></label>
      <InlineConfirm
        label="송장 고치기"
        confirmLabel="수정 확정"
        busyLabel="고치는 중…"
        disabled={!inv.ok || !courier}
        message={`송장을 ${courierName} ${inv.ok ? inv.value : ""} 로 바꿉니다. 고객 배송 조회가 새 송장으로 바뀝니다.`}
        onconfirm={async () => {
          if (!inv.ok) return inv.reason;
          const res = await updateInvoice(row.shipmentBoxId, { orderId, vendorItemId, deliveryCompanyCode: courier, invoiceNumber: inv.value });
          if (!res.ok) return res.reason;
          await ondone(`${row.productName} — ${res.done}`);
          return null;
        }}
      />
      {#if number && !inv.ok}<p class="bad">{inv.reason}</p>{/if}
    </details>
  {:else}
    <p class="sub">발주서에 주문번호·옵션ID 가 없어 송장을 고칠 수 없습니다 — 쿠팡 Wing 에서 고치십시오</p>
  {/if}

  {#if row.longTerm && row.invoiceNumber}
    {@const invoiceNumber = row.invoiceNumber}
    <div class="lt">
      <p class="lead">배송지시 뒤 {row.daysSinceShip}일이 지났는데 배송완료가 안 잡혔습니다. 고객이 받은 것을 확인했으면 배송완료로 처리합니다.</p>
      <InlineConfirm
        kind="primary"
        label="장기 미배송 — 배송완료 처리"
        confirmLabel="배송완료 확정"
        busyLabel="처리 중…"
        message={`송장 ${invoiceNumber} 주문을 배송완료로 바꿉니다. 고객이 실제로 받았는지 먼저 확인하십시오 — 되돌릴 수 없습니다.`}
        onconfirm={async () => {
          const res = await completeLongTerm(row.shipmentBoxId, { invoiceNumber });
          if (!res.ok) return res.reason;
          await ondone(`${row.productName} — ${res.done}`);
          return null;
        }}
      />
    </div>
  {/if}
</li>

<style>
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
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st.late {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .lead {
    margin: 0;
    font-size: var(--fs-table);
  }
  .more {
    font-size: 13px;
  }
  .more summary {
    cursor: pointer;
    color: var(--ink-3);
  }
  .fix[open] {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1);
  }
  .fix[open] summary {
    flex-basis: 100%;
  }
  .fix label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-weight: 600;
  }
  .fix .bad {
    flex-basis: 100%;
  }
  select,
  input {
    padding: 6px 8px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    font: inherit;
    font-weight: 400;
  }
  select:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .hist {
    margin: 4px 0 0;
    padding-left: 20px;
    color: var(--ink-2);
  }
  .lt {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
</style>
