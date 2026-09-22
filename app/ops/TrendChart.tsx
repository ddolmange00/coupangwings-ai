import type { OpsPeriod, OpsSeriesPoint } from "@/lib/opsLedger";

/**
 * 기간별 순매출·실마진 막대 — 인라인 SVG(차트 라이브러리 없음).
 * 차트 안에는 값·축·범례만 둔다. 해석은 페이지 본문이 한다.
 * 색은 dataviz 기준 팔레트의 범주 1·2번(파랑·주황, 인접 쌍 검증값)을 쓴다. 막대를 누르면 표가 그 기간으로 좁혀진다
 * (SVG 안이라 next/link 대신 SVG <a> — 서버 화면을 다시 그린다).
 */

const W = 720;
const H = 240;
const PAD = { top: 16, right: 12, bottom: 28, left: 56 };
const SALES = "fill-[#2a78d6] dark:fill-[#3987e5]";
const MARGIN = "fill-[#eb6834] dark:fill-[#d95926]";

function niceStep(span: number): number {
  const raw = span / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

function compactWon(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e8) return `${Number((n / 1e8).toFixed(1))}억`;
  if (abs >= 1e4) return `${Number((n / 1e4).toFixed(abs >= 1e5 ? 0 : 1))}만`;
  return n.toLocaleString();
}

function periodLabel(key: string, period: OpsPeriod): string {
  if (period === "month") return `${key.slice(0, 4)}.${key.slice(5, 7)}`;
  return `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
}

/** 값 끝만 4px 둥글린 막대 — 기준선 쪽은 각지게 둔다. */
function barPath(x: number, width: number, base: number, end: number): string {
  const h = Math.abs(base - end);
  const r = Math.min(4, width / 2, h);
  if (end <= base) {
    return `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + r}V${base}Z`;
  }
  return `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end - r}V${base}Z`;
}

export default function TrendChart({
  points,
  period,
  selected,
  hrefFor,
}: {
  points: OpsSeriesPoint[];
  period: OpsPeriod;
  selected: string | null;
  hrefFor: (period: string) => string;
}) {
  const values = points.flatMap((p) => [p.sales, p.margin ?? 0]);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  // 원 단위라 눈금은 1원 이상 정수 — 소수 눈금이 생기지 않게 한다.
  const step = max === min ? 1 : Math.max(1, niceStep(max - min));
  const top = max === min ? 1 : Math.ceil(max / step) * step;
  const bottom = Math.floor(min / step) * step;
  const plotH = H - PAD.top - PAD.bottom;
  const plotW = W - PAD.left - PAD.right;
  const y = (v: number) => PAD.top + ((top - v) / (top - bottom)) * plotH;
  const ticks: number[] = [];
  for (let v = bottom; v <= top + step / 2; v += step) ticks.push(v);
  const col = plotW / Math.max(points.length, 1);
  const barW = Math.max(4, Math.min(18, col * 0.3));
  const zero = y(0);
  const unit = period === "week" ? "주" : "월";

  return (
    <figure className="space-y-2 px-4 py-4">
      <figcaption className="flex flex-wrap items-center gap-4 text-xs text-neutral-600 dark:text-neutral-400">
        <span className="flex items-center gap-2">
          <svg width="10" height="10" aria-hidden className={SALES}>
            <rect width="10" height="10" rx="2" />
          </svg>
          순매출(주문일 기준 · 취소 차감)
        </span>
        <span className="flex items-center gap-2">
          <svg width="10" height="10" aria-hidden className={MARGIN}>
            <rect width="10" height="10" rx="2" />
          </svg>
          실마진(매출 인식일 기준 · 원가 등록분)
        </span>
      </figcaption>
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${unit}별 순매출과 실마진 막대 차트`}
          className="h-auto w-full min-w-[480px] text-neutral-500"
        >
          {ticks.map((v) => (
            <g key={v}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={y(v)}
                y2={y(v)}
                className={v === 0 ? "stroke-neutral-400" : "stroke-neutral-200 dark:stroke-neutral-800"}
                strokeWidth={1}
              />
              <text x={PAD.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="fill-current text-[11px] tabular-nums">
                {compactWon(v)}
              </text>
            </g>
          ))}
          {points.map((p, i) => {
            const x0 = PAD.left + i * col;
            const cx = x0 + col / 2;
            const dim = selected != null && selected !== p.period;
            const label = periodLabel(p.period, period);
            return (
              <a key={p.period} href={hrefFor(p.period)} aria-label={`${label} ${unit}로 표 좁히기`}>
                <g className={`group ${dim ? "opacity-40" : ""}`}>
                  <title>
                    {`${p.period} ${unit} · 순매출 ${p.sales.toLocaleString()}원 · 실마진 ${
                      p.margin == null ? "원가 등록분 없음" : `${p.margin.toLocaleString()}원`
                    } · 순판매 ${p.quantity}개 · 취소 ${p.cancelQuantity}개 · 반품 ${p.returnQuantity}개`}
                  </title>
                  <rect
                    x={x0}
                    y={PAD.top}
                    width={col}
                    height={plotH}
                    className="fill-transparent group-hover:fill-neutral-100 dark:group-hover:fill-neutral-800/60"
                  />
                  {p.sales !== 0 && <path d={barPath(cx - barW - 1, barW, zero, y(p.sales))} className={SALES} />}
                  {p.margin != null && p.margin !== 0 && (
                    <path d={barPath(cx + 1, barW, zero, y(p.margin))} className={MARGIN} />
                  )}
                  <text x={cx} y={H - PAD.bottom + 16} textAnchor="middle" className="fill-current text-[11px] tabular-nums">
                    {label}
                  </text>
                </g>
              </a>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}
