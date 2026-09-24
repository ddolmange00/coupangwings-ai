<script lang="ts">
  import type { QcHistoryPoint, TrendPoint } from "../api/contract/keywordDetail";
  import { count, linePoints, periodLabel, trendView } from "./format";

  /**
   * 12개월 추이 한 줄(인라인 SVG, 차트 라이브러리 0 — B-9). 추정 월 검색량이 모든 점에 있으면 그것("추정치"),
   * 아니면 데이터랩 상대 지수. 섞어 그리지 않는다. 추이가 없으면 수집 스냅샷의 실측 월 검색량(history)을 대신 그린다.
   */
  let { series, history }: { series: TrendPoint[] | null; history: QcHistoryPoint[] } = $props();

  const W = 480;
  const H = 96;
  const view = $derived.by(() => {
    if (series && series.length > 0) {
      const v = trendView(series);
      return { kind: v.unit, points: v.points };
    }
    if (history.length > 1) return { kind: "history" as const, points: history.map((h) => ({ period: h.snapshotDate, v: h.monthlyQc })) };
    return null;
  });
  const pts = $derived(view ? linePoints(view.points.map((p) => p.v), W, H, 4, 4, 10) : []);
  const path = $derived(pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "));
  const first = $derived(view?.points[0] ?? null);
  const last = $derived(view ? view.points[view.points.length - 1] : null);
  const valueText = (v: number) => (view?.kind === "ratio" ? v.toFixed(1) : `${count(Math.round(v))}회`);
  const label = $derived(
    view && first && last
      ? `${view.kind === "estimated" ? "추정 월 검색량" : view.kind === "ratio" ? "데이터랩 상대 지수" : "수집 실측 월 검색량"} ${periodLabel(first.period, view.kind === "history")} ${valueText(first.v)} → ${periodLabel(last.period, view.kind === "history")} ${valueText(last.v)}`
      : "",
  );
</script>

{#if view && first && last}
  <figure class="trend">
    <figcaption>
      {#if view.kind === "estimated"}<span class="tag">추정치</span> 월 검색량(데이터랩 지수를 절대량으로 되돌린 값)
      {:else if view.kind === "ratio"}데이터랩 상대 지수(0~100 · 절대량 아님)
      {:else}수집 스냅샷별 실측 월 검색량 — 12개월 추이는 직접 검색 조회 뒤 생깁니다{/if}
    </figcaption>
    <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" role="img" aria-label={label}>
      <line x1="0" y1={H - 1} x2={W} y2={H - 1} class="axis" />
      <path d={path} class="line" />
    </svg>
    <div class="ends num">
      <span>{periodLabel(first.period, view.kind === "history")} · {valueText(first.v)}</span>
      <span>{periodLabel(last.period, view.kind === "history")} · {valueText(last.v)}</span>
    </div>
  </figure>
{/if}

<style>
  .trend {
    margin: 0;
  }
  figcaption {
    margin-bottom: 4px;
    color: var(--ink-2);
    font-size: var(--fs-aux);
  }
  .tag {
    display: inline-block;
    padding: 0 6px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--ink);
    font-weight: 600;
  }
  svg {
    display: block;
    width: 100%;
    height: 96px;
    overflow: visible;
  }
  .axis {
    stroke: var(--rule);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .line {
    fill: none;
    stroke: var(--ink);
    stroke-width: 2;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }
  .ends {
    display: flex;
    justify-content: space-between;
    margin-top: 4px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
</style>
