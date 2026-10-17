<script lang="ts">
  import { cancelOrder } from "../api/orders";
  import InlineConfirm from "../ui/InlineConfirm.svelte";

  /**
   * 판매자 주문 취소(품절 · 가격 오류 · 상품 오류) — 🔴 쿠팡 쓰기 · 되돌릴 수 없고 판매자 출고 점수가 깎인다.
   * 도매처 품절로 보낼 수 없을 때만. 이 묶음배송의 모든 옵션을 한 번에 취소한다(쿠팡: 부분 취소 불가).
   */
  let {
    box,
    orderId,
    items,
    ondone,
  }: { box: number; orderId: number | null; items: { vendorItemId: number; count: number }[]; ondone: (text: string) => Promise<void> } = $props();
  let reason = $state<"CCTTER" | "CCPNER" | "CCPRER">("CCTTER");
  const LABEL = { CCTTER: "재고 문제(품절)", CCPNER: "가격 오류", CCPRER: "상품 정보 오류" } as const;
</script>

{#if orderId !== null && items.length > 0}
  <details class="cx">
    <summary>보낼 수 없음 — 주문 취소</summary>
    <label><span>사유</span>
      <select bind:value={reason}>{#each Object.entries(LABEL) as [code, label] (code)}<option value={code}>{label}</option>{/each}</select>
    </label>
    <InlineConfirm
      label="주문 취소"
      confirmLabel="취소 확정"
      busyLabel="취소하는 중…"
      message={`주문 ${orderId}(옵션 ${items.length}개)을 ${LABEL[reason]} 사유로 취소합니다. 되돌릴 수 없고 판매자 출고 점수가 깎입니다. 상품준비중이면 출고중지로 바뀝니다.`}
      onconfirm={async () => {
        const res = await cancelOrder(box, { orderId, items, reason });
        if (!res.ok) return res.reason;
        await ondone(res.done);
        return null;
      }}
    />
  </details>
{/if}

<style>
  .cx {
    font-size: 13px;
  }
  .cx summary {
    cursor: pointer;
    color: var(--ink-3);
  }
  .cx[open] {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1);
  }
  .cx[open] summary {
    flex-basis: 100%;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-weight: 600;
  }
  select {
    padding: 6px 8px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    font: inherit;
    font-weight: 400;
  }
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
</style>
