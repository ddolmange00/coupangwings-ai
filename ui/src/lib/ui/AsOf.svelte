<script lang="ts">
  import { formatAsOf } from "../shell/time";

  /**
   * 기준 시각(as-of) — "이 숫자는 언제 확인한 값인가". 모든 화면 머리에 1개(S0 완료 조건 ④).
   * value = 응답의 asOf(ISO). null 이면 "—" 와 사유(note)를 툴팁·읽기 글로 남긴다.
   * source = 값의 출처(예: "쿠팡 정산 API · 최근 30일") — 있으면 시각 뒤에 붙인다.
   */
  let { value, note = "", source = "" }: { value: string | null; note?: string; source?: string } = $props();
  const t = $derived(value === null ? null : formatAsOf(value));
</script>

<span class="asof">
  기준
  {#if t && value}
    <time datetime={value} title={t.full}>{t.text}</time>
  {:else}
    <span title={note || undefined}>—</span>{#if note}<span class="visually-hidden">({note})</span>{/if}
  {/if}
  {#if source}<span class="source">· {source}</span>{/if}
</span>

<style>
  .asof {
    display: inline-flex;
    align-items: baseline;
    gap: var(--sp-icon);
    font-size: var(--fs-aux);
    font-weight: 500;
    line-height: var(--lh-aux);
    color: var(--ink-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .source {
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
