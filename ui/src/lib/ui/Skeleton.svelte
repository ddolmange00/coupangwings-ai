<script lang="ts">
  /**
   * 불러오는 동안 최종 배치와 **같은 치수**로 자리를 잡는 막대(B-7). 빛이 한 번만 쓸고 멈춘다(무한 반복 금지).
   * 움직임 줄이기 설정이면 쓸기 없이 면만 보인다. 가운데 스피너 대신 쓴다.
   */
  let {
    width = "100%",
    height = "14px",
    radius = "var(--radius-sm)",
  }: { width?: string; height?: string; radius?: string } = $props();
</script>

<span class="skeleton" style:width style:height style:border-radius={radius} aria-hidden="true"></span>

<style>
  .skeleton {
    display: block;
    max-width: 100%;
    background: linear-gradient(90deg, var(--surface-2) 0%, var(--rule) 50%, var(--surface-2) 100%) no-repeat;
    background-size: 300% 100%;
    background-position: 100% 0;
    animation: sweep 1100ms var(--ease-out-quart) 1 forwards;
  }
  @keyframes sweep {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: 0% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .skeleton {
      animation: none;
      background: var(--surface-2);
    }
  }
</style>
