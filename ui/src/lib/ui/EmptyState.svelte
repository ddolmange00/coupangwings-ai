<script lang="ts" module>
  import type { Snippet } from "svelte";

  /**
   * 빈 상태 5종(B-10) — 원인마다 모양·필수 요소가 다르다. 문구는 쓰는 자리가 **매번 직접** 넣는다
   * (기본 문구가 없다 — 한 문구를 여러 원인에 재사용하지 못하게, W18).
   *   first-use    첫 사용: 무엇을 하면 채워지는지 + 행동(선택)
   *   filter-zero  필터 0건: 조건을 지우는 버튼 필수
   *   fetch-failed 조회 실패: 서버 사유 원문 필수 + [다시 조회](선택)
   *   disconnected 연결 안 됨: 연결 사유 원문 필수 + [다시 연결](선택)
   *   needs-setup  설정 필요: 설정하러 갈 링크 필수
   */
  export type EmptyProps =
    | { kind: "first-use"; title: string; body?: string; action?: Snippet }
    | { kind: "filter-zero"; title: string; body?: string; onclear: () => void; clearLabel: string }
    | { kind: "fetch-failed"; title: string; reason: string; onretry?: () => void; retryLabel?: string }
    | { kind: "disconnected"; title: string; reason: string; onretry?: () => void; retryLabel?: string }
    | { kind: "needs-setup"; title: string; body?: string; href: string; linkLabel: string; reload?: boolean };
</script>

<script lang="ts">
  import { fade } from "svelte/transition";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";
  import { DUR_FAST, easeOut, ms } from "./motion";

  let props: EmptyProps = $props();

  const ICON: Record<EmptyProps["kind"], IconName> = {
    "first-use": "inbox",
    "filter-zero": "filter",
    "fetch-failed": "alert",
    disconnected: "plug",
    "needs-setup": "sliders",
  };
  const alerting = $derived(props.kind === "fetch-failed" || props.kind === "disconnected");
</script>

<!-- 화면을 처음 그릴 때는 바로, 필터·조회 결과로 바뀌어 나타날 때만 150ms 에 나타난다(Svelte 지역 전환) -->
<div class="empty {props.kind}" role={alerting ? "alert" : "status"} in:fade={{ duration: ms(DUR_FAST), easing: easeOut }}>
  <span class="glyph"><Icon name={ICON[props.kind]} /></span>
  <div class="text">
    <p class="title">{props.title}</p>
    {#if props.kind === "fetch-failed" || props.kind === "disconnected"}
      <p class="reason">{props.reason}</p>
    {:else if props.body}
      <p class="body">{props.body}</p>
    {/if}
    <div class="actions">
      {#if props.kind === "first-use" && props.action}
        {@render props.action()}
      {:else if props.kind === "filter-zero"}
        <Button kind="secondary" onclick={props.onclear}>{props.clearLabel}</Button>
      {:else if (props.kind === "fetch-failed" || props.kind === "disconnected") && props.onretry}
        <Button kind="secondary" onclick={props.onretry}>{props.retryLabel ?? (props.kind === "disconnected" ? "다시 연결" : "다시 조회")}</Button>
      {:else if props.kind === "needs-setup"}
        <Button kind="primary" href={props.href} reload={props.reload}>{props.linkLabel}</Button>
      {/if}
    </div>
  </div>
</div>

<style>
  .empty {
    display: flex;
    gap: var(--sp-2);
    align-items: flex-start;
    padding: var(--sp-3) var(--sp-2);
    max-width: 70ch;
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: var(--radius-md);
    background: var(--surface-2);
    color: var(--ink-2);
  }
  .fetch-failed .glyph,
  .disconnected .glyph {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .needs-setup .glyph {
    background: var(--accent-tint);
    color: var(--accent-strong);
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
    padding-top: 6px;
  }
  .title {
    font-weight: 600;
  }
  .body {
    color: var(--ink-2);
    text-wrap: pretty;
  }
  .reason {
    color: var(--ink);
    text-wrap: pretty;
    overflow-wrap: anywhere;
  }
  .actions:empty {
    display: none;
  }
</style>
