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
}

export interface KeywordScore {
  /** 0~105 (기본 100 + 광고 타이브레이크 5) */
  score: number;
  grade: "A" | "B" | "C" | "D";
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

  const base = 100 * (0.45 * demand + 0.35 * competition + 0.2 * shopping);
  // 타이브레이크 — compIdx 3단계는 주 성분에 넣으면 계단 왜곡이 생긴다
  const bonus = k.compIdx === "낮음" || k.compIdx?.toLowerCase() === "low" ? 5 : 0;
  const score = Math.round(base + bonus);

  const grade: KeywordScore["grade"] =
    score >= 75 ? "A" : score >= 60 ? "B" : score >= 45 ? "C" : "D";

  return {
    score,
    grade,
    note:
      `수요 ${(demand * 100).toFixed(0)} (검색 ${k.totalQc.toLocaleString()}회, ${V_MAX.toLocaleString()} 캡)` +
      ` · 광고경쟁 ${(competition * 100).toFixed(0)} (깊이 ${depth})` +
      ` · 쇼핑성 ${shopping ? "확인" : "미확인(클릭 0)"}` +
      (bonus ? " · 광고경쟁도 낮음 +5" : "") +
      " — 상품수 기반 경쟁강도는 미보유(광고 깊이로 대리)",
  };
}
