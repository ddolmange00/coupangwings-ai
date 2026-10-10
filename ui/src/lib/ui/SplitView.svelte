<script lang="ts">
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { fly } from "svelte/transition";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import { onEscape } from "./keys";
  import { DUR_FAST, easeOut, ms } from "./motion";

  /**
   * 목록 + 선택 상세(A-4 규칙 6 · SP-DATA-RADAR-LOCK). 드로어를 겹치지 않는다.
   * ≥1440px: 목록을 왼쪽에 둔 채 오른쪽 칸에 상세(칸 경계는 괘선 1px, 상자 없음).
   * <1440px: 상세가 열리면 목록 자리를 대신한다(목록은 DOM 에 남겨 스크롤 위치를 지킨다) + [목록으로].
   * 모든 폭에서 오른쪽 위 ✕ = 상세 닫기. Esc 도 닫는다. 닫은 뒤 포커스는 부르는 쪽이 목록의 선택 행으로 돌린다(onclose 안에서).
   * 모션(B-7a): 열 때 CSS slide · 넓은 화면(제 칸)에서 닫을 때만 오른쪽으로 16px 빠진다. 좁은 화면은 목록이 그 자리로 바로 돌아온다.
   */
  let {
    open,
    detailLabel,
    onclose,
    list,
    detail,
    listWidth = null,
    wideMin = 1440,
  }: {
    open: boolean;
    detailLabel: string;
    onclose: () => void;
    list: Snippet;
    detail: Snippet;
    /**
     * 상세가 열렸을 때 목록 칸 폭(예 "320px") — 주면 목록은 이 폭으로 줄고 상세가 나머지를 다 쓴다(목록이 핵심 열만 보일 때).
     * 없으면 목록이 넓고 상세는 380~480px(기본).
     */
    listWidth?: string | null;
    /** 목록 옆에 상세를 두는 최소 화면 폭(px). 이보다 좁으면 상세가 목록 자리를 대신한다 */
    wideMin?: number;
  } = $props();

  const wide = $derived(new MediaQuery(`min-width: ${wideMin}px`));
</script>

<div class="split" class:wide={wide.current} class:lead={listWidth !== null} style:--list-w={listWidth}>
  <div class="list" hidden={open && !wide.current}>
    {@render list()}
  </div>
  {#if open}
    <section class="detail" aria-label={detailLabel} {@attach onEscape(onclose)} out:fly={{ x: 16, duration: wide.current ? ms(DUR_FAST) : 0, easing: easeOut }}>
      <div class="bar">
        {#if !wide.current}
          <Button kind="quiet" icon="chevron-left" onclick={onclose}>목록으로</Button>
        {/if}
        <button type="button" class="close" aria-label="{detailLabel} 닫기" title="닫기 (Esc)" onclick={onclose}>
          <Icon name="close" size={18} />
        </button>
      </div>
      {@render detail()}
    </section>
  {/if}
</div>

<style>
  .split {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }
  /* 칸은 상세가 DOM 에 있는 동안 유지한다 — 닫힘 전환(out:fly) 중에 상세가 목록 아래 줄로 떨어지지 않게 */
  .split.wide:has(> .detail) {
    grid-template-columns: minmax(0, 1fr) minmax(380px, 480px);
  }
  /* 목록이 핵심 열만 남는 화면(소싱 키워드) — 목록은 좁게, 상세가 나머지 폭을 다 쓴다 */
  .split.wide.lead:has(> .detail) {
    grid-template-columns: var(--list-w) minmax(0, 1fr);
  }
  .list {
    min-width: 0;
  }
  .detail {
    min-width: 0;
    animation: slide var(--dur) var(--ease-out-quart);
  }
  /* 넓은 화면: 상세는 제 칸에서 따로 스크롤한다 — 긴 상세를 내려도 왼쪽 목록이 화면에 남는다 */
  .wide .detail {
    position: sticky;
    top: calc(var(--head-h, var(--topbar-h)) + var(--sp-2));
    align-self: start;
    max-height: calc(100dvh - var(--head-h, var(--topbar-h)) - var(--sp-3));
    overflow-y: auto;
    overscroll-behavior: contain;
    border-left: var(--line);
    padding: 0 var(--sp-1) 0 var(--sp-3);
    margin-left: var(--sp-3);
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 0 var(--sp-1) -8px;
  }
  /* 넓은 화면: 상세 칸을 내려도 닫기가 칸 위에 남는다 */
  .wide .bar {
    position: sticky;
    top: 0;
    z-index: 1;
    margin-left: 0;
    background: var(--canvas);
  }
  .close {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    margin-left: auto;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-2);
    cursor: pointer;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      color var(--dur-hover) var(--ease-out-quart);
  }
  .close:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .close:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  @keyframes slide {
    from {
      opacity: 0;
      transform: translateX(12px);
    }
  }
</style>
