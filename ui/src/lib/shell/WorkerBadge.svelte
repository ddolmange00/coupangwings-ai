<script lang="ts">
  import { tick } from "svelte";
  import { saveSession } from "../api/session";
  import Button from "../ui/Button.svelte";
  import { onEscape } from "../ui/keys";
  import { initialOf, submitName } from "./nameFlow";

  /**
   * "OO 님" + 이름 바꾸기(S0) — 이름 표시·바꾸기는 여기 한 곳(겹침 검사: WorkerName.tsx WorkerBadge 계승).
   * rename = false 면 표시만(좁은 화면 상단 바 — 바꾸기는 메뉴 시트 안에서).
   */
  let { name, rename = true, onsaved }: { name: string; rename?: boolean; onsaved: () => Promise<void> } = $props();

  let editing = $state(false);
  let value = $state("");
  let saving = $state(false);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let input = $state<HTMLInputElement | null>(null);
  let opener = $state<HTMLElement | null>(null);

  async function start() {
    editing = true;
    value = "";
    error = null;
    notice = null;
    await tick();
    input?.focus();
  }

  async function cancel() {
    editing = false;
    await tick();
    opener?.focus();
  }

  async function submit() {
    saving = true;
    error = null;
    const outcome = await submitName(value, saveSession);
    saving = false;
    if (outcome.kind === "rejected") {
      error = outcome.reason;
      return;
    }
    if (outcome.kind === "saved-with-notice") {
      notice = outcome.notice;
      return;
    }
    editing = false;
    await onsaved();
  }

  async function acknowledge() {
    notice = null;
    editing = false;
    await onsaved();
  }
</script>

{#if editing}
  <form
    class="edit"
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
    {@attach onEscape(() => void cancel())}
  >
    <input
      bind:this={input}
      bind:value
      maxlength={20}
      placeholder={name}
      aria-label="바꿀 이름"
      aria-invalid={error !== null}
      disabled={saving || notice !== null}
    />
    <Button kind="primary" type="submit" busy={saving} busyLabel="저장 중…" disabled={value.trim() === "" || notice !== null}>
      저장
    </Button>
    <Button kind="quiet" onclick={cancel} disabled={saving}>취소</Button>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if notice}
      <p class="notice" role="alert">{notice} <Button kind="quiet" onclick={acknowledge}>계속</Button></p>
    {/if}
  </form>
{:else}
  <div class="badge">
    <span class="initial" aria-hidden="true">{initialOf(name)}</span>
    <span class="name">{name} 님</span>
    {#if rename}
      <Button kind="quiet" bind:el={opener} onclick={start}>이름 바꾸기</Button>
    {/if}
  </div>
{/if}

<style>
  .badge {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .initial {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    flex: none;
    border-radius: var(--radius-md);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: var(--fs-table);
    font-weight: 600;
  }
  .name {
    overflow: hidden;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .edit {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  input {
    width: 160px;
    min-height: var(--control-h);
    padding: 0 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-size: 16px;
  }
  input::placeholder {
    color: var(--ink-3);
  }
  input:focus-visible {
    border-color: var(--accent);
    outline-offset: 0;
  }
  input[aria-invalid="true"] {
    border-color: var(--danger);
  }
  .error {
    flex-basis: 100%;
    color: var(--danger);
  }
  .notice {
    flex-basis: 100%;
    color: var(--warn);
  }
</style>
