<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import Button from "$lib/ui/Button.svelte";

  /** 없는 주소 · 화면 오류 — 옛 화면은 없앴다(2026-09-24). 옛 주소는 게이트웨이가 새 화면으로 돌려보낸다 */
  $effect(() => {
    setPage(page.status === 404 ? "없는 주소" : "화면 오류", null, "화면을 그리지 못해 자료가 없습니다");
  });
</script>

<section class="err">
  {#if page.status === 404}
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
