<script lang="ts">
  import markUrl from "$lib/brand/mark.svg";

  /**
   * DDOL X 윙스 — 마크는 DDOL X 돌 타일(app/icon.svg 와 같은 파일, 한쪽을 고치면 다른 쪽도), 글자는 600(굵기 800·900 없음 — B-5).
   * "윙스"만 포인트 색(--accent, 자두 보라).
   * compact = 마크만(접힌 내비 56px). decorative = 옆에 이름 글자가 따로 있어 마크는 읽지 않게.
   */
  let { size = 28, compact = false, decorative = false }: { size?: number; compact?: boolean; decorative?: boolean } =
    $props();
</script>

<span class="lockup">
  <img src={markUrl} width={size} height={size} alt={compact && !decorative ? "DDOL X 윙스" : ""} />
  {#if !compact}
    <span class="word">DDOL X <span class="accent">윙스</span></span>
  {/if}
</span>

<style>
  .lockup {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  img {
    flex: none;
  }
  .word {
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: 1.2;
    color: var(--ink);
    white-space: nowrap;
  }
  .accent {
    color: var(--accent);
  }
</style>
