<script lang="ts">
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import Button from "$lib/ui/Button.svelte";

  /**
   * S1 오늘 — 아직 새 화면으로 옮기지 않았다(ui/README.md D-3 순서상 S2·S3·S7·S8 다음).
   * 빈 자리표시 대신 사실과 이전 화면 링크만 둔다. 자료를 부르지 않으므로 기준 시각은 "—".
   */
  setPage("오늘", null, "이 화면은 아직 자료를 부르지 않습니다");
</script>

<section class="moved">
  <p>오늘 화면은 아직 새 화면으로 옮기지 않았습니다. 처리할 일 건수는 이전 화면에서 확인합니다.</p>
  <Button kind="secondary" href="/" reload iconEnd="outbound">이전 화면에서 열기</Button>
</section>

<style>
  .moved {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    max-width: 70ch;
  }
</style>
