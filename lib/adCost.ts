import type { PerformanceRow } from "./naver.ts";

/**
 * 광고단가 실측 기반 마진 계산(설계 flow/codex/design-ad-cost.md).
 *
 * 🔴 margin.ts 의 산식을 다시 구현하지 않는다 — 이 모듈은 "광고비 한 줄"을 만들어
 *    calcMargin 결과에 얹는 조립만 한다. Estimate 데이터가 없으면 이 모듈은 말하지 않고,
 *    호출부가 기존 통설(DEFAULT_AD_RATE) 경로로 돌아간다.
 */

export interface CombinedPerfRow {
  bid: number;
  clicks: number;
  cost: number;
}

/** PC+MOBILE 성과를 bid별로 합산한다(설계 A2 — 셀러는 디바이스를 나눠 입찰하지 않는다). */
export function combineDevices(rows: PerformanceRow[]): CombinedPerfRow[] {
  const map = new Map<number, { clicks: number; cost: number }>();
  for (const row of rows) {
    const current = map.get(row.bid) ?? { clicks: 0, cost: 0 };
    current.clicks += row.clicks;
    current.cost += row.cost;
    map.set(row.bid, current);
  }
  return [...map.entries()]
    .map(([bid, v]) => ({ bid, clicks: v.clicks, cost: v.cost }))
    .sort((a, b) => a.bid - b.bid);
}

export interface AdScenarioOptions {
  /** 예상 판매가(원). 매출 대비 광고비율 계산에만 쓴다 — 없으면 그 열만 null */
  sellPrice: number | null;
  /** 무광고 개당 순익(calcMargin().margin) */
  baseMargin: number | null;
  /** 광고 전환율 가정(0~1) — [통설] 또는 사용자 실측 */
  cvr: number;
}

export interface AdScenario {
  bid: number;
  monthlyClicks: number;
  /** Σcost/Σclicks. 클릭 0이면 null(입찰 미달) */
  effectiveCpc: number | null;
  /** 실효CPC ÷ CVR — 한 건을 얻는 데 드는 광고비 */
  adCostPerOrder: number | null;
  /** 무광고 순익 − 주당 광고비 */
  netProfit: number | null;
  /** 실효CPC ÷ (판매가×CVR) — DEFAULT_AD_RATE 대체재. 판매가 없으면 null */
  adRateOfRevenue: number | null;
  note: string;
}

/**
 * 성과 추정 행 → 시나리오 표 한 칸씩.
 * 🔴 클릭 0인 입찰가는 "미달"로 명시한다 — 0원 나눗셈으로 만든 거짓값을 금지한다(설계 A3).
 */
export function adScenarios(perf: CombinedPerfRow[], opts: AdScenarioOptions): AdScenario[] {
  const cvrValid = Number.isFinite(opts.cvr) && opts.cvr > 0;
  return perf.map((row) => {
    const base: AdScenario = {
      bid: row.bid,
      monthlyClicks: row.clicks,
      effectiveCpc: null,
      adCostPerOrder: null,
      netProfit: null,
      adRateOfRevenue: null,
      note: "",
    };
    if (row.clicks <= 0 || row.cost <= 0) {
      return { ...base, note: "입찰가 미달 — 예상 클릭 0" };
    }
    const cpc = row.cost / row.clicks;
    if (!cvrValid) {
      return { ...base, effectiveCpc: Math.round(cpc), note: "전환율 가정 필요" };
    }
    const perOrder = cpc / opts.cvr;
    const net = opts.baseMargin != null ? Math.round(opts.baseMargin - perOrder) : null;
    const rate =
      opts.sellPrice != null && opts.sellPrice > 0
        ? cpc / (opts.sellPrice * opts.cvr)
        : null;
    return {
      ...base,
      effectiveCpc: Math.round(cpc),
      adCostPerOrder: Math.round(perOrder),
      netProfit: net,
      adRateOfRevenue: rate != null ? Number(rate.toFixed(4)) : null,
    };
  });
}

/** 시나리오 입찰값 사다리 — 1위 평균입찰가 P의 {0.5×P, P, 2×P}, 10원 단위 반올림(설계 A1). */
export function bidLadder(topBid: number | null): number[] {
  if (!topBid || !Number.isFinite(topBid) || topBid <= 0) return [1000, 3000, 8000];
  const round10 = (n: number) => Math.max(70, Math.ceil(n / 10) * 10);
  return [round10(topBid * 0.5), round10(topBid), round10(topBid * 2)];
}

// ─────────────────────────────────────────────────────────────────────────
// 키워드 메리트 판정 — "광고를 하겠다"가 아니라 "이 키워드가 진짜 좋은 키워드인가"
// (대표님 2026-08-26: 광고비 표가 아니라 숨은 꿀 키워드 여부를 판정하는 게 목적)
// ─────────────────────────────────────────────────────────────────────────

