<script lang="ts">
  import "../app.css";
  import { invalidate, onNavigate } from "$app/navigation";
  import { prefersReducedMotion } from "svelte/motion";
  import markUrl from "$lib/brand/mark.svg";
  import LoginGate from "$lib/shell/LoginGate.svelte";
  import { crossesScreens } from "$lib/shell/nav";
  import Shell from "$lib/shell/Shell.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import type { LayoutProps } from "./$types";

  /**
   * "지금 누구인가"(auth/me) 결과로 셋 중 하나만 그린다.
   *   실패 → 연결 안 됨(사유 원문 + [다시 확인]) · 로그인 전 → 로그인 게이트 · 주인·동업자 → 셸 + 화면
   * 게이트·실패 화면에서는 자식 화면을 그리지 않는다 — 화면 쪽 데이터 요청이 시작되지 않는다.
   */
  let { data, children }: LayoutProps = $props();
  let checking = $state(false);

  async function recheck() {
    checking = true;
    await invalidate("app:me");
    checking = false;
  }

  const refreshMe = () => invalidate("app:me");

  /**
   * 화면 전환(B-7) — 다른 화면으로 갈 때만 본문을 크로스페이드한다(모양은 app.css "화면 전환").
   * View Transitions 를 모르는 브라우저·움직임 줄이기·셸 밖(로그인·연결 실패) 화면에서는 그냥 바뀐다.
   */
  onNavigate((navigation) => {
    if (!("startViewTransition" in document) || prefersReducedMotion.current) return;
    if (!crossesScreens(navigation.from?.route.id ?? null, navigation.to?.route.id ?? null)) return;
    const main = document.getElementById("main");
    if (main === null) return;
    const oldTop = main.getBoundingClientRect().top;
    const root = document.documentElement;
    return new Promise<void>((ready) => {
      const vt = document.startViewTransition(async () => {
        ready();
        try {
          await navigation.complete;
        } catch {
          // 이 이동이 취소·중단됐다(다음 이동이 이어받음) — 연출만 여기서 끝낸다. 이동 오류 표시는 SvelteKit 몫.
          return;
        }
        const now = document.getElementById("main");
        if (now) root.style.setProperty("--vt-old-shift", `${oldTop - now.getBoundingClientRect().top}px`);
      });
      const clear = () => root.style.removeProperty("--vt-old-shift");
      vt.finished.then(clear, clear);
      // 다른 전환이 끼어들면 이번 전환은 건너뛴다(ready 가 거부됨) — 화면은 이미 새 상태라 할 일이 없다.
      vt.ready.catch(clear);
    });
  });
</script>

<svelte:head>
  <link rel="icon" type="image/svg+xml" href={markUrl} />
</svelte:head>

{#if !data.me.ok}
  <div class="boot">
    <EmptyState
      kind="disconnected"
      title="작업대 서버에 누구인지 확인하지 못했습니다"
      reason={data.me.reason}
      onretry={checking ? undefined : recheck}
      retryLabel="다시 확인"
    />
  </div>
{:else if data.me.role === null}
  <LoginGate onentered={refreshMe} />
{:else}
  <Shell name={data.me.name ?? "대표"} role={data.me.role} pending={data.me.pendingRequests} onsaved={refreshMe}>
    {@render children()}
  </Shell>
{/if}

<style>
  .boot {
    display: flex;
    min-height: 100dvh;
    align-items: center;
    justify-content: center;
    padding: var(--sp-3) 16px;
  }
</style>
