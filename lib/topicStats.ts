/**
 * 주제(seed) 탐색의 순수 계산 helpers — SQL 은 lib/db.ts 가 담당한다.
 * 여기는 in-memory 테스트가 가능한 계산만 둔다.
 */

/** 주제 카드가 오르기 위한 최소 후보 수 — 1~2개 주제는 "주제"라 부르기 어렵다. */
export const TOPIC_MIN_CANDIDATES = 3;

export interface TopicStat {
  seed: string;
  candidates: number;
  /** 최신 스냅샷 기준 월 노출수 합 */
  totalQc: number;
  /** 직전 스냅샷 대비 변화율. 스냅샷이 1회뿐이면 null(모름)이다. */
  trendPct: number | null;
}

/** 경쟁 강도 점수 → 화면 라벨. 컷오프는 Pipeline 카드와 같다. */
export function competitionLabel(value: number): "경쟁 여유" | "경쟁 보통" | "경쟁 치열" {
  if (value >= 70) return "경쟁 치열";
  if (value >= 40) return "경쟁 보통";
  return "경쟁 여유";
}

export interface PortfolioTopic {
  topic: string;
  n: number;
}

export interface PortfolioVerdict {
  topics: PortfolioTopic[];
  total: number;
  /** 최상위 주제 비중이 임계를 넘으면 경고 문구, 아니면 null */
  warning: string | null;
}

/**
 * 확정(starred) 포트폴리오의 주제 집중도(설계 E3).
 * 한 주제에 몰리면 공급사·수수료 정책 변동에 같이 맞는다 — 분산 신호만 말하고
 * 강제로 정렬하거나 필터링하지 않는다.
 */
export function portfolioVerdict(
  topics: PortfolioTopic[],
  threshold = 0.6,
): PortfolioVerdict {
  const total = topics.reduce((sum, t) => sum + t.n, 0);
  if (total === 0) return { topics, total, warning: null };
  const top = [...topics].sort((a, b) => b.n - a.n)[0];
  const share = top.n / total;
  return {
    topics,
    total,
    warning:
      share >= threshold && topics.length > 1
        ? `${top.topic} 집중도 ${Math.round(share * 100)}% — 공급사·정책 변동에 함께 영향을 받습니다`
        : null,
  };
}

/**
 * 스파크라인 SVG polyline points — 외부 차트 라이브러리 없이(설계 D3).
 * 스냅샷이 1개뿐이면 null — 선을 그리면 "추세가 있다"는 거짓말이 된다.
 */
export function sparklinePoints(
  series: number[],
  width = 80,
  height = 24,
): string | null {
  if (series.length < 2) return null;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const step = width / (series.length - 1);
  return series
    .map((value, index) => {
      const x = (index * step).toFixed(1);
      const y = (height - ((value - min) / span) * height).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");
}
