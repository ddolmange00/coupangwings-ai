<script lang="ts" module>
  /**
   * 판정어 = A-4 규칙 4 의 7개(키워드 3 · SKU 4) + 판매 판정 3개(lib/margin.ts judgeSale — 판매가 ≥ 최소마진가 추천 · 미만 비추천 ·
   * 원가 미확인·판매가 미상 판단 보류, 대표님 2026-09-24). 다른 말을 화면에 쓰지 않는다.
   */
  export type KeywordVerdict = "통과" | "확인 대기" | "제외";
  export type SkuVerdict = "S급" | "검토" | "관찰" | "탈락";
  /** contract/skus.ts SaleJudgement 와 같은 말 */
  export type SaleVerdict = "추천" | "비추천" | "판단 보류";
  export type Verdict = KeywordVerdict | SkuVerdict | SaleVerdict;

  /**
   * 판정마다 상태어 + 모양(글리프) + 테두리/채움 — 색을 빼도 구분된다(B-10).
   * tone: pos = 외곽선 · pend = 주의 틴트 · neutral = 2단 면 · neg = 위험 틴트
   */
  const LOOK: Record<Verdict, { glyph: "dot" | "diamond" | "half" | "ring" | "bar" | "cross"; tone: "pos" | "pend" | "neutral" | "neg" }> = {
    통과: { glyph: "dot", tone: "pos" },
    "확인 대기": { glyph: "half", tone: "pend" },
    제외: { glyph: "bar", tone: "neutral" },
    S급: { glyph: "diamond", tone: "pos" },
    검토: { glyph: "half", tone: "pend" },
    관찰: { glyph: "ring", tone: "neutral" },
    탈락: { glyph: "cross", tone: "neg" },
    추천: { glyph: "dot", tone: "pos" },
    비추천: { glyph: "cross", tone: "neg" },
    "판단 보류": { glyph: "half", tone: "pend" },
  };
</script>

<script lang="ts">
  let { verdict }: { verdict: Verdict } = $props();
  const look = $derived(LOOK[verdict]);
</script>

<span class="badge {look.tone}">
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
    {#if look.glyph === "dot"}
      <circle cx="5" cy="5" r="4" fill="currentColor" />
    {:else if look.glyph === "diamond"}
      <path d="M5 .6 9.4 5 5 9.4.6 5Z" fill="currentColor" />
    {:else if look.glyph === "half"}
      <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" stroke-width="1.2" />
      <path d="M5 1.1a3.9 3.9 0 0 1 0 7.8Z" fill="currentColor" />
    {:else if look.glyph === "ring"}
      <circle cx="5" cy="5" r="3.7" fill="none" stroke="currentColor" stroke-width="1.6" />
    {:else if look.glyph === "bar"}
      <path d="M1.5 5h7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    {:else}
      <path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    {/if}
  </svg>
  {verdict}
</span>

<style>
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    vertical-align: middle;
  }
  /* 역할 "판정" — 상태색 글씨 + 옅은 상태색 면 + 모양 */
  .pos {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .pend {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .neutral {
    background: var(--surface-2);
    color: var(--ink-2);
  }
  .neg {
    background: var(--danger-tint);
    color: var(--danger);
  }
</style>
