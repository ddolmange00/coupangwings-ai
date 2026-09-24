<script lang="ts">
  import type { Note, NoteReq } from "$lib/api/contract/partner";
  import { writeNote } from "$lib/api/partner";
  import { slide } from "svelte/transition";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
  import { DUR, easeOut, ms } from "$lib/ui/motion";

  /** S13 메모 — 상담 맥락에 최근 12개가 실린다. 0개면 입력칸만. 지우기 = 인라인 2단 확인 */
  let { initial }: { initial: Note[] } = $props();
  let saved = $state<Note[] | null>(null);
  const notes = $derived(saved ?? initial);
  let text = $state("");
  let tag = $state("");
  let editing = $state<{ id: string; text: string; tag: string } | null>(null);
  let busy = $state(false);
  let err = $state<string | null>(null);

  async function send(req: NoteReq): Promise<string | null> {
    busy = true;
    err = null;
    const r = await writeNote(req);
    busy = false;
    if (!r.ok) {
      err = r.reason;
      return r.reason;
    }
    saved = r.notes;
    return null;
  }
</script>

<section class="card" aria-label="메모">
  <h3>메모 <span class="sub">상담이 최근 12개를 함께 봅니다</span></h3>
  <form class="add" onsubmit={async (e) => { e.preventDefault(); if ((await send({ action: "add", text, tag })) === null) { text = ""; tag = ""; } }}>
    <textarea rows="2" bind:value={text} placeholder="기억해 둘 것 — 판단 근거·공급사 약속·다음에 할 일" aria-label="새 메모"></textarea>
    <div class="row">
      <input bind:value={tag} placeholder="꼬리표(선택)" maxlength="20" aria-label="꼬리표" />
      <Button kind="secondary" type="submit" disabled={!text.trim()} {busy} busyLabel="저장하는 중…">메모 추가</Button>
    </div>
  </form>
  {#if err}<p class="err" role="alert">{err}</p>{/if}
  <ul>
    {#each notes as n (n.id)}
      <!-- 메모 추가·지우기 — 200ms 에 펼쳐지고 접힌다 -->
      <li transition:slide={{ duration: ms(DUR), easing: easeOut }}>
        {#if editing?.id === n.id}
          <textarea rows="3" bind:value={editing.text} aria-label="메모 고치기"></textarea>
          <div class="row">
            <input bind:value={editing.tag} maxlength="20" aria-label="꼬리표" />
            <Button kind="quiet" onclick={() => (editing = null)}>취소</Button>
            <Button kind="secondary" disabled={!editing.text.trim()} {busy} busyLabel="저장하는 중…" onclick={async () => { if (editing && (await send({ action: "update", id: n.id, text: editing.text, tag: editing.tag })) === null) editing = null; }}>저장</Button>
          </div>
        {:else}
          <p class="text">{#if n.tag}<span class="tag">{n.tag}</span>{/if}{n.text}</p>
          <div class="row meta">
            <span class="sub" title={formatAsOf(n.updatedAt).full}>{formatAsOf(n.updatedAt).text}</span>
            <Button kind="quiet" onclick={() => (editing = { id: n.id, text: n.text, tag: n.tag })}>고치기</Button>
            <InlineConfirm label="지우기" confirmLabel="지우기 확정" busyLabel="지우는 중…" message="이 메모를 지웁니다. 되돌릴 수 없습니다." onconfirm={() => send({ action: "delete", id: n.id })} />
          </div>
        {/if}
      </li>
    {/each}
  </ul>
</section>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .add,
  li {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .row input {
    flex: 1 1 120px;
  }
  .meta {
    justify-content: flex-end;
  }
  .meta .sub {
    margin-right: auto;
  }
  textarea,
  input {
    padding: 6px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  textarea:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  ul {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    padding: 8px 0;
    border-top: var(--line);
  }
  .text {
    margin: 0;
    font-size: 14px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .tag {
    margin-right: 6px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .err {
    margin: 0;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
</style>
