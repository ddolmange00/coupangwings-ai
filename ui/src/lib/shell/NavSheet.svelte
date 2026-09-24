<script lang="ts">
  import Icon from "../ui/Icon.svelte";
  import BrandMark from "./BrandMark.svelte";
  import NavList from "./NavList.svelte";
  import WorkerBadge from "./WorkerBadge.svelte";

  /**
   * 좁은 화면(<768px) 메뉴 — 전체 높이 시트(A-2). 네이티브 <dialog>: 포커스 가두기·Esc 닫기를 브라우저가 맡는다.
   * 이름 바꾸기는 좁은 화면에서는 여기서 한다(상단 바는 "OO 님" 표시만).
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
    opacity: 1;
    transform: none;
    transition:
      opacity var(--dur) var(--ease-out-quart),
      transform var(--dur) var(--ease-out-quart),
      overlay var(--dur) allow-discrete,
      display var(--dur) allow-discrete;
  }
  .sheet:not([open]) {
    opacity: 0;
    transform: translateX(-12px);
  }
  @starting-style {
    .sheet[open] {
      opacity: 0;
      transform: translateX(-12px);
    }
  }
  .sheet::backdrop {
    background: var(--scrim);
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
