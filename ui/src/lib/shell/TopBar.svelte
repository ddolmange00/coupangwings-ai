<script lang="ts">
  import { resolve } from "$app/paths";
  import { fade } from "svelte/transition";
  import AsOf from "../ui/AsOf.svelte";
  import Icon from "../ui/Icon.svelte";
  import { DUR_FAST, easeOut, ms } from "../ui/motion";
  import { pageMeta } from "./pageMeta.svelte";
  import WorkerBadge from "./WorkerBadge.svelte";

  /**
   * 상단 바(S0) — 화면 이름(화면 제목 22px/700, 화면당 1곳) · 기준 시각 · "OO 님"(+ 이름 바꾸기).
   * 좁은 화면: 제목(기준 시각은 제목 아래) + "OO 님"(바꾸기는 더보기 시트 안). 주 내비는 아래 탭 막대(Dock)라
   * [메뉴]는 탭 막대를 숨긴 작업 화면(menu=true)에서만 보인다.
   * 가입 요청 알림은 새로 생기거나 사라질 때 150ms 에 나타나고 사라진다.
   */
  let {
    name,
    role,
    pending = null,
    menuOpen,
    menu = false,
    onmenu,
    onsaved,
  }: {
    name: string;
    role: "owner" | "partner";
    pending?: number | null;
    menuOpen: boolean;
    /** 좁은 화면에서 [메뉴] 단추를 보일까(탭 막대가 없는 화면) */
    menu?: boolean;
    onmenu: () => void;
    onsaved: () => Promise<void>;
  } = $props();
</script>

<header class="topbar">
  <button type="button" class="menu" class:shown={menu} aria-label="메뉴" aria-expanded={menuOpen} aria-haspopup="dialog" onclick={onmenu}>
    <Icon name="menu" />
  </button>
  <div class="heading">
    <h1>{pageMeta.title}</h1>
    <AsOf value={pageMeta.asOf} note={pageMeta.asOfNote} />
  </div>
  {#if role === "owner" && pending}
    <a class="alert" href={resolve("/settings")} transition:fade={{ duration: ms(DUR_FAST), easing: easeOut }}><span class="dot" aria-hidden="true"></span>가입 요청 <span class="num">{pending}</span>건</a>
  {/if}
  <div class="me wide-only">
    <WorkerBadge {name} {role} {onsaved} />
  </div>
  <div class="me narrow-only">
    <WorkerBadge {name} {role} rename={false} {onsaved} />
  </div>
</header>

<style>
  .topbar {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: var(--topbar-h);
    padding: var(--sp-1) var(--sp-3);
    border-bottom: var(--line);
    background: var(--canvas);
  }
  .heading {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: baseline;
    gap: 12px;
  }
  h1 {
    min-width: 0;
    overflow: hidden;
    font-size: var(--fs-title);
    font-weight: 700;
    line-height: var(--lh-title);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 역할 "진행" — 사람이 처리할 요청이 있다(주인만) */
  .alert {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 8px;
    min-height: var(--control-h);
    padding: 0 12px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: var(--fs-table);
    font-weight: 700;
    text-decoration: none;
    white-space: nowrap;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .alert:hover {
    background: var(--accent-tint-hover);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-pill);
    background: var(--accent);
  }
  .menu {
    display: none;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-left: -10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink);
    cursor: pointer;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      transform var(--dur-press) var(--ease-out-quart);
  }
  .menu:active {
    transform: scale(0.96);
  }
  .menu:hover {
    background: var(--surface-2);
  }
  .me {
    min-width: 0;
  }
  .narrow-only {
    display: none;
  }
  @media (max-width: 767.98px) {
    .topbar {
      gap: var(--sp-1);
      padding: 6px 16px;
    }
    .menu.shown {
      display: grid;
    }
    .heading {
      flex-direction: column;
      gap: 0;
    }
    h1 {
      font-size: var(--fs-section);
      max-width: 100%;
    }
    .wide-only {
      display: none;
    }
    .narrow-only {
      display: block;
      max-width: 45%;
    }
  }
</style>
