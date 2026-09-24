<script lang="ts">
  import { tick } from "svelte";
  import { fade, slide } from "svelte/transition";
  import Button from "./Button.svelte";
  import { onEscape } from "./keys";
  import { DUR, DUR_FAST, easeOut, ms } from "./motion";

  /**
   * 쓰기 행동의 인라인 2단 확인 — window.confirm/prompt 대신(B-1 #18).
   * 1단: [label] → 2단: 무엇이 바뀌는지(message) + [confirmLabel] [취소]. Esc = 취소, 포커스는 처음 버튼으로 돌아간다.
   * onconfirm 은 실패하면 **사유 문장**을, 성공하면 null 을 돌려준다. 실패 사유는 지우지 않고 그 자리에 둔다.
   * 모션: 2단 확인은 200ms 에 아래로 펼쳐지며 나타난다(밑의 내용이 한 번에 밀리지 않게). 닫힐 때는 바로 1단 버튼으로.
   */
  let {
    label,
    confirmLabel,
    busyLabel,
    message,
    disabled = false,
    kind = "secondary",
    onconfirm,
  }: {
    label: string;
    confirmLabel: string;
    busyLabel: string;
    message: string;
    disabled?: boolean;
    /** 1단 버튼 모양 — 화면의 주 행동(예: 가입 승인)이면 primary */
    kind?: "primary" | "secondary";
    onconfirm: () => Promise<string | null>;
  } = $props();

  let phase = $state<"idle" | "confirming" | "busy">("idle");
  let failure = $state<string | null>(null);
  let trigger = $state<HTMLElement | null>(null);
  let confirmButton = $state<HTMLElement | null>(null);
  const id = $props.id();

  async function open() {
    failure = null;
    phase = "confirming";
    await tick();
    confirmButton?.focus();
  }

  async function cancel() {
    phase = "idle";
    failure = null;
    await tick();
    trigger?.focus();
  }

  async function confirm() {
    phase = "busy";
    failure = null;
    const reason = await onconfirm();
    if (reason === null) {
      phase = "idle";
      await tick();
      trigger?.focus();
      return;
    }
    failure = reason;
    phase = "confirming";
    await tick();
    confirmButton?.focus();
  }
</script>

<div class="inline-confirm">
  {#if phase === "idle"}
    <Button {kind} bind:el={trigger} {disabled} onclick={open}>{label}</Button>
  {:else}
    <div
      class="ask"
      role="group"
      aria-labelledby="{id}-msg"
      in:slide={{ duration: ms(DUR), easing: easeOut }}
      {@attach onEscape(() => phase === "confirming" && void cancel())}
    >
      <p id="{id}-msg" class="message">{message}</p>
      <div class="row">
        <Button kind="primary" bind:el={confirmButton} busy={phase === "busy"} {busyLabel} onclick={confirm}>{confirmLabel}</Button>
        <Button kind="quiet" disabled={phase === "busy"} onclick={cancel}>취소</Button>
      </div>
      {#if failure}
        <p class="failure" role="alert" in:fade={{ duration: ms(DUR_FAST), easing: easeOut }}>{failure}</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .ask {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding: 12px;
    border-radius: var(--radius-md);
    /* 가만히 있는 회색 면 대신 얇은 테두리 — 회색 면은 가리킴(hover)에만(E-1) */
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule-strong);
  }
  .message {
    max-width: 70ch;
    text-wrap: pretty;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .failure {
    color: var(--danger);
    overflow-wrap: anywhere;
  }
</style>
