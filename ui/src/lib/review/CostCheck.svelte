<script lang="ts">
  import type { RegisterPrepare } from "../api/contract/drafts";
  import { formatAsOf } from "../shell/time";
  import { won } from "./labels";

  /**
   * 매입가 확인 — 등록 정보를 불러올 때마다 도매꾹을 **새로** 읽는다. 초안을 만든 날의 값과 나란히 보여 준다.
   * 🔴 검수 화면의 "매입"은 초안을 만든 날 값 + 셀러 부담 배송비다(도매꾹 페이지의 상품가와 다르게 보이는 이유).
   *    등록·마진은 오늘 값으로 계산한다. 바뀌었으면 판매가를 다시 보라고 짚는다.
   */
  let { p }: { p: RegisterPrepare } = $props();
  const s = $derived(p.source);
  const borne = $derived(s.shippingBearer === "P" ? s.shippingFee : 0);
  const today = $derived(s.costPrice + borne);
  const diff = $derived(s.draftCost === null ? null : today - s.draftCost);
</script>

<div class="cost" class:changed={diff !== null && diff !== 0} role="status">
  <p>
    <b>매입가 — 오늘 도매꾹 {won(s.costPrice)}</b>
    <span class="sub">({p.market === "dome" ? "사입·도매꾹" : "위탁·도매매"} · {formatAsOf(s.fetchedAt).text} 조회{s.tiers.length > 1 ? ` · 최소 수량 구간 값` : ""})</span>
    {#if borne}+ 셀러 부담 배송비 {won(borne)} = <b>개당 원가 {won(today)}</b>{:else}· 배송비 {s.shippingBearer === "P" ? "없음" : "구매자 부담"}{/if}
  </p>
  {#if s.tiers.length > 1}<p class="sub">계단가: {s.tiers.map((t) => `${t.qty}개↑ ${won(t.price)}`).join(" · ")} — 도매꾹 페이지는 수량에 따라 다른 값이 보일 수 있습니다</p>{/if}
  {#if s.draftCost !== null}
    <p class="sub">
      초안을 만든 날{s.draftCreatedAt ? `(${formatAsOf(s.draftCreatedAt).text})` : ""} 매입 {won(s.draftCost)}(배송비 포함) —
      {#if diff === 0}오늘과 같습니다{:else if diff !== null}<b class="d">{diff > 0 ? "+" : ""}{won(diff)} 바뀜</b> — 판매가·마진을 다시 확인하십시오(아래 마진은 오늘 값 기준){/if}
    </p>
  {/if}
</div>

<style>
  .cost {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .cost.changed {
    border-color: var(--warn);
    background: var(--warn-tint);
  }
  p {
    margin: 0;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .changed .sub {
    color: var(--ink-2);
  }
  .d {
    color: var(--warn);
  }
</style>