export interface MeritInput {
  /** 월 검색량(PC+모바일) */
  totalQc: number;
  /** 평균 광고 깊이 0~10 — 광고주가 얼마나 붙어 있나(경쟁 대리) */
  plAvgDepth: number;
  /** 네이버 경쟁도 라벨(낮음/중간/높음) — 타이브레이크용 */
  compIdx: string;
  /** 시나리오 중 최저 매출대비 광고비율(실측 Estimate). 계산 불가면 null */
  bestAdRate: number | null;
  /** 그 시나리오의 한 건당 광고비. 계산 불가면 null */
  adCostPerOrder: number | null;
  /** 무광고 개당 순익. 시장가·매입가 미확정이면 null */
  baseMargin: number | null;
}

export type MeritGrade = "숨은 꿀" | "좋음" | "보통" | "비추" | "판정 보류";

export interface MeritVerdict {
  grade: MeritGrade;
  /** 한 줄 결론 */
  headline: string;
  /** 판정 근거 — 신호별 사실 문장(추측 없음) */
  reasons: string[];
}

/**
 * 실측 신호 3축으로 판정한다: ①수요(검색량) ②경쟁(광고 깊이) ③광고 효율(매출대비 광고비율).
 * 🔴 시장가·마진이 없으면 "좋다/나쁘다"를 지어내지 않고 보류로 말한다 — 있는 신호만 근거로 남긴다.
 */
export function keywordMerit(x: MeritInput): MeritVerdict {
  const reasons: string[] = [];
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

  // ① 수요
  const demandHigh = x.totalQc >= 30_000;
  const demandOk = x.totalQc >= 5_000;
  const demandMin = x.totalQc >= 3_000;
  reasons.push(
    `수요: 월 ${x.totalQc.toLocaleString("ko-KR")}회 — ${
      demandHigh ? "큰 시장" : demandOk ? "충분" : demandMin ? "기준(3천) 통과" : "기준 미달"
    }`,
  );

  // ② 경쟁(광고 깊이 = 그 키워드에 입찰 중인 광고주 수의 대리)
  const compLoose = x.plAvgDepth > 0 && x.plAvgDepth <= 6;
  const compSaturated = x.plAvgDepth >= 9;
  reasons.push(
    `경쟁: 광고 깊이 ${x.plAvgDepth || "미상"}${x.compIdx ? ` · 경쟁도 ${x.compIdx}` : ""} — ${
      x.plAvgDepth === 0 ? "광고 신호 없음" : compLoose ? "여유" : compSaturated ? "포화" : "보통"
    }`,
  );

  // ③ 광고 효율 — 실측 Estimate 기반
  if (x.bestAdRate != null) {
    reasons.push(
      `광고 효율: 매출의 ${pct(x.bestAdRate)}가 광고비 (통설 10% 대비 ${
        x.bestAdRate <= 0.1 ? "싸다" : x.bestAdRate <= 0.2 ? "감당 가능" : "비싸다"
      })`,
    );
  } else {
    reasons.push("광고 효율: 시장가 미확정이라 매출대비 비율 계산 불가");
  }
  if (x.adCostPerOrder != null && x.baseMargin != null) {
    const survives = x.baseMargin - x.adCostPerOrder;
    reasons.push(
      `광고 후 마진: 무광고 ${x.baseMargin.toLocaleString("ko-KR")}원 − 건당 광고 ${x.adCostPerOrder.toLocaleString(
        "ko-KR",
      )}원 = ${survives > 0 ? "+" : ""}${survives.toLocaleString("ko-KR")}원/개`,
    );
  }

  // 종합 — 마진·광고비율을 모르면 보류(지어내지 않는다)
  if (!demandMin) {
    return { grade: "비추", headline: "수요가 후보 기준(월 3,000회)에 못 미칩니다", reasons };
  }
  if (x.bestAdRate == null) {
    return {
      grade: "판정 보류",
      headline: "수요·경쟁 신호는 있으나 시장가·마진이 없어 광고 효율을 판정할 수 없습니다",
      reasons,
    };
  }
  const adKnown = x.adCostPerOrder != null && x.baseMargin != null;
  const adSurvives = adKnown && (x.baseMargin as number) > (x.adCostPerOrder as number);
  if ((adKnown && !adSurvives) || x.bestAdRate > 0.3) {
    return {
      grade: "비추",
      headline: "광고 시장이 과열 — 광고를 태우면 마진이 사라집니다. 무광고 또는 다른 키워드가 유리합니다",
      reasons,
    };
  }
  if (demandOk && compLoose && x.bestAdRate <= 0.1) {
    return {
      grade: "숨은 꿀",
      headline: "수요는 충분한데 광고 경쟁이 덜 붙었습니다 — 진입 적기 신호입니다",
      reasons,
    };
  }
  if (x.bestAdRate <= 0.15 && (!adKnown || adSurvives)) {
    return { grade: "좋음", headline: "광고를 포함해도 마진이 남는 정상 시장입니다", reasons };
  }
  return {
    grade: "보통",
    headline: "진입은 가능하나 광고 의존 시 마진이 얇아집니다 — 무광고 상위노출 전략이 안전합니다",
    reasons,
  };
}
