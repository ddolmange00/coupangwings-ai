<script lang="ts">
  import type { InvoiceRow } from "../api/contract/orders";
  import { uploadInvoice } from "../api/orders";
  import { formatAsOf } from "../shell/time";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { checkInvoice } from "./labels";

  /** 송장 한 줄 — 택배사 · 송장번호 → [등록](2단 확인). 🔴 6개월 안 같은 번호 재등록 불가 */
  let { row, couriers, ondone }: { row: InvoiceRow; couriers: { code: string; name: string; digits: string }[]; ondone: (text: string) => Promise<void> } = $props();
  let courier = $state("CJGLS");
  let number = $state("");
  const check = $derived(checkInvoice(number));
  const courierName = $derived(couriers.find((c) => c.code === courier)?.name ?? courier);

  async function send(): Promise<string | null> {
    if (!check.ok || row.orderId === null || row.vendorItemId === null) return "입력을 확인하십시오";
    const r = await uploadInvoice(row.shipmentBoxId, { orderId: row.orderId, vendorItemId: row.vendorItemId, deliveryCompanyCode: courier, invoiceNumber: check.value });
    if (!r.ok) return r.reason;
    await ondone(`${row.productName} — ${r.done}`);
    return null;
  }
</script>

<li class="row">
  <div class="what">
    <b>{row.productName}</b>
    <span class="sub">×{row.qty} · 주문 {row.orderId ?? "—"} · 박스 {row.shipmentBoxId}{row.orderedAt ? ` · ${formatAsOf(row.orderedAt).text}` : ""}</span>
  </div>
  {#if row.vendorItemId === null || row.orderId === null}
    <p class="bad">발주서에 옵션ID·주문번호가 없어 송장을 올릴 수 없습니다 — 쿠팡 Wing 에서 처리하십시오</p>
  {:else}
    <div class="form">
      <label><span>택배사</span>
        <select bind:value={courier}>{#each couriers as c (c.code)}<option value={c.code}>{c.name}</option>{/each}</select>
      </label>
      <label><span>송장번호 <span class="sub">{couriers.find((c) => c.code === courier)?.digits ?? ""}</span></span>
        <input inputmode="numeric" bind:value={number} aria-invalid={number !== "" && !check.ok} />
      </label>
      <InlineConfirm
        kind="primary"
        label="등록"
        confirmLabel="송장 등록 확정"
        busyLabel="등록하는 중…"
        disabled={!check.ok}
        message={`${courierName} ${check.ok ? check.value : ""} — 6개월 안에는 같은 번호를 다시 올릴 수 없습니다.`}
        onconfirm={send}
      />
    </div>
    {#if number !== "" && !check.ok}<p class="bad">{check.reason}</p>{/if}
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
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .form {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1);
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-aux);
    color: var(--ink-2);
  }
  select,
  input {
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
  }
  input {
    width: 200px;
    font-variant-numeric: tabular-nums;
  }
  select:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
</style>
