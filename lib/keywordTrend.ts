export type TrendDirection = "rising" | "falling" | "stable" | "insufficient";
export type PopularityLevel = "popular" | "established" | "niche" | "unknown";

export interface KeywordTrendState {
  direction: TrendDirection;
  directionLabel: "상승" | "하락" | "안정" | "표본 부족";
  popularity: PopularityLevel;
  popularityLabel: "인기" | "수요 확인" | "틈새" | "수요 미확인";
}

/** 최근 2개월 ÷ 이전 6개월. ±20% 밖일 때만 방향 신호로 판정한다. */
export function trendDirection(ratio: number | null | undefined): TrendDirection {
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) return "insufficient";
  if (ratio >= 1.2) return "rising";
  if (ratio <= 0.8) return "falling";
  return "stable";
}

/** 절대 수요와 변화 방향을 서로 다른 축으로 유지한다. */
export function keywordTrendState(
  totalQc: number | null | undefined,
  ratio: number | null | undefined,
): KeywordTrendState {
  const direction = trendDirection(ratio);
  const popularity: PopularityLevel =
    typeof totalQc !== "number" || !Number.isFinite(totalQc) || totalQc < 0
      ? "unknown"
      : totalQc >= 20_000
        ? "popular"
        : totalQc >= 3_000
          ? "established"
          : "niche";
  return {
    direction,
    directionLabel: {
      rising: "상승",
      falling: "하락",
      stable: "안정",
      insufficient: "표본 부족",
    }[direction] as KeywordTrendState["directionLabel"],
    popularity,
    popularityLabel: {
      popular: "인기",
      established: "수요 확인",
      niche: "틈새",
      unknown: "수요 미확인",
    }[popularity] as KeywordTrendState["popularityLabel"],
  };
}
