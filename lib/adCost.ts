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
