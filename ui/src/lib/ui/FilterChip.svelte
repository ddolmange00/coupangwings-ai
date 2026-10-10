<script lang="ts">
  import { slide } from "svelte/transition";
  import Icon from "./Icon.svelte";
  import { DUR_FAST, easeOut, ms } from "./motion";

  /**
   * 켜고 끄는 필터 칩(pill 은 칩·계량기만 — B-5). 켜짐 = 체크 모양 + 틴트 + aria-pressed(색만으로 구분하지 않는다).
   * count = 이 조건에 드는 건수(탭·필터 라벨의 건수 — S1 외 화면의 숫자 자리). 모르면 null → 표시하지 않는다.
   * 켜고 끌 때 체크 모양이 150ms 에 옆으로 펼쳐지며(칩 폭이 한 번에 튀지 않게) 면 색이 함께 바뀐다.
   */
  let {
    label,
    on = false,
    count = null,
    title,
    onchange,
  }: { label: string; on?: boolean; count?: number | null; title?: string; onchange: (next: boolean) => void } = $props();
</script>

<button type="button" class="chip" aria-pressed={on} {title} onclick={() => onchange(!on)}>
  {#if on}<span class="tick" transition:slide={{ axis: "x", duration: ms(DUR_FAST), easing: easeOut }}><Icon name="check" size={16} /></span>{/if}
  <span>{label}</span>
  {#if count !== null}<span class="count num">{count.toLocaleString("ko-KR")}</span>{/if}
</button>

<style>
  .chip {
    display: inline-flex;
    align-items: center;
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
      background-color var(--dur-hover) var(--ease-out-quart),
      border-color var(--dur-hover) var(--ease-out-quart),
      color var(--dur-hover) var(--ease-out-quart),
      transform var(--dur-press) var(--ease-out-quart);
  }
  .chip:active {
    transform: scale(0.98);
  }
  /* 아이콘-글자 사이(--sp-icon)는 gap 대신 여백으로 — 체크가 펼쳐질 때 여백도 함께 자란다 */
  .tick {
    display: inline-flex;
    flex: none;
    margin-right: var(--sp-icon);
  }
  .count {
    margin-left: var(--sp-icon);
    color: var(--ink-2);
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
  .chip[aria-pressed="true"] .count {
    color: var(--surface);
  }
  @media (pointer: coarse) {
    .chip {
      min-height: 44px;
    }
  }
</style>
