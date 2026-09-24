<script lang="ts">
  import Icon from "./Icon.svelte";

  /**
   * 켜고 끄는 필터 칩(pill 은 칩·계량기만 — B-5). 켜짐 = 체크 모양 + 틴트 + aria-pressed(색만으로 구분하지 않는다).
   * count = 이 조건에 드는 건수(탭·필터 라벨의 건수 — S1 외 화면의 숫자 자리). 모르면 null → 표시하지 않는다.
   */
  let {
    label,
    on = false,
    count = null,
    onchange,
  }: { label: string; on?: boolean; count?: number | null; onchange: (next: boolean) => void } = $props();
</script>

<button type="button" class="chip" aria-pressed={on} onclick={() => onchange(!on)}>
  {#if on}<Icon name="check" size={16} />{/if}
  <span>{label}</span>
  {#if count !== null}<span class="count num">{count.toLocaleString("ko-KR")}</span>{/if}
</button>

<style>
  .chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-icon);
    min-height: 32px;
    padding: 0 12px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--fs-table);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-out-quart),
      border-color var(--dur-fast) var(--ease-out-quart);
  }
  .chip:hover {
    background: var(--hover);
    font-weight: 700;
  }
  /* 역할 "켜진 조건" — 검정 채움 */
  .chip[aria-pressed="true"] {
    background: var(--ink);
    border-color: var(--ink);
    color: var(--surface);
  }
  .chip[aria-pressed="true"]:hover {
    background: var(--ink-hover);
  }
  .count {
    color: var(--ink-2);
  }
  .chip[aria-pressed="true"] .count {
    color: var(--surface);
  }
  @media (pointer: coarse) {
    .chip {
      min-height: 44px;
    }
  }
</style>
