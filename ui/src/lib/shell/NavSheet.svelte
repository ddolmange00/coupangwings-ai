<script lang="ts">
  import Icon from "../ui/Icon.svelte";
  import BrandMark from "./BrandMark.svelte";
  import NavList from "./NavList.svelte";
  import WorkerBadge from "./WorkerBadge.svelte";

  /**
   * 좁은 화면(<768px) 메뉴 — 전체 높이 시트(A-2). 네이티브 <dialog>: 포커스 가두기·Esc 닫기를 브라우저가 맡는다.
   * 이름 바꾸기는 좁은 화면에서는 여기서 한다(상단 바는 "OO 님" 표시만).
   * 모션: 시트는 왼쪽 가장자리에서 제 폭만큼 밀려 들어오고(240ms) 같은 길로 나간다(200ms) · 배경 막은 함께 옅어진다.
   * <dialog>(최상위 층)라 Svelte 전환 대신 CSS @starting-style + allow-discrete 로 연다 — showModal/close 와 맞물린다.
   */
  let {
    open = $bindable(false),
    name,
    role,
    onsaved,
  }: { open?: boolean; name: string; role: "owner" | "partner"; onsaved: () => Promise<void> } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  class="sheet"
  aria-label="메뉴"
  onclose={() => (open = false)}
  onclick={(event) => {
    // 시트 바깥(배경)을 누르면 닫는다 — 이벤트 대상이 dialog 자신일 때만
    if (event.target === dialog) open = false;
  }}
>
  <div class="inner">
    <div class="head">
      <BrandMark size={28} />
      <button type="button" class="close" aria-label="메뉴 닫기" onclick={() => (open = false)}>
        <Icon name="close" />
      </button>
    </div>
    <nav aria-label="주 메뉴" class="items">
      <NavList {role} onnavigate={() => (open = false)} />
    </nav>
    <div class="me">
      <WorkerBadge {name} {role} {onsaved} />
    </div>
  </div>
</dialog>

<style>
  .sheet {
    width: min(320px, 88vw);
    max-width: none;
    height: 100dvh;
    max-height: none;
    margin: 0 auto 0 0;
    padding: 0;
    border: 0;
    border-radius: 0 var(--radius-lg) var(--radius-lg) 0;
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--shadow-layer);
    transform: none;
    /* 나갈 때(닫힘) — 들어올 때보다 짧게 */
    transition:
      transform var(--dur) var(--ease-out-quart),
      overlay var(--dur) allow-discrete,
      display var(--dur) allow-discrete;
  }
  .sheet[open] {
    transition-duration: 240ms;
  }
  .sheet:not([open]) {
    transform: translateX(-100%);
  }
  @starting-style {
    .sheet[open] {
      transform: translateX(-100%);
    }
  }
  .sheet::backdrop {
    background: var(--scrim);
    opacity: 1;
    transition:
      opacity var(--dur) var(--ease-out-quart),
      overlay var(--dur) allow-discrete,
      display var(--dur) allow-discrete;
  }
  .sheet:not([open])::backdrop {
    opacity: 0;
  }
  @starting-style {
    .sheet[open]::backdrop {
      opacity: 0;
    }
  }
  /* ::backdrop 은 app.css 의 전역 움직임 줄이기 규칙(*)에 걸리지 않는다 */
  @media (prefers-reduced-motion: reduce) {
    .sheet::backdrop {
      transition: none;
    }
  }
  :global(html:has(dialog.sheet[open])) {
    overflow: hidden;
  }
  .inner {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding: 12px 8px max(12px, env(safe-area-inset-bottom));
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 0 0 6px;
    margin-bottom: var(--sp-2);
  }
  .close {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-2);
    cursor: pointer;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      transform var(--dur-press) var(--ease-out-quart);
  }
  .close:active {
    transform: scale(0.96);
  }
  .close:hover {
    background: var(--surface-2);
  }
  .items {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  .me {
    padding: var(--sp-2) 12px 0;
    border-top: var(--line);
  }
</style>
