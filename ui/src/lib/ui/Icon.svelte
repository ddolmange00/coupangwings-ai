<script lang="ts">
  import { ICONS, type IconName } from "./icons";

  /** 장식 아이콘 — 뜻은 늘 옆의 글자나 aria-label 이 싣는다(아이콘만으로 뜻을 전하지 않는다). */
  let { name, size = 20 }: { name: IconName; size?: number } = $props();

  const parts = $derived(
    ICONS[name].map((d) => {
      if (!d.startsWith("c:")) return { kind: "path" as const, d };
      const [cx, cy, r] = d.slice(2).split(",").map(Number);
      return { kind: "circle" as const, cx, cy, r };
    }),
  );
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 20 20"
  fill="none"
  stroke="currentColor"
  stroke-width="1.75"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {#each parts as part, i (i)}
    {#if part.kind === "path"}
      <path d={part.d} />
    {:else}
      <circle cx={part.cx} cy={part.cy} r={part.r} />
    {/if}
  {/each}
</svg>

<style>
  .icon {
    flex: none;
  }
</style>
