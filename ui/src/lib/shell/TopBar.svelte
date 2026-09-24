<script lang="ts">
  import { resolve } from "$app/paths";
  import AsOf from "../ui/AsOf.svelte";
  import Icon from "../ui/Icon.svelte";
  import { pageMeta } from "./pageMeta.svelte";
  import WorkerBadge from "./WorkerBadge.svelte";

  /**
   * 상단 바(S0) — 화면 이름(화면 제목 22px/700, 화면당 1곳) · 기준 시각 · "OO 님"(+ 이름 바꾸기).
   * 좁은 화면: [메뉴] + 제목(기준 시각은 제목 아래) + "OO 님"(바꾸기는 메뉴 시트 안).
   */
  let {
    name,
    role,
    pending = null,
    menuOpen,
    onmenu,
    onsaved,
  }: {
    name: string;
    role: "owner" | "partner";
    pending?: number | null;
    menuOpen: boolean;
    onmenu: () => void;
    onsaved: () => Promise<void>;
  } = $props();
</script>

<header class="topbar">
  <button type="button" class="menu" aria-label="메뉴" aria-expanded={menuOpen} aria-haspopup="dialog" onclick={onmenu}>
    <Icon name="menu" />
  </button>
  <div class="heading">
    <h1>{pageMeta.title}</h1>
    <AsOf value={pageMeta.asOf} note={pageMeta.asOfNote} />
  </div>
  {#if role === "owner" && pending}
    <a class="alert" href={resolve("/settings")}><span class="dot" aria-hidden="true"></span>가입 요청 <span class="num">{pending}</span>건</a>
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
    transition: background-color var(--dur-fast) var(--ease-out-quart);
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
    .menu {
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
