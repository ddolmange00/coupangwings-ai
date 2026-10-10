<script lang="ts">
  /**
   * 값 하나 복사 — 누르면 2초 동안 "복사됨"(글자로 되먹임, 색만으로 알리지 않는다). 클립보드를 못 쓰면 사유를 글자로.
   * 배대지 신청서·해외 판매처 주문서에 한 칸씩 붙여 넣는 일이 잦아 칸마다 단다.
   */
  let { value, label = "복사", what }: { value: string | null; label?: string; what: string } = $props();
  let state = $state<"idle" | "done" | "fail">("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy() {
    if (!value) return;
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(value);
      state = "done";
    } catch {
      state = "fail";
    }
    timer = setTimeout(() => (state = "idle"), 2000);
  }
</script>

<button type="button" class="copy" class:done={state === "done"} disabled={!value} aria-label="{what} {label}" onclick={() => void copy()}>
  <span aria-live="polite">{state === "done" ? "복사됨" : state === "fail" ? "복사 안 됨" : label}</span>
</button>

<style>
  .copy {
    flex: none;
    min-width: 56px;
    min-height: 32px;
    padding: 2px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      color var(--dur-hover) var(--ease-out-quart);
  }
  .copy:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .copy:active:not(:disabled) {
    transform: scale(0.98);
  }
  .copy.done {
    border-color: var(--ok);
    color: var(--ok);
  }
  .copy:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }
  @media (pointer: coarse), (max-width: 767.98px) {
    .copy {
      min-height: 44px;
      min-width: 64px;
    }
  }
</style>
