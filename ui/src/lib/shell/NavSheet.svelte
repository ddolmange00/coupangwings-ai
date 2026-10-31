<script lang="ts">
  import Icon from "../ui/Icon.svelte";
  import NavList from "./NavList.svelte";
  import WorkerBadge from "./WorkerBadge.svelte";

  /**
   * 좁은 화면(<768px) 더보기 — 아래에서 올라오는 시트(A-2, 2026-10-10). 아래 탭 막대 [더보기]가 연다.
   * 내용: 탭 막대에 없는 메뉴(exclude 로 뺀 나머지, 묶음 이름 그대로) + 이름 바꾸기(상단 바는 "OO 님" 표시만).
   * 탭 막대를 숨긴 작업 화면에서는 상단 바 [메뉴]가 열고 exclude 가 비어 전체 메뉴가 보인다.
   * 네이티브 <dialog>: 포커스 가두기·Esc 닫기를 브라우저가 맡는다.
   * 모션: 시트는 아래 가장자리에서 제 높이만큼 올라오고(240ms) 같은 길로 내려간다(200ms) · 배경 막은 함께 옅어진다.
   * <dialog>(최상위 층)라 Svelte 전환 대신 CSS @starting-style + allow-discrete 로 연다 — showModal/close 와 맞물린다.
   */
  let {
    open = $bindable(false),
    name,
    role,
    exclude = [],
    onsaved,
  }: { open?: boolean; name: string; role: "owner" | "partner"; exclude?: readonly string[]; onsaved: () => Promise<void> } = $props();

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
  aria-label={exclude.length ? "더보기" : "메뉴"}
  onclose={() => (open = false)}
  onclick={(event) => {
    // 시트 바깥(배경)을 누르면 닫는다 — 이벤트 대상이 dialog 자신일 때만
    if (event.target === dialog) open = false;
  }}
>
  <div class="inner">
    <div class="head">
      <p class="title">{exclude.length ? "더보기" : "메뉴"}</p>
      <button type="button" class="close" aria-label="메뉴 닫기" onclick={() => (open = false)}>
        <Icon name="close" />
      </button>
    </div>
    <nav aria-label={exclude.length ? "더보기 메뉴" : "주 메뉴"} class="items">
      <NavList {role} {exclude} sidebarOnly={false} onnavigate={() => (open = false)} />
    </nav>
    <div class="me">
      <WorkerBadge {name} {role} {onsaved} />
    </div>
  </div>
</dialog>

<style>
  .sheet {
    width: 100%;
    max-width: 560px;
    height: auto;
    max-height: min(88dvh, 720px);
    margin: auto auto 0;
    padding: 0;
    border: 0;
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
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
    transform: translateY(100%);
  }
  @starting-style {
    .sheet[open] {
      transform: translateY(100%);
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
    max-height: inherit;
    padding: 8px 8px max(12px, env(safe-area-inset-bottom));
  }
  /* 끌어내리는 손잡이처럼 보이는 표시 — 닫기는 [닫기]·배경·Esc 가 맡는다(장식) */
  .inner::before {
    content: "";
    align-self: center;
    width: 36px;
    height: 4px;
    margin-bottom: 8px;
    border-radius: var(--radius-pill);
    background: var(--rule-strong);
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 0 0 12px;
    margin-bottom: var(--sp-2);
  }
  .title {
    font-size: var(--fs-section);
    font-weight: 700;
    line-height: var(--lh-section);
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
