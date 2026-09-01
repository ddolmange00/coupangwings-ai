/**
 * 키워드 기회 점수 — "검색량 많다고 좋은 게 아니다"를 산식에 내장한다.
 *
 * 방법론 근거(2026-08-18 벤치마킹 조사 — 블랙키위·아이템스카우트 공식 문서 + 셀러 실전 기준):
 *  - 수요는 로그 스케일 + 상한 캡: 발굴 하한 500(윈들리) ~ 대형 경계 상한 20,000[제안].
 *    상한을 넘는 검색량은 추가 가점이 없다 — 대형 키워드는 신규 셀러가 1페이지 진입 불가.
 *  - 정석 경쟁 지표는 "상품수 ÷ 검색수"(아이템스카우트 공식)지만 **상품수는 API 밖**이다.
 *    이 앱이 가진 경쟁 신호는 광고 쪽뿐: plAvgDepth(파워링크 깊이 0~10)와 compIdx(low/mid/high).
 *    → 광고 깊이를 경쟁 대리 지표로 쓴다[제안 — 상품수 확보(크롤) 전까지의 정직한 대체].
 *  - 쇼핑성: 광고 클릭이 실제로 발생하는 키워드만 상업성 있다(클릭 0 = 정보성 의심 — 기존
 *    수요 게이트와 동일 논리).
 *  - compIdx 는 3단계 계단값이라 주 성분이 아닌 타이브레이크(+5점)로 격리[조사 제안 그대로].
 *
 * 한계(정직 표기): 네이버쇼핑 등록 상품수가 없어 진짜 경쟁강도(상품수÷검색수)는 계산하지
 * 못한다. 광고 깊이는 "광고주가 몰린 정도"이지 상품 공급량이 아니다 — 대리 지표다.
 */

export interface KeywordScoreInput {
  totalQc: number;
  plAvgDepth: number;
  compIdx: string | null;
  mobileClk: number;
  pcClk: number;
  /** 최근 2개월 평균 ÷ 이전 6개월 평균. 없으면 기존 점수 가중치를 그대로 쓴다. */
  trendRatio?: number | null;
  /** 네이버 검색광고 순위별 예상 입찰가. 실제 CPC가 아니라 상단 노출 난이도 신호다. */
  bid1?: number | null;
  bid3?: number | null;
}

export interface KeywordScore {
  /** 확인된 성분만 재가중한 0~100 점수 */
  score: number;
  grade: "A" | "B" | "C" | "D";
  action: "우선 검토" | "후보 비교" | "조건 확인" | "보류";
  /** 5개 성분 중 실제로 확인된 수. 카테고리 집계처럼 입찰·추이가 없으면 낮아진다. */
  evidence: { observed: number; total: 5; label: "높음" | "보통" | "기초" };
  components: {
    demand: number;
    competition: number;
    commercial: number;
    trend: number | null;
    adEfficiency: number | null;
  };
  /** 화면 툴팁용 — 왜 이 점수인지 성분별로 밝힌다 */
  note: string;
}

