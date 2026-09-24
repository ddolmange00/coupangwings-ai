<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import { slide } from "svelte/transition";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import { DUR, easeOut, ms } from "../ui/motion";
  import { bandLines, foldProgress, progressRatio } from "./band";
  import type { StatusStream } from "./statusStream.svelte";
  import { formatAsOf } from "./time";

  /**
   * 상태 띠(S0) — 상단 바 바로 아래, 흐름 안(패널을 덮지 않는다 · SP-STATUS-ANNUNCIATOR).
   * 평상 = 숨김(자리 0) · 진행 = 작업마다 1줄(많으면 "외 N건"으로 접음) · 실패 = 주의색 + [확인] · 끊김 = 1줄.
   * 확인한 실패는 이 브라우저에 기억해 새로고침 뒤에도 다시 띄우지 않는다(같은 실패 열쇠만 — 새 실패는 다시 뜬다).
   * 모션: 띠·줄은 200ms 에 위아래로 펼쳐지고 접힌다(본문이 한 번에 튀지 않게). 진행 막대는 값이 바뀔 때만
   * CSS transform 전환 200ms 로 따라간다(처음 그릴 때는 바로 제 값 — 합성 스레드에서 돌아 SSE 갱신 중에도 끊기지 않는다).
   */
  let { stream }: { stream: StatusStream } = $props();

  const ACK_KEY = "ddolx.band.acked";
  const MAX_PROGRESS = 3;

  function loadAcked(): string[] {
    try {
      const raw = localStorage.getItem(ACK_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
      // 저장소를 못 쓰는 브라우저(사생활 모드 등) — 확인이 이 탭에서만 유지된다. 실패 자체는 계속 보인다.
      return [];
    }
  }

  const acked = new SvelteSet<string>(loadAcked());
  let expanded = $state(false);

  function acknowledge(key: string) {
    acked.add(key);
    try {
      localStorage.setItem(ACK_KEY, JSON.stringify([...acked].slice(-20)));
    } catch {
      // 위와 같음 — 이 탭에서는 이미 숨겼다.
    }
  }

  const lines = $derived(bandLines(stream.conn, stream.status, acked));
  const folded = $derived(foldProgress(lines, MAX_PROGRESS, expanded));

  function count(n: number | null): string {
    return n === null ? "—" : n.toLocaleString("ko-KR");
  }
</script>

{#if lines.length > 0}
  <div class="band" transition:slide={{ duration: ms(DUR), easing: easeOut }}>
    {#each folded.visible as line (line.key)}
      <!-- 줄마다 감싸는 칸 — 전환은 each 바로 아래 요소에 걸어야 줄이 들고 날 때 돈다 -->
      <div transition:slide={{ duration: ms(DUR), easing: easeOut }}>
        {#if line.kind === "progress"}
          {@const ratio = progressRatio(line.done, line.total)}
          <div class="line progress">
            <span class="state">진행 중</span>
            <span class="what">
              <span class="label">{line.label}</span>
              {#if line.target}<span class="target">‘{line.target}’</span>{/if}
              {#if line.phase}<span class="sep">·</span><span>{line.phase}</span>{/if}
            </span>
            {#if line.total !== null}
              <span class="count num">{count(line.done)}/{count(line.total)}</span>
            {/if}
            {#if ratio !== null}
              <span class="meter" role="progressbar" aria-label="{line.label} 진행" aria-valuemin={0} aria-valuemax={line.total} aria-valuenow={line.done}>
                <span class="fill" style:transform="scaleX({ratio})"></span>
              </span>
            {/if}
            {#if line.failed !== null && line.failed > 0}
              <span class="failed num">실패 {count(line.failed)}</span>
            {/if}
            {#if line.current}<span class="current">지금: {line.current}</span>{/if}
          </div>
        {:else if line.kind === "failed"}
          <div class="line alert" role="alert">
            <Icon name="alert" size={18} />
            <span class="state">실패</span>
            <span class="what">
              <span class="label">{line.label}</span>{#if line.target}<span class="target">‘{line.target}’</span>{/if}
              <span class="reason">— {line.reason}</span>
              {#if line.at}<span class="at">{formatAsOf(line.at).text}</span>{/if}
            </span>
            <Button kind="quiet" onclick={() => acknowledge(line.key)}>확인</Button>
          </div>
        {:else if line.kind === "status-failed"}
          <div class="line alert" role="alert">
            <Icon name="alert" size={18} />
            <span class="state">상태 확인 실패</span>
            <span class="what"><span class="reason">— {line.reason}</span></span>
          </div>
        {:else}
          <div class="line alert" role="alert">
            <Icon name="plug" size={18} />
            <span class="state">실시간 연결 끊김</span>
            {#if line.closed}
              <span class="what"><span class="reason">— 서버가 연결을 닫았습니다. 진행 상황이 갱신되지 않습니다</span></span>
              <Button kind="quiet" onclick={() => stream.reconnect()}>다시 연결</Button>
            {:else}
              <span class="what"><span class="reason">· 다시 연결 중</span></span>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
    {#if folded.hiddenCount > 0 || expanded}
      <div class="line more">
        {#if folded.hiddenCount > 0}
          <span>외 {folded.hiddenCount}건 진행 중</span>
          <Button kind="quiet" onclick={() => (expanded = true)}>모두 보기</Button>
        {:else}
          <Button kind="quiet" onclick={() => (expanded = false)}>접기</Button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .band {
    display: flex;
    flex-direction: column;
    border-bottom: var(--line);
    background: var(--surface);
    font-size: var(--fs-table);
  }
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 12px;
    row-gap: 2px;
    min-height: 40px;
    padding: 4px var(--sp-3);
  }
  .band > * + * {
    border-top: var(--line);
  }
  .state {
    font-weight: 600;
    white-space: nowrap;
  }
  /* 역할 "진행" — 보라 틴트 띠 + 보라 막대 */
  .progress {
    background: var(--accent-tint);
  }
  .progress .state {
    color: var(--accent-strong);
    font-weight: 700;
  }
  .progress .meter {
    background: var(--accent-line);
  }
  .what {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 6px;
    min-width: 0;
  }
  .label {
    font-weight: 500;
  }
  .target {
    color: var(--ink);
  }
  .sep {
    color: var(--ink-3);
  }
  .count,
  .at {
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }
  .meter {
    position: relative;
    width: 72px;
    height: 6px;
    overflow: hidden;
    border-radius: var(--radius-pill);
    background: var(--rule);
  }
  .fill {
    position: absolute;
    inset: 0;
    background: var(--accent);
    transform-origin: left center;
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .failed {
    color: var(--danger);
  }
  .current {
    min-width: 0;
    overflow: hidden;
    color: var(--ink-2);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .alert {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .alert .label,
  .alert .target {
    color: var(--warn);
  }
  .reason {
    overflow-wrap: anywhere;
  }
  .more {
    color: var(--ink-2);
  }
  @media (max-width: 767.98px) {
    .line {
      padding: 4px 16px;
    }
    .current {
      display: none;
    }
  }
</style>
