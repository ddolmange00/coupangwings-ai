<script lang="ts">
  import "../app.css";
  import { invalidate } from "$app/navigation";
  import markUrl from "$lib/brand/mark.svg";
  import LoginGate from "$lib/shell/LoginGate.svelte";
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
