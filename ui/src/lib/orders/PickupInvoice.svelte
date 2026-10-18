<script lang="ts">
  import { uploadPickup } from "../api/orders";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { checkInvoice } from "./labels";

  /**
   * 회수 송장(판매자 수기 회수) — 판매자가 직접 회수 택배를 보냈을 때 그 송장을 쿠팡에 올린다. 🔴 쿠팡 쓰기.
   * RETURN = 반품 접수번호(반품접수 상태에서만) · EXCHANGE = 교환 ID(회수 전에만). 쿠팡 회수를 쓰면 올리지 않는다.
   */
  let {
    type,
    id,
    couriers,
    ondone,
  }: { type: "RETURN" | "EXCHANGE"; id: number; couriers: { code: string; name: string; digits: string }[]; ondone: (text: string) => Promise<void> } = $props();
  let courier = $state("");
  let number = $state("");
  $effect(() => {
    if (!courier) courier = couriers[0]?.code ?? "";
  });
  const inv = $derived(checkInvoice(number));
  const courierName = $derived(couriers.find((c) => c.code === courier)?.name ?? courier);
</script>

<details class="pk">
  <summary>직접 회수 — 회수 송장 올리기</summary>
  <label><span>택배사</span><select bind:value={courier}>{#each couriers as c (c.code)}<option value={c.code}>{c.name}</option>{/each}</select></label>
  <label><span>회수 송장번호</span><input inputmode="numeric" bind:value={number} placeholder="회수 택배 송장" /></label>
  <InlineConfirm
    label="회수 송장 등록"
    confirmLabel="등록 확정"
    busyLabel="올리는 중…"
    disabled={!inv.ok || !courier}
    message={`${courierName} ${inv.ok ? inv.value : ""} 을(를) ${type === "RETURN" ? "반품" : "교환"} ${id}의 회수 송장으로 올립니다. 쿠팡 회수를 쓰면 올리지 마십시오.`}
    onconfirm={async () => {
      if (!inv.ok) return inv.reason;
      const res = await uploadPickup(id, { type, deliveryCompanyCode: courier, invoiceNumber: inv.value });
      if (!res.ok) return res.reason;
      await ondone(`${type === "RETURN" ? "반품" : "교환"} ${id} — ${res.done}`);
      return null;
    }}
  />
  {#if number && !inv.ok}<p class="bad">{inv.reason}</p>{/if}
</details>

<style>
  .pk {
    font-size: 13px;
  }
  .pk summary {
    cursor: pointer;
    color: var(--ink-3);
  }
  .pk[open] {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1);
  }
  .pk[open] summary {
    flex-basis: 100%;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-weight: 600;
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
  .bad {
    flex-basis: 100%;
    margin: 0;
    color: var(--danger);
  }
</style>
