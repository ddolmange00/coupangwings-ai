<script lang="ts">
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import Button from "./Button.svelte";
  import { onEscape } from "./keys";

  /**
   * 목록 + 선택 상세(A-4 규칙 6 · SP-DATA-RADAR-LOCK). 드로어를 겹치지 않는다.
   * ≥1440px: 목록을 왼쪽에 둔 채 오른쪽 칸에 상세(칸 경계는 괘선 1px, 상자 없음).
   * <1440px: 상세가 열리면 목록 자리를 대신한다(목록은 DOM 에 남겨 스크롤 위치를 지킨다) + [목록으로].
   * Esc = 상세 닫기. 닫은 뒤 포커스는 부르는 쪽이 목록의 선택 행으로 돌린다(onclose 안에서).
   */
  let {
    open,
    detailLabel,
    onclose,
    list,
    detail,
  }: {
    open: boolean;
    detailLabel: string;
    onclose: () => void;
    list: Snippet;
    detail: Snippet;
  } = $props();

  const wide = new MediaQuery("min-width: 1440px");
</script>

<div class="split" class:open class:wide={wide.current}>
  <div class="list" hidden={open && !wide.current}>
    {@render list()}
  </div>
  {#if open}
    <section class="detail" aria-label={detailLabel} {@attach onEscape(onclose)}>
      {#if !wide.current}
        <div class="back">
          <Button kind="quiet" icon="chevron-left" onclick={onclose}>목록으로</Button>
        </div>
      {/if}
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
  .split.wide.open {
    grid-template-columns: minmax(0, 1fr) minmax(380px, 480px);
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
  .back {
    margin: 0 0 var(--sp-1) -8px;
  }
  @keyframes slide {
    from {
      opacity: 0;
      transform: translateX(12px);
    }
  }
</style>
