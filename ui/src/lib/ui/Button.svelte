<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons";

  /**
   * 버튼 3종(B-1 #16) — 주(화면당 1개의 다음 행동) · 보조(나머지 행동) · 조용한(취소·펼치기·되돌리기).
   * href 가 있으면 링크로 그린다. reload = 이 앱 밖(옛 Next 화면)으로 가는 전체 이동.
   * busy = 처리 중: 누를 수 없고 busyLabel 로 바뀐다(가운데 스피너 대신 글자 — B-7).
   */
  type Props = {
    kind?: "primary" | "secondary" | "quiet";
    href?: string;
    reload?: boolean;
    type?: "button" | "submit";
    disabled?: boolean;
    busy?: boolean;
    busyLabel?: string;
    icon?: IconName;
    iconEnd?: IconName;
    full?: boolean;
    el?: HTMLElement | null;
    onclick?: (event: MouseEvent) => void;
    children: Snippet;
  } & Omit<HTMLButtonAttributes & HTMLAnchorAttributes, "type" | "onclick" | "children" | "href">;

  let {
    kind = "secondary",
    href,
    reload = false,
    type = "button",
    disabled = false,
    busy = false,
    busyLabel,
    icon,
    iconEnd,
    full = false,
    el = $bindable(null),
    onclick,
    children,
    ...rest
  }: Props = $props();
</script>

{#snippet inner()}
  {#if icon}<Icon name={icon} size={18} />{/if}
  <span class="label">
    {#if busy && busyLabel}{busyLabel}{:else}{@render children()}{/if}
  </span>
  {#if iconEnd}<Icon name={iconEnd} size={16} />{/if}
{/snippet}

{#if href && !disabled}
  <a
    bind:this={el}
    {href}
    class="btn {kind}"
    class:full
    data-sveltekit-reload={reload ? "" : undefined}
    {onclick}
    {...rest}
  >
    {@render inner()}
  </a>
{:else}
  <button
    bind:this={el}
    {type}
    class="btn {kind}"
    class:full
    disabled={disabled || busy}
    aria-busy={busy || undefined}
    {onclick}
    {...rest}
  >
    {@render inner()}
  </button>
{/if}

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-icon);
    min-height: var(--control-h);
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    font-size: var(--fs-body);
    font-weight: 500;
    line-height: 1.2;
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      border-color var(--dur-hover) var(--ease-out-quart),
      color var(--dur-hover) var(--ease-out-quart),
      transform var(--dur-press) var(--ease-out-quart);
  }
  /* 누름 되먹임 — 누르는 순간 살짝 눌린다(누를 수 없는 버튼은 제외) */
  .btn:active:not(:disabled) {
    transform: scale(0.98);
  }
  .full {
    display: flex;
    width: 100%;
  }
  .label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .primary {
    background: var(--accent);
    color: var(--canvas);
  }
  .primary:hover {
    background: var(--accent-strong);
    font-weight: 700;
  }
  .primary:active {
    background: var(--accent-strong);
    border-color: var(--ink);
  }

  .secondary {
    background: var(--surface);
    border-color: var(--rule-strong);
    color: var(--ink);
  }
  .secondary:hover {
    background: var(--hover);
    font-weight: 700;
  }
  .secondary:active {
    background: var(--accent-tint);
    border-color: var(--accent);
  }

  .quiet {
    background: transparent;
    color: var(--ink-2);
    padding: 0 8px;
  }
  .quiet:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .quiet:active {
    background: var(--accent-tint);
  }

  .btn:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }
  .btn[aria-busy="true"] {
    cursor: progress;
    opacity: 0.75;
  }
  .primary:disabled:hover {
    background: var(--accent);
    font-weight: inherit;
  }
  .secondary:disabled:hover {
    background: var(--surface);
    font-weight: inherit;
  }
  .quiet:disabled:hover {
    background: transparent;
    color: var(--ink-2);
    font-weight: inherit;
  }
</style>
