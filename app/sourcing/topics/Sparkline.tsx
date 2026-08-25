import { sparklinePoints } from "@/lib/topicStats";

/**
 * 검색량 추이 스파크라인 — 외부 차트 라이브러리 없이 인라인 SVG(설계 D3).
 * 🔴 스냅샷이 2개 미만이면 선을 그리지 않는다 — 점 하나로 "추세"를 그리면 거짓말이다.
 * 정적 SVG이라 prefers-reduced-motion 대응 불필요(움직임 자체가 없다).
 */
export default function Sparkline({
  series,
  width = 80,
  height = 24,
}: {
  series: number[];
  width?: number;
  height?: number;
}) {
  const points = sparklinePoints(series, width, height);
  if (!points) return <span className="text-[11px] text-neutral-400">—</span>;
  const rising = series[series.length - 1] >= series[0];
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible"
      role="img"
      aria-label={`검색량 추이 — 최근 ${series.length}회 스냅샷, ${
        rising ? "상승" : "하락"
      }`}
    >
      <polyline
        points={points}
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={
          rising
            ? "stroke-emerald-500 dark:stroke-emerald-400"
            : "stroke-rose-500 dark:stroke-rose-400"
        }
      />
    </svg>
  );
}