const V_MIN = 500; // 발굴 하한 [출처: 윈들리]
const V_MAX = 20_000; // 대형 키워드 캡 [제안]

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function keywordOpportunity(k: KeywordScoreInput): KeywordScore {
  // 수요 D̂ — 로그 스케일, 상한 캡(검색량이 많다고 계속 좋아지지 않는다)
  const demand = clamp01(
    (Math.log10(Math.max(1, k.totalQc)) - Math.log10(V_MIN)) /
      (Math.log10(V_MAX) - Math.log10(V_MIN)),
  );
  // 경쟁 Ĉ — 광고 깊이 대리 지표. 깊이 0~4 = 광고 공백(만점 아님 — 비상업 의심과 겹침),
  // 5~7 = 상업성 확인 + 여유, 8~10 = 포화. 기존 파이프라인 게이트(5~10)와 정합.
  const depth = k.plAvgDepth;
  const competition = depth <= 0 ? 0.3 : clamp01((10 - depth) / 6); // depth 4→1.0, 10→0
  // 쇼핑성 Ŝ — 광고 클릭 실발생 여부(연속값이 아니라 존재 신호)
  const clicks = k.mobileClk + k.pcClk;
  const shopping = clicks > 0 ? 1 : 0;

  const hasTrend = typeof k.trendRatio === "number" && Number.isFinite(k.trendRatio) && k.trendRatio > 0;
  // 유행 T̂ — 0.5배=0점, 1배=50점, 2배 이상=100점인 로그 스케일.
  // 급등 배율이 수요·경쟁 근거를 압도하지 않도록 전체 점수의 20%로 제한한다.
  const trend = hasTrend ? clamp01((Math.log2(k.trendRatio!) + 1) / 2) : null;
  const bid =
    typeof k.bid3 === "number" && Number.isFinite(k.bid3) && k.bid3 > 0
      ? k.bid3
      : typeof k.bid1 === "number" && Number.isFinite(k.bid1) && k.bid1 > 0
        ? k.bid1
        : null;
  // 순위 예상 입찰가 100~20,000원 로그 구간을 역점수화한다. 실제 CPC로 오인하지 않는다.
  const adEfficiency = bid == null
    ? null
    : 1 - clamp01(Math.log(Math.max(100, bid) / 100) / Math.log(20_000 / 100));

  // 확인되지 않은 성분은 0점으로 넣지 않고 분모에서도 뺀다. 대신 evidence로 완성도를 공개한다.
  const factors = [
    { value: demand, weight: 30 },
    { value: competition, weight: 25 },
    { value: shopping, weight: 20 },
    { value: trend, weight: 15 },
    { value: adEfficiency, weight: 10 },
  ].filter((factor): factor is { value: number; weight: number } => factor.value !== null);
  const weighted = factors.reduce((sum, factor) => sum + factor.value * factor.weight, 0);
  const weight = factors.reduce((sum, factor) => sum + factor.weight, 0);
  // compIdx 3단계는 계단값이라 주 성분에 섞지 않고 작은 보너스로만 사용한다.
  const bonus = k.compIdx === "낮음" || k.compIdx?.toLowerCase() === "low" ? 3 : 0;
  const score = Math.min(100, Math.round((weighted / Math.max(1, weight)) * 100 + bonus));

  const grade: KeywordScore["grade"] =
    score >= 80 ? "A" : score >= 65 ? "B" : score >= 50 ? "C" : "D";
  const action: KeywordScore["action"] =
    grade === "A" ? "우선 검토" : grade === "B" ? "후보 비교" : grade === "C" ? "조건 확인" : "보류";
  const observed = factors.length;
  const evidence: KeywordScore["evidence"] = {
    observed,
    total: 5,
    label: observed >= 5 ? "높음" : observed >= 4 ? "보통" : "기초",
  };

  return {
    score,
    grade,
    action,
    evidence,
    components: {
      demand: Math.round(demand * 100),
      competition: Math.round(competition * 100),
      commercial: Math.round(shopping * 100),
      trend: trend == null ? null : Math.round(trend * 100),
      adEfficiency: adEfficiency == null ? null : Math.round(adEfficiency * 100),
    },
    note:
      `수요 ${(demand * 100).toFixed(0)} (검색 ${k.totalQc.toLocaleString()}회, ${V_MAX.toLocaleString()} 캡)` +
      ` · 광고경쟁 ${(competition * 100).toFixed(0)} (깊이 ${depth})` +
      ` · 쇼핑성 ${shopping ? "확인" : "미확인(클릭 0)"}` +
      (hasTrend
        ? ` · 유행 ${(trend! * 100).toFixed(0)} (${k.trendRatio!.toFixed(2)}배)`
        : " · 유행 미확인") +
      (bid == null
        ? " · 순위 입찰가 미확인"
        : ` · 광고비 효율 ${(adEfficiency! * 100).toFixed(0)} (상단 예상입찰 ${bid.toLocaleString()}원)` ) +
      (bonus ? " · 광고경쟁도 낮음 +3" : "") +
      ` · 근거 ${observed}/5` +
      " — 상품수 기반 경쟁강도는 미보유(광고 깊이로 대리)",
  };
}
