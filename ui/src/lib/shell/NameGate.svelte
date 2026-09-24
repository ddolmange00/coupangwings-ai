<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { RecentRes } from "../api/contract/session";
  import { fetchRecent, saveSession } from "../api/session";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import BrandMark from "./BrandMark.svelte";
  import { initialOf, submitName } from "./nameFlow";
  import { formatAsOf } from "./time";

  /**
   * 이름 게이트 — 이름 쿠키가 없을 때 모든 화면 대신 이것만(S0). 로그인이 아니다: 비밀번호·계정 없음.
   * 구조는 커밋 42e8943 의 WorkerName.tsx 그대로(최근 들어온 사람 한 번에 고르기 + 새 이름), 토큰·서체만 바꿨다.
   * 🔴 이 화면이 부르는 것은 #2(최근 사람)와 #3(저장)뿐 — 이름 전 데이터 요청 0건(S0 완료 조건 ①).
   * 🔴 서버의 거절 사유는 그대로 보여준다. 기록만 실패하면 사유를 세워 두고 [계속]을 기다린다.
   */
  let { onsaved }: { onsaved: () => Promise<void> } = $props();

  let recent = $state<RecentRes | null>(null);
  let value = $state("");
  let phase = $state<"idle" | "saving" | "entering">("idle");
  let pending = $state<{ name: string; from: "input" | "recent" } | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let input = $state<HTMLInputElement | null>(null);

  const busy = $derived(phase !== "idle");
  const rows = $derived(recent?.ok ? recent.rows : []);

  onMount(async () => {
    recent = await fetchRecent();
    if (rows.length === 0) {
      await tick();
      input?.focus();
    }
  });

  async function submit(name: string, from: "input" | "recent") {
    phase = "saving";
    pending = { name, from };
    error = null;
    notice = null;
    const outcome = await submitName(name, saveSession);
    if (outcome.kind === "rejected") {
      error = outcome.reason;
      phase = "idle";
      pending = null;
      return;
    }
    if (outcome.kind === "saved-with-notice") {
      notice = outcome.notice;
      phase = "idle";
      return;
    }
    phase = "entering";
    await onsaved();
  }

  async function acknowledge() {
    notice = null;
    phase = "entering";
    await onsaved();
  }

  function pendingText(): string {
    return phase === "entering" ? "들어가는 중…" : "확인 중…";
  }
</script>

