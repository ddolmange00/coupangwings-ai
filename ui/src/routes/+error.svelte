<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { appPath } from "$lib/shell/appPath";
  import { navItemFor } from "$lib/shell/nav";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import Button from "$lib/ui/Button.svelte";

  /**
   * 없는 주소 — 아직 옮기지 않은 화면의 새 주소로 들어온 경우가 대부분이다. 그 화면의 이전 주소를 알려 준다.
   */
  const item = $derived(page.status === 404 ? navItemFor(appPath(page.url.pathname)) : null);

  $effect(() => {
    setPage(page.status === 404 ? "없는 주소" : "화면 오류", null, "화면을 그리지 못해 자료가 없습니다");
  });
</script>

<section class="err">
  {#if page.status === 404 && item && !item.spa}
    <p>‘{item.label}’ 화면은 아직 새 화면으로 옮기지 않았습니다.</p>
    <Button kind="primary" href={item.legacy} reload iconEnd="outbound">이전 화면에서 열기</Button>
  {:else if page.status === 404}
    <p>이 주소에는 화면이 없습니다 — <span class="mono">{page.url.pathname}</span></p>
    <Button kind="secondary" href={resolve("/")}>새 화면 처음으로</Button>
  {:else}
    <p>화면을 그리지 못했습니다 — {page.status} · {page.error?.message ?? "사유 없음"}</p>
  {/if}
</section>

<style>
  .err {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    max-width: 70ch;
  }
</style>
