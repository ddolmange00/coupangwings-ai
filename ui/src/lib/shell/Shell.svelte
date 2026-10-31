<script lang="ts">
  import { page } from "$app/state";
  import { onMount, type Snippet } from "svelte";
  import Dock from "./Dock.svelte";
  import { dockItemsFor, hidesDock } from "./nav";
  import NavSheet from "./NavSheet.svelte";
  import { pageMeta } from "./pageMeta.svelte";
  import SideNav from "./SideNav.svelte";
  import StatusBand from "./StatusBand.svelte";
  import { StatusStream, setStatusStream } from "./statusStream.svelte";
  import TopBar from "./TopBar.svelte";

  /**
   * S0 셸 — 이름이 정해진 뒤에만 그려진다(+layout.svelte). 여기서 처음으로 SSE(#5)를 연다.
   * 넓은 화면(≥768px): 좌 내비(묶음) + (상단 바 · 상태 띠 · 본문).
   * 좁은 화면(<768px): 상단 바 + 본문 + 아래 탭 막대(홈 · 주문 · 검수 · 상품 · 더보기 → 나머지 메뉴 시트).
   * 제 판정 단추를 아래에 붙이는 작업 화면(nav.ts hidesDock)에서는 탭 막대를 숨기고, 상단 바 [메뉴]가 전체 메뉴 시트를 연다.
   * --dock-h = 탭 막대가 차지하는 높이(숨겼거나 넓은 화면이면 0) — 본문 아래 여백과 화면 안 높이 계산이 쓴다.
   */
  let {
    name,
    role,
    pending = null,
    onsaved,
    children,
  }: {
    name: string;
    role: "owner" | "partner";
    /** 대기 중 가입 요청 수(주인만) — 상단 알림 */
    pending?: number | null;
    onsaved: () => Promise<void>;
    children: Snippet;
  } = $props();

  const NAV_KEY = "ddolx.nav.collapsed";
  const stream = setStatusStream(new StatusStream("/api/v2/events"));
  /** 상단 바 + 상태 띠 높이 — 화면 안 sticky 칸(분할 상세)이 그 아래에 붙는다 */
  let headH = $state(56);

  let collapsed = $state(readCollapsed());
  let menuOpen = $state(false);
  const dock = $derived(!hidesDock(page.route.id));
  /** 탭 막대가 있으면 시트는 "나머지"만, 없으면 전체 메뉴 */
  const sheetExclude = $derived(dock ? dockItemsFor(role).map((d) => d.id) : []);

  function readCollapsed(): boolean {
    try {
      return localStorage.getItem(NAV_KEY) === "1";
    } catch {
      return false; // 저장소를 못 쓰면 펼친 상태로 시작한다(보는 사람 편의 설정일 뿐)
    }
  }

  $effect(() => {
    const value = collapsed ? "1" : "0";
    try {
      localStorage.setItem(NAV_KEY, value);
    } catch {
      // 위와 같음 — 이번 탭에서만 유지
    }
  });

  onMount(() => {
    stream.start();
    return () => stream.stop();
  });
</script>

<svelte:head>
  <title>{pageMeta.title ? `${pageMeta.title} · DDOL X 윙스` : "DDOL X 윙스"}</title>
</svelte:head>

<a class="skip" href="#main">본문으로 건너뛰기</a>
<div class="app" class:docked={dock} style:--head-h="{headH}px">
  <div class="nav">
    <SideNav bind:collapsed {role} />
  </div>
  <div class="col">
    <div class="head" bind:clientHeight={headH}>
      <TopBar {name} {role} {pending} {menuOpen} menu={!dock} onmenu={() => (menuOpen = true)} {onsaved} />
      <StatusBand {stream} />
    </div>
    <main id="main" tabindex="-1">
      {@render children()}
    </main>
  </div>
  {#if dock}<Dock {role} moreOpen={menuOpen} onmore={() => (menuOpen = true)} />{/if}
</div>
<NavSheet bind:open={menuOpen} {name} {role} exclude={sheetExclude} {onsaved} />

<style>
  .app {
    --dock-h: 0px;
    display: flex;
    min-height: 100dvh;
  }
  .col {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
  }
  .head {
    position: sticky;
    top: 0;
    z-index: var(--z-topbar);
    /* 화면 전환 때 본문 위에 그대로 남는다(app.css "화면 전환") */
    view-transition-name: shell-head;
  }
  main {
    flex: 1;
    min-width: 0;
    padding: var(--sp-3);
    view-transition-name: main;
  }
  main:focus {
    outline: none;
  }
  .skip {
    position: absolute;
    left: 8px;
    top: -48px;
    z-index: var(--z-sheet);
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--ink);
    color: var(--canvas);
  }
  .skip:focus {
    top: 8px;
  }
  /* 탭 막대는 본문 전환과 따로 제자리에 남는다 */
  :global(::view-transition-group(shell-dock)),
  :global(::view-transition-new(shell-dock)) {
    animation: none;
  }
  :global(::view-transition-old(shell-dock)) {
    animation: none;
    opacity: 0;
  }
  @media (max-width: 767.98px) {
    .nav {
      display: none;
    }
    .app.docked {
      /* 탭 막대 칸 56 + 위아래 4·0 + 괘선 1 + 홈 막대 자리 */
      --dock-h: calc(61px + env(safe-area-inset-bottom));
    }
    main {
      padding: var(--sp-2) max(16px, env(safe-area-inset-right)) calc(var(--sp-3) + var(--dock-h)) max(16px, env(safe-area-inset-left));
    }
  }
</style>