<div class="gate">
  <div class="rise">
    <div class="brand">
      <BrandMark size={48} compact decorative />
      <p class="word">DDOL X <span class="accent">윙스</span></p>
      <p class="tagline">쿠팡 셀러 운영 작업대</p>
    </div>

    <section class="card" aria-labelledby="gate-title">
      <h1 id="gate-title">누구로 시작할까요?</h1>
      <p class="lead">비밀번호 없이 이름만 고르면 됩니다.</p>

      {#if recent === null}
        <div class="recent" aria-hidden="true">
          <Skeleton width="104px" height="18px" />
          <div class="list">
            <Skeleton height="56px" radius="var(--radius-md)" />
            <Skeleton height="56px" radius="var(--radius-md)" />
          </div>
        </div>
      {:else if rows.length > 0}
        <div class="recent">
          <p class="group-label" id="recent-label">최근 들어온 사람</p>
          <ul class="list" aria-labelledby="recent-label">
            {#each rows as person (person.name)}
              {@const mine = busy && pending?.from === "recent" && pending.name === person.name}
              <li>
                <button type="button" class="person" disabled={busy} onclick={() => submit(person.name, "recent")}>
                  <span class="initial" aria-hidden="true">{initialOf(person.name)}</span>
                  <span class="who">
                    <span class="name">{person.name}</span>
                    <span class="seen">{mine ? pendingText() : `마지막 접속 ${formatAsOf(person.lastSeenAt).text}`}</span>
                  </span>
                  <span class="go"><Icon name="chevron-right" /></span>
                </button>
              </li>
            {/each}
          </ul>
          <div class="or" aria-hidden="true"><span></span>또는 새 이름으로<span></span></div>
        </div>
      {/if}

      <form
        novalidate
        onsubmit={(event) => {
          event.preventDefault();
          void submit(value, "input");
        }}
      >
        <label for="gate-name">이름</label>
        <input
          id="gate-name"
          bind:this={input}
          bind:value
          autocomplete="name"
          maxlength={20}
          placeholder="예: 이정민"
          aria-invalid={error !== null}
          aria-describedby={error ? "gate-error gate-help" : "gate-help"}
          disabled={busy}
        />
        <p id="gate-help" class="help">화면 위에 표시되고 작업 기록에 남습니다.</p>
        {#if error}
          <p id="gate-error" class="error" role="alert"><Icon name="alert" size={18} />{error}</p>
        {/if}
        <div class="submit">
          <Button
            kind="primary"
            type="submit"
            full
            disabled={busy || value.trim() === ""}
            busy={busy && pending?.from === "input"}
            busyLabel={pendingText()}
          >
            들어가기
          </Button>
        </div>
      </form>

      {#if notice}
        <p class="notice" role="alert">
          {notice}
          <Button kind="quiet" onclick={acknowledge}>계속</Button>
        </p>
      {/if}
      {#if recent && !recent.ok}
        <p class="recent-fail" role="status">최근 들어온 사람을 불러오지 못했습니다 — {recent.reason}</p>
      {/if}
    </section>

    <p class="foot">Tailscale 비공개 링크로만 열리는 작업대입니다.</p>
  </div>
</div>

<style>
  .gate {
    display: flex;
    min-height: 100dvh;
    align-items: center;
    justify-content: center;
    padding: var(--sp-3) 16px;
  }
  /* 카드가 제자리에 한 번 올라앉는다(globals.css name-gate-rise 계승, 220ms). 보이는 상태가 기본값. */
  .rise {
    width: 100%;
    max-width: 400px;
    animation: rise 220ms var(--ease-out-quart) both;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  .brand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-1);
    margin-bottom: var(--sp-3);
    text-align: center;
  }
  .word {
    font-weight: 600;
    line-height: 1.2;
  }
  .accent {
    color: var(--accent);
  }
  .tagline {
    color: var(--ink-2);
    margin-top: -4px;
  }

  .card {
    display: flex;
    flex-direction: column;
    padding: var(--sp-3);
    border: var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
  h1 {
    font-size: var(--fs-title);
    line-height: var(--lh-title);
    font-weight: 700;
  }
  .lead {
    margin-top: var(--sp-1);
    color: var(--ink-2);
  }

  .recent {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin-top: var(--sp-3);
  }
  .group-label {
    font-weight: 500;
    color: var(--ink-2);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .person {
    display: flex;
    width: 100%;
    min-height: 56px;
    align-items: center;
    gap: 12px;
    padding: var(--sp-1) 12px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
    text-align: start;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-out-quart),
      border-color var(--dur-fast) var(--ease-out-quart);
  }
  .person:hover {
    border-color: var(--accent);
    background: var(--accent-tint);
  }
  .person:disabled {
    cursor: wait;
    opacity: 0.6;
  }
  .initial {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: var(--radius-md);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-weight: 600;
  }
  .person:hover .initial {
    background: var(--surface);
  }
  .who {
    display: flex;
    min-width: 0;
    flex: 1;
    flex-direction: column;
  }
  .name {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .seen {
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }
  .go {
    color: var(--ink-2);
    transition: transform var(--dur-fast) var(--ease-out-quart);
  }
  .person:hover .go {
    color: var(--accent);
    transform: translateX(2px);
  }
  .or {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: var(--sp-2) 0 var(--sp-1);
    color: var(--ink-2);
  }
  .or span {
    height: 1px;
    flex: 1;
    background: var(--rule);
  }

  form {
    display: flex;
    flex-direction: column;
    margin-top: var(--sp-3);
  }
  .recent + form {
    margin-top: 0;
  }
  label {
    font-weight: 500;
  }
  input {
    min-height: 44px;
    margin-top: var(--sp-1);
    padding: 0 12px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-size: 16px; /* 16px 미만이면 iOS 가 입력 때 화면을 확대한다 */
    transition: border-color var(--dur-fast) var(--ease-out-quart);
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
  input:disabled {
    opacity: 0.6;
  }
  .help {
    margin-top: var(--sp-1);
    color: var(--ink-2);
  }
  .error {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    margin-top: var(--sp-1);
    color: var(--danger);
  }
  .error :global(svg) {
    margin-top: 3px;
  }
  .submit {
    margin-top: var(--sp-2);
  }
  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    margin-top: var(--sp-2);
    padding: var(--sp-1) 12px;
    border-radius: var(--radius-md);
    background: var(--warn-tint);
    color: var(--warn);
  }
  .recent-fail {
    margin-top: var(--sp-2);
    color: var(--warn);
  }
  .foot {
    margin-top: var(--sp-3);
    color: var(--ink-2);
    text-align: center;
  }
</style>
