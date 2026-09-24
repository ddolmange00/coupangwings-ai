<script lang="ts">
  import { resolve } from "$app/paths";
  import { fade } from "svelte/transition";
  import type { ChatMessage, LlmStatusRes } from "$lib/api/contract/partner";
  import { streamChat } from "$lib/api/partner";
  import Button from "$lib/ui/Button.svelte";
  import { DUR_FAST, easeOut, ms } from "$lib/ui/motion";
  import { SUGGESTIONS } from "./labels";

  /**
   * S13 상담 — 스트리밍 · 엔진 표기(로컬/Claude 폴백) · 제안 질문. 대화는 저장하지 않는다(이 화면을 떠나면 사라진다).
   * 🔴 LLM 연결 안 됨 → 사유 + 설정 링크(주인) / "대표님께"(동업자). 대화 실패 → 원문 사유, 받은 데까지는 남긴다.
   */
  type LlmOk = Extract<LlmStatusRes, { ok: true }>;
  let { llm, llmReason, owner }: { llm: LlmOk | null; llmReason: string | null; owner: boolean } = $props();

  type Turn = ChatMessage & { engine?: string; error?: string };
  let turns = $state<Turn[]>([]);
  let draft = $state("");
  let busy = $state(false);
  let ctl: AbortController | null = null;
  let logEl = $state<HTMLElement | null>(null);

  const engineText = (provider: string | null, model: string | null) =>
    provider === "ollama" ? `로컬 · ${model ?? "모델 —"}` : provider === "anthropic" ? `Claude(폴백) · ${model ?? ""}` : "엔진 모름";
  const usable = $derived(llm?.available ?? false);

  function scrollDown() {
    queueMicrotask(() => logEl?.scrollTo({ top: logEl.scrollHeight }));
  }
  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    draft = "";
    const history: ChatMessage[] = [...turns.filter((t) => !t.error).map(({ role, content }) => ({ role, content })), { role: "user", content: q }];
    turns = [...turns, { role: "user", content: q }, { role: "assistant", content: "" }];
    const at = turns.length - 1;
    busy = true;
    ctl = new AbortController();
    scrollDown();
    const r = await streamChat(
      history,
      (chunk) => {
        const t = turns[at];
        if (t) t.content += chunk;
        scrollDown();
      },
      ctl.signal,
    );
    busy = false;
    ctl = null;
    const t = turns[at];
    if (!t) return;
    if (r.ok) t.engine = engineText(r.provider, r.model);
    else {
      t.content = r.partial;
      t.error = r.reason;
    }
    scrollDown();
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void ask(draft);
    }
  }
</script>

<section class="chat" aria-label="상담">
  <header class="head">
    <h3>상담</h3>
    {#if llm?.available}
      <span class="engine" title={llm.reason ?? ""}>{engineText(llm.provider, llm.model)}{#if llm.provider === "anthropic" && llm.reason}<span class="sub"> — 로컬 대신: {llm.reason}</span>{/if}</span>
    {/if}
    {#if turns.length}<Button kind="quiet" disabled={busy} onclick={() => (turns = [])}>대화 비우기</Button>{/if}
  </header>

  {#if !usable}
    <div class="down" role="alert">
      <b>AI 연결 안 됨</b>
      <span>{llm?.reason ?? llmReason ?? "사용 가능한 LLM 이 없습니다"}</span>
      {#if owner}<a href="{resolve('/settings')}?tab=keys">설정에서 연결 확인</a>{:else}<span class="sub">대표님께 AI 연결을 부탁하십시오. 로드맵·메모는 그대로 쓸 수 있습니다.</span>{/if}
    </div>
  {/if}

  <div class="log" bind:this={logEl} aria-live="polite">
    {#if turns.length === 0}
      <p class="sub">지금 데이터(연결 상태·30일 매출·목표·소싱 후보·로드맵·메모)를 근거로 답합니다. 없는 수치는 "미확인"이라고 합니다. 대화는 저장하지 않습니다.</p>
      <div class="sugs">
        {#each SUGGESTIONS as s (s.label)}
          <button type="button" class="sug" disabled={!usable || busy} onclick={() => void ask(s.question(new Date()))}>{s.label}</button>
        {/each}
      </div>
    {/if}
    {#each turns as t, i (i)}
      <!-- 새 말차례는 150ms 에 나타난다(대화 비우기는 바로 지운다) -->
      <div class="turn {t.role}" in:fade={{ duration: ms(DUR_FAST), easing: easeOut }}>
        {#if t.role === "assistant" && busy && i === turns.length - 1 && !t.content}
          <p class="wait">답을 만드는 중…</p>
        {:else if t.content}
          <p class="text">{t.content}</p>
        {/if}
        {#if t.error}<p class="err">{t.content ? "여기까지 받았습니다 — " : ""}{t.error}</p>{/if}
        {#if t.engine}<span class="sub">{t.engine}</span>{/if}
      </div>
    {/each}
  </div>

  <form class="ask" onsubmit={(e) => { e.preventDefault(); void ask(draft); }}>
    <textarea rows="2" bind:value={draft} {onkeydown} placeholder={usable ? "무엇이든 물어보십시오 — Enter 보내기 · Shift+Enter 줄바꿈" : "AI 연결 뒤에 쓸 수 있습니다"} disabled={!usable} aria-label="질문"></textarea>
    {#if busy}
      <Button kind="secondary" onclick={() => ctl?.abort()}>멈추기</Button>
    {:else}
      <Button kind="primary" type="submit" disabled={!usable || !draft.trim()}>보내기</Button>
    {/if}
  </form>
</section>

<style>
  .chat {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
    height: calc(100dvh - var(--head-h, 56px) - 72px);
    min-height: 480px;
    padding: 12px 16px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
  }
  .engine {
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .head :global(button) {
    margin-left: auto;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .down {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .down a {
    color: var(--accent-strong);
  }
  .log {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 2px;
  }
  .sugs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sug {
    min-height: 36px;
    padding: 0 14px;
    border: 1px solid var(--accent-line);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--accent-strong);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .sug:hover:not(:disabled) {
    background: var(--accent-tint);
    font-weight: 700;
  }
  .sug:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .turn {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 88%;
  }
  .turn.user {
    align-self: flex-end;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    background: var(--surface-2);
  }
  .turn.assistant {
    align-self: flex-start;
  }
  .text {
    margin: 0;
    font-size: 14px;
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .wait {
    margin: 0;
    color: var(--accent-strong);
    font-size: 13px;
  }
  .err {
    margin: 0;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .ask {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  textarea {
    flex: 1;
    min-width: 0;
    padding: 8px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
    resize: vertical;
  }
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  @media (max-width: 1023.98px) {
    .chat {
      height: auto;
      min-height: 0;
    }
    .log {
      max-height: 60dvh;
    }
  }
</style>
