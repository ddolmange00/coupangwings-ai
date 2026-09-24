<script lang="ts">
  import { Tween } from "svelte/motion";
  import { DUR, easeOut, ms } from "./motion";

  /**
   * 값이 **바뀔 때만** 200ms 에 새 값으로 흘러가는 숫자(B-7). 처음 그릴 때는 바로 최종값 — 0 부터 세어 올리지 않는다.
   * 값을 모름(null)은 "—"이고, 모름 ↔ 숫자 전환도 바로 바뀐다(모르던 값을 0 에서 세어 올리지 않는다).
   * 흐르는 중에도 표시는 format(정수) — 소수 자리가 깜박이지 않는다.
   */
  let { value, format }: { value: number | null; format: (n: number) => string } = $props();

  const tween = new Tween(0, { easing: easeOut });
  let shown: number | null = null;

  $effect.pre(() => {
    const next = value;
    if (next !== null) void tween.set(next, { duration: shown === null ? 0 : ms(DUR) });
    shown = next;
  });
</script>

{value === null ? "—" : format(Math.round(tween.current))}
