import type { PerformanceRow } from "./naver.ts";
import { ANCHORS, bidHeatScore } from "./grade.ts";
import { KEYWORD_POLICY } from "./sourcingPolicy.ts";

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
  /**
   * 클릭 1회 예상 입찰가(원) — 3위 값 우선, 없으면 1위(lib/grade.ts gradeKeyword 와 같은 관례). null = 미확인.
   * 🔴 우리 광고비가 아니라 **수익성 증거**다 — 우리는 광고주가 아니라 등록 셀러다.
   *    광고주가 클릭 1회에 이만큼 내고 데려간다면 그 키워드로 팔면 남는다는 뜻이다(대표님 원칙).
   */
  bid: number | null;
}

/**
 * 입찰가 분포 중앙 — lib/grade.ts ANCHORS.bid 의 p50 실측값(2026-09-01 5,917건, 1,000원).
 * 새 임계값이 아니라 채점 산식(bidHeatScore)이 쓰는 분포를 그대로 읽는다.
 */
const BID_MEDIAN = ANCHORS.bid.v[ANCHORS.bid.p.indexOf(0.5)];

export type MeritGrade = "숨은 꿀" | "좋음" | "보통" | "비추" | "판정 보류";

export interface MeritVerdict {
  grade: MeritGrade;
  /** 한 줄 결론 */
  headline: string;
  /** 판정 근거 — 신호별 사실 문장(추측 없음) */
  reasons: string[];
}

/**
 * 키워드 기회는 ①수요 ②광고주 경쟁/상업성 ③광고 클릭단가(수익성 증거) 신호로 판정한다.
 * 네이버 광고 Estimate·입찰가는 시장 센서이며 우리 광고비가 아니다. 키워드 등급에서 손익 차감하지 않는다 —
 * 입찰가는 **가점 근거로만** 쓰고, 낮거나 없다고 깎지 않는다.
 * 실제 상품 손익은 매입가·판매가·수수료·물류 등 product economics 단계에서 별도로 판정한다.
 */
export function keywordMerit(x: MeritInput): MeritVerdict {
  const reasons: string[] = [];

  // ① 수요
  const demandHigh = x.totalQc >= 30_000;
  const demandOk = x.totalQc >= KEYWORD_POLICY.promoteMinMonthlyQc;
  const demandMin = x.totalQc >= KEYWORD_POLICY.intakeMinMonthlyQc;
  reasons.push(
    `수요: 월 ${x.totalQc.toLocaleString("ko-KR")}회 — ${
      demandHigh ? "큰 시장" : demandOk ? "자동 통과 수요선" : demandMin ? "탐색 유입선 통과" : "기준 미달"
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

  // ③ 광고 데이터는 비용이 아니라 시장 센서다. 광고주가 많이 붙은 정도만 경쟁/상업성으로 해석한다.
  reasons.push(
    x.plAvgDepth === 0
      ? "상업성: 광고주 활동 신호를 확인하지 못했습니다"
      : `상업성: 광고주 활동이 관측됩니다 — 광고 깊이 ${x.plAvgDepth} (우리 광고비 차감 없음)`,
  );

  // ④ 광고 클릭단가 = 수익성 증거. 분포 위치는 등급 산식과 같은 bidHeatScore(실측 백분위)로 읽는다.
  const bidPercentile = bidHeatScore(x.bid);
  const bidStrong = x.bid != null && bidPercentile != null && x.bid >= BID_MEDIAN;
  reasons.push(
    x.bid == null || bidPercentile == null
      ? "광고 클릭단가: 입찰가 미확인 — 수익성 증거 없음(감점하지 않음)"
      : `광고 클릭단가: 클릭 1회 ${x.bid.toLocaleString("ko-KR")}원 — 광고주가 이만큼 내고 데려간다 = 이 키워드로 팔면 남는 시장` +
          ` (실측 분포 상위 ${Math.max(1, Math.round((1 - bidPercentile) * 100))}% · 중앙 ${BID_MEDIAN.toLocaleString("ko-KR")}원)`,
  );

  // 종합 — 키워드 단계에서는 수요·시장 경쟁·수익성 증거만 본다. 상품 손익은 후단 economics가 담당한다.
  if (!demandMin) {
    return { grade: "비추", headline: `수요가 탐색 유입선(월 ${KEYWORD_POLICY.intakeMinMonthlyQc.toLocaleString("ko-KR")}회)에 못 미칩니다`, reasons };
  }
  if (demandOk && compLoose) {
    return { grade: "숨은 꿀", headline: "수요는 충분하고 광고주 경쟁은 상대적으로 덜 붙은 시장입니다", reasons };
  }
  if (demandHigh && compSaturated) {
    return { grade: "좋음", headline: "수요와 광고주 활동이 모두 강합니다 — 경쟁이 높은 큰 시장입니다", reasons };
  }
  if (demandOk) {
    return { grade: "좋음", headline: "수요가 충분합니다 — 실제 상품 공급·가격·마진 검증으로 넘길 후보입니다", reasons };
  }
  if (bidStrong) {
    return {
      grade: "좋음",
      headline: `수요는 탐색 유입선이지만 광고주가 클릭 1회에 분포 중앙(${BID_MEDIAN.toLocaleString("ko-KR")}원) 이상을 냅니다 — 돈이 도는 키워드입니다`,
      reasons,
    };
  }
  return {
    grade: "보통",
    headline: "최소 수요 기준은 통과했습니다 — 후단 상품 검증에서 공급성과 economics를 확인합니다",
    reasons,
  };
}
