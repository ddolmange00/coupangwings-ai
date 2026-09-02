/**
 * 소싱 등급 산출 — 키워드·카테고리·상품 **3종을 각각** 채점한다.
 *
 * 방법론 근거(1차 출처 대조 2026-09-02):
 *  - 아이템스카우트 공식(school.itemscout.io/tip/category_search):
 *      "경쟁강도 = 상품수 ÷ 총검색수. 1보다 크면 수요보다 공급이 많다."
 *      🔴 "광고 없이 판매할 상품: **낮은 경쟁강도 & 낮은 상품 수**
 *          광고를 통해 판매할 상품: 조금 더 높은 경쟁강도 & 높은 검색 수"
 *      → 이 앱의 사용자는 광고를 집행하지 않는다. 따라서 검색량보다 **공급측(상품수)** 이 무겁고,
 *        비율(경쟁강도)과 절댓값(상품수)을 **둘 다** 본다.
 *  - Helium 10 Magnet IQ: search volume ÷ competing products (같은 지표의 역수)
 *  - RedSEO Keyword Opportunity: volume ÷ difficulty 를 0~100 으로 환산
 *  세 출처가 "수요 ÷ 공급" 하나로 수렴한다.
 *
 * 🔴 등급은 **탈락이 아니라 탐색 순서**다(analyze 스킬 적용 경계).
 *    판매 성과 표본이 없는 상태에서 "C=제외"는 무효다 — 키워드·카테고리는 순위만 매기고,
 *    실제 탈락은 실물이 확정된 **상품 단계에서만** 일어난다.
 *
 * 🔴 등급 컷오프는 절대 임계가 아니라 **분포 백분위**다. 상품수·가격은 매일 바뀌어서
 *    고정 임계는 같은 키워드의 판정을 날마다 뒤집는다. 대신 백분위가 "나쁜 모집단의 1등"을
 *    A 로 올리는 것을 막기 위해 절대 하한 게이트를 병행한다.
 */

export type Grade = "A" | "B" | "C" | "D";

export interface Component {
  key: string;
  label: string;
  /** 0~1 정규화 점수. null = 미확인 → 0 으로 세지 않고 분모에서 뺀다. */
  value: number | null;
  weight: number;
  /** 화면이 그대로 보여줄 원본 수치 */
  raw: string;
  /** 이 값이 어디서 왔는지 */
  source: string;
  /** 정규화 산출식 그대로 */
  formula: string;
}

export interface Scored {
  /** 확인된 성분만 재가중한 0~100 */
  score: number;
  components: Component[];
  evidence: {
    observed: number;
    total: number;
    /** 확인된 가중치 합 ÷ 전체 가중치 합 */
    coverage: number;
    label: "높음" | "보통" | "기초";
  };
  /** 채점 이전에 걸린 하드 게이트. 있으면 점수와 무관하게 최하위다. */
  blocked: string | null;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** 확인된 성분만 재가중한다. 미확인을 0 으로 넣으면 데이터가 적을수록 나쁜 것으로 보인다. */
export function combine(components: Component[], blocked: string | null = null): Scored {
  const observed = components.filter((c) => c.value !== null);
  const weightAll = components.reduce((sum, c) => sum + c.weight, 0);
  const weightSeen = observed.reduce((sum, c) => sum + c.weight, 0);
  const weighted = observed.reduce((sum, c) => sum + (c.value ?? 0) * c.weight, 0);
  const coverage = weightAll > 0 ? weightSeen / weightAll : 0;
  return {
    score: blocked ? 0 : weightSeen > 0 ? Math.round((weighted / weightSeen) * 100) : 0,
    components,
    evidence: {
      observed: observed.length,
      total: components.length,
      coverage,
      label: coverage >= 0.85 ? "높음" : coverage >= 0.6 ? "보통" : "기초",
    },
    blocked,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 등급화 — 분포 백분위 + 절대 하한
// ─────────────────────────────────────────────────────────────────────────

export interface GradeCutoffs {
  /** 상위 비율. 기본 A 10% · B 30% · C 60% */
  a: number;
  b: number;
  c: number;
}

export const DEFAULT_CUTOFFS: GradeCutoffs = { a: 0.1, b: 0.3, c: 0.6 };

/**
 * 같은 모집단 안에서의 상대 등급. 모집단이 바뀌어도 각 등급의 **양**이 일정하게 유지된다.
 * 표본이 20 미만이면 분포를 신뢰할 수 없어 등급을 만들지 않는다(전부 null).
 */
export function gradeByPercentile(
  scores: number[],
  cutoffs: GradeCutoffs = DEFAULT_CUTOFFS,
): (score: number) => Grade | null {
  const sorted = [...scores].filter((s) => Number.isFinite(s)).sort((a, b) => b - a);
  if (sorted.length < 20) return () => null;
  const at = (ratio: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
  const [ta, tb, tc] = [at(cutoffs.a), at(cutoffs.b), at(cutoffs.c)];
  return (score) => (score >= ta ? "A" : score >= tb ? "B" : score >= tc ? "C" : "D");
}

/**
 * 참조 컷오프 — 단건 조회처럼 **모집단이 없을 때만** 쓴다.
 * 가정값이 아니라 실측이다: 2026-09-01 스냅샷의 월검색 500+ 키워드 5,896건을 이 산식으로
 * 채점해 얻은 백분위(상위 10% ≥ 62 · 30% ≥ 48 · 60% ≥ 37, 중앙 40).
 * 모집단이 있으면 언제나 gradeByPercentile 이 우선이다.
 */
export const REFERENCE_CUTOFFS = { a: 62, b: 48, c: 37 };

export function gradeByReference(score: number): Grade {
  return score >= REFERENCE_CUTOFFS.a
    ? "A"
    : score >= REFERENCE_CUTOFFS.b
      ? "B"
      : score >= REFERENCE_CUTOFFS.c
        ? "C"
        : "D";
}

/** 등급별 접근 — 등급은 라벨이 아니라 다음 행동을 정한다(analyze §1 분기). */
export const GRADE_ACTION: Record<Grade, string> = {
  A: "우선 검토",
  B: "후보 비교",
  C: "조건 확인",
  D: "보류",
};

/** 화면 툴팁용 한 줄 요약 — 확인된 성분의 원본 수치를 그대로 잇는다. */
export function summarize(scored: Scored): string {
  if (scored.blocked) return scored.blocked;
  const parts = scored.components
    .filter((c) => c.value !== null)
    .map((c) => `${c.label} ${Math.round((c.value ?? 0) * 100)} (${c.raw})`);
  const missing = scored.components.filter((c) => c.value === null).map((c) => c.label);
  return [
    ...parts,
    missing.length ? `미확인: ${missing.join("·")}` : null,
    `근거 ${scored.evidence.observed}/${scored.evidence.total} (${Math.round(scored.evidence.coverage * 100)}%)`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * 백분위만 쓰면 **모집단이 전부 나빠도 상위 10%가 A** 가 된다.
 * 통과 못 하면 등급과 무관하게 D 로 눌러 그 함정을 막는다.
 */
export function applyFloor(grade: Grade | null, floors: { ok: boolean; reason: string }[]): {
  grade: Grade | null;
  failed: string[];
} {
  const failed = floors.filter((f) => !f.ok).map((f) => f.reason);
  return { grade: failed.length ? "D" : grade, failed };
}

// ─────────────────────────────────────────────────────────────────────────
// 정규화 조각 — 산출식을 화면과 공유하기 위해 문자열로도 남긴다
// ─────────────────────────────────────────────────────────────────────────

const DEMAND_MIN = 500;
const DEMAND_CAP = 20_000;

/** 수요 — 로그 스케일 + 상한 캡. 대형 키워드는 신규 진입이 어려워 추가 가점이 없다. */
export function demandScore(monthlyQc: number): number {
  return clamp01(
    (Math.log10(Math.max(1, monthlyQc)) - Math.log10(DEMAND_MIN)) /
      (Math.log10(DEMAND_CAP) - Math.log10(DEMAND_MIN)),
  );
}

/** 경쟁강도 = 상품수 ÷ 검색량. 0.1 이하 만점, 1 에서 0.67, 100 이상 0점. */
export function competitionScore(productCount: number, monthlyQc: number): number | null {
  if (!(monthlyQc > 0) || !Number.isFinite(productCount) || productCount < 0) return null;
  const ratio = productCount / monthlyQc;
  if (!(ratio > 0)) return 1;
  return clamp01(1 - (Math.log10(ratio) + 1) / 3);
}

/** 절대 상품수 — 광고를 안 하면 경쟁사 수 자체가 노출을 좌우한다. 100건 이하 만점. */
export function supplyDensityScore(productCount: number): number | null {
  if (!Number.isFinite(productCount) || productCount < 0) return null;
  return clamp01(1 - (Math.log10(Math.max(100, productCount)) - 2) / 3);
}

/** 매입 가능성 — 도매 매물 수. 0건이면 아무리 좋은 키워드여도 팔 수 없다. */
export function sourceabilityScore(supplyCount: number): number | null {
  if (!Number.isFinite(supplyCount) || supplyCount < 0) return null;
  if (supplyCount === 0) return 0;
  return clamp01(Math.log10(supplyCount) / Math.log10(50));
}

/** 유행 — 최근 2개월 ÷ 이전 6개월. 0.5배 0점, 1배 50점, 2배 이상 만점. */
export function trendScore(ratio: number | null | undefined): number | null {
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) return null;
  return clamp01((Math.log2(ratio) + 1) / 2);
}

/**
 * 광고 밀도 — 파워링크 깊이(0~10). **등록 상품수를 못 얻는 동안의 경쟁자 수 대리 지표**다.
 *
 * 상품수 확보 경로가 전부 막혀 있다(실측 2026-09-02: API HUB 미제공 · 웹은 418 →
 * 브라우저 자동화까지 가면 CAPTCHA · 쿠팡 403 · 다나와 값 신뢰 불가). 광고 깊이는
 * "그 키워드에 돈을 걸고 있는 셀러 수"라 경쟁 밀도의 정직한 대리다.
 *
 * 🔴 **역U자여야 한다.** "낮을수록 좋음"으로 두면 광고주가 아예 없는 비상업 검색어가
 *    만점을 받는다(실측 2026-09-02: 그렇게 짰더니 상위 8건이 추석·고양이의날·데블스플랜
 *    ·사랑이라말해요로 채워졌다). 광고가 0~1 인 것은 경쟁이 없는 게 아니라
 *    **아무도 여기서 돈이 안 된다고 판단한 것**이다.
 */
const AD_DEPTH_PEAK = 4;

export function adDensityScore(depth: number | null | undefined): number | null {
  if (typeof depth !== "number" || !Number.isFinite(depth) || depth < 0) return null;
  return clamp01(1 - Math.abs(depth - AD_DEPTH_PEAK) / 6);
}

/** 입찰가 최적점 — 이 근처가 "돈은 되는데 아직 과열되지 않은" 구간이다. */
const BID_PEAK = 2_000;
const BID_FLOOR = 70;
const BID_CEIL = 30_000;

/**
 * 입찰가 — **역U자**. 두 뜻이 겹치기 때문이다.
 *  - 너무 싸다(70원대): 광고주가 붙지 않는다 = 그 키워드로 돈이 안 된다
 *  - 적당하다(2,000원): 클릭 하나에 2,000원을 낸다 = 그만큼 남는다는 시장의 실측 증언
 *  - 너무 비싸다(3만원): 대형 셀러 각축장 = 신규가 비집을 틈이 없다
 * 🔴 이 값은 "우리가 광고비를 얼마 낼지"가 아니라 **경쟁·수익성 신호**로만 쓴다.
 */
export function bidHeatScore(bid: number | null | undefined): number | null {
  if (typeof bid !== "number" || !Number.isFinite(bid) || bid <= 0) return null;
  const peak = Math.log10(BID_PEAK);
  const span = Math.max(peak - Math.log10(BID_FLOOR), Math.log10(BID_CEIL) - peak);
  return clamp01(1 - Math.abs(Math.log10(bid) - peak) / span);
}

// ─────────────────────────────────────────────────────────────────────────
// 1) 키워드 등급
// ─────────────────────────────────────────────────────────────────────────

export interface KeywordGradeInput {
  keyword: string;
  monthlyQc: number;
  /** 파워링크 광고 깊이 0~10 — 상품수 대신 쓰는 경쟁 밀도 */
  adDepth?: number | null;
  /** 순위별 예상 입찰가. 3위 값을 우선하고 없으면 1위 값을 넘긴다. */
  bid?: number | null;
  /** 네이버 등록 상품수. 확보 경로가 아직 없어 대개 null 이다. */
  productCount?: number | null;
  /** 도매매·도매꾹 매물 수 */
  supplyCount?: number | null;
  /** 광고 클릭 발생 여부(상업성 신호) */
  monthlyClicks?: number | null;
  trendRatio?: number | null;
  /** 성인 검색어 판정(네이버) */
  adult?: boolean | null;
  /** 검색 지문의 뉴스 비중 — 이슈어 강등용 */
  newsShare?: number | null;
  /**
   * 이미 분류기가 "소싱 대상 아님"으로 판정한 키워드(keyword_category.sourcing_fit=0).
   * 절기·방송·인물처럼 검색량은 크지만 팔 상품이 없는 것들이라 채점 전에 차단한다.
   */
  sourcingFit?: boolean | null;
}

/**
 * 뉴스 비중 임계 — 이 위면 이슈성 검색어로 본다.
 *
 * 실측으로 조정한 값이다(2026-09-02, 라이브 상위 20건):
 *   통과해야 할 상품  베개 1.09% · 커블체어 1.33% · 키보드 1.45% · 닭가슴살 1.58%
 *   걸러야 할 비상품  사우나 2.15% · 밴드 3.33% · 목욕탕 3.49% · 동물병원 4.12% ·
 *                    미세먼지 10.48% · 추석 11.12%
 * 1.5% 로 두었더니 닭가슴살·커블체어 같은 진짜 상품이 걸렸다. 2.0% 가 두 무리를 가른다.
 * 🔴 과차단보다 과통과 쪽으로 둔다 — 좋은 키워드를 놓치는 비용이 훨씬 크다.
 */
export const NEWS_SHARE_LIMIT = 0.02;

export function gradeKeyword(input: KeywordGradeInput): Scored {
  const blocked =
    input.adult === true
      ? "성인 검색어 — 취급 대상이 아닙니다"
      : input.sourcingFit === false
        ? "소싱 대상 아님 — 팔 상품을 특정할 수 없는 검색어입니다"
        : null;

  const product = input.productCount ?? null;
  const competition = product == null ? null : competitionScore(product, input.monthlyQc);
  // 상품수를 확보하면 경쟁강도(비율)와 경쟁사 수(절댓값)의 평균으로 쓴다.
  const density = product == null ? null : supplyDensityScore(product);
  const productSignal =
    competition == null || density == null ? null : (competition + density) / 2;
  const supply = input.supplyCount == null ? null : sourceabilityScore(input.supplyCount);
  const clicks = input.monthlyClicks ?? null;
  const trend = trendScore(input.trendRatio);

  // 이슈어는 제외하지 않고 상업성 성분을 깎는다 — "말복"처럼 검색은 많지만 팔 상품이 없는 것.
  const issue = typeof input.newsShare === "number" && input.newsShare > NEWS_SHARE_LIMIT;
  const commercial = clicks == null ? null : issue ? 0 : clicks > 0 ? 1 : 0;

  return combine(
    [
      {
        key: "adDensity",
        label: "경쟁 밀도",
        value: adDensityScore(input.adDepth),
        weight: 20,
        raw:
          input.adDepth == null
            ? "광고 깊이 미수집"
            : input.adDepth === 0
              ? "광고주 0 — 경쟁 없음이자 수익성 미확인"
              : `파워링크 깊이 ${input.adDepth}`,
        source: "네이버 검색광고 plAvgDepth (등록 상품수 대리)",
        formula: "깊이 0 → 0.3 · 그 외 (10 − 깊이) ÷ 6",
      },
      {
        key: "bidHeat",
        label: "수익성·과열",
        value: bidHeatScore(input.bid),
        weight: 15,
        raw:
          input.bid == null
            ? "입찰가 미확인"
            : `상단 예상입찰 ${input.bid.toLocaleString()}원 — 광고주가 클릭당 이만큼 낸다`,
        source: "네이버 검색광고 순위별 예상 입찰가",
        formula: `1 − |log₁₀(입찰가) − log₁₀(${BID_PEAK.toLocaleString()})| ÷ span  (역U자: ${BID_FLOOR}원 이하도 ${BID_CEIL.toLocaleString()}원 이상도 감점)`,
      },
      {
        key: "competition",
        label: "경쟁강도",
        value: productSignal,
        weight: 10,
        raw:
          product == null
            ? "등록 상품수 미확보 — 수집 경로가 전부 막혀 있습니다"
            : `${product.toLocaleString()}개 ÷ 월 ${input.monthlyQc.toLocaleString()}회 = ${(product / Math.max(1, input.monthlyQc)).toFixed(2)}`,
        source: "네이버 등록 상품수 ÷ 검색광고 월 검색량",
        formula: "1 − (log₁₀(상품수÷검색량) + 1) ÷ 3",
      },
      {
        key: "demand",
        label: "수요",
        value: demandScore(input.monthlyQc),
        weight: 25,
        raw: `월 ${input.monthlyQc.toLocaleString()}회`,
        source: "네이버 검색광고 키워드도구",
        formula: `(log₁₀(검색량) − log₁₀(${DEMAND_MIN})) ÷ (log₁₀(${DEMAND_CAP.toLocaleString()}) − log₁₀(${DEMAND_MIN}))`,
      },
      {
        key: "sourceability",
        label: "매입 가능성",
        value: supply,
        weight: 15,
        raw: input.supplyCount == null ? "도매 조회 안 함" : `도매 매물 ${input.supplyCount.toLocaleString()}건`,
        source: "도매꾹 getItemList totalCount",
        formula: "log₁₀(매물수) ÷ log₁₀(50)",
      },
      {
        key: "commercial",
        label: "상업성",
        value: commercial,
        weight: 10,
        raw:
          clicks == null
            ? "클릭 미수집"
            : issue
              ? `이슈성 검색어 — 뉴스 비중 ${((input.newsShare ?? 0) * 100).toFixed(1)}%`
              : clicks > 0
                ? `광고 클릭 월 ${clicks.toLocaleString()}회`
                : "광고 클릭 0 — 정보성 의심",
        source: "검색광고 클릭수 + 검색 지문 뉴스 비중",
        formula: `클릭>0 이고 뉴스비중 ≤ ${(NEWS_SHARE_LIMIT * 100).toFixed(1)}% 이면 1, 아니면 0`,
      },
      {
        key: "trend",
        label: "유행",
        value: trend,
        weight: 5,
        raw: trend == null ? "추이 미확인" : `최근 2개월이 이전 6개월의 ${input.trendRatio!.toFixed(2)}배`,
        source: "네이버 데이터랩 검색어 트렌드",
        formula: "(log₂(배율) + 1) ÷ 2",
      },
    ],
    blocked,
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 2) 카테고리 등급 — 키워드의 집합이므로 합계가 아니라 **밀도**로 본다
// ─────────────────────────────────────────────────────────────────────────

export interface CategoryGradeInput {
  name: string;
  /** 이 분야에서 채점된 키워드들의 점수 */
  keywordScores: number[];
  /** 그중 A·B 등급 개수 */
  strongCount: number;
  /** 검색량 합 */
  totalQc: number;
  /** 키워드별 경쟁강도(상품수÷검색량)의 중앙값. 미수집이면 null */
  medianCompetition?: number | null;
  /** 도매 매물이 확인된 키워드 비율 0~1 */
  sourceableRatio?: number | null;
}

/**
 * 🔴 합계로 매기면 큰 분야가 항상 이긴다. "이 분야를 파면 쓸 만한 게 몇 %냐"가 판단 기준이므로
 *    기회 **밀도**를 주 성분으로 둔다.
 */
export function gradeCategory(input: CategoryGradeInput): Scored {
  const n = input.keywordScores.length;
  const density = n > 0 ? clamp01(input.strongCount / n) : null;
  const competition =
    input.medianCompetition == null
      ? null
      : clamp01(1 - (Math.log10(Math.max(0.001, input.medianCompetition)) + 1) / 3);
  const size = clamp01(Math.log10(Math.max(1, input.totalQc)) / Math.log10(10_000_000));
  const sourceable = input.sourceableRatio == null ? null : clamp01(input.sourceableRatio);

  return combine([
    {
      key: "density",
      label: "기회 밀도",
      value: density,
      weight: 35,
      raw: n === 0 ? "채점된 키워드 없음" : `${input.strongCount}/${n}개가 A·B`,
      source: "이 분야 키워드 등급 분포",
      formula: "A·B 등급 수 ÷ 채점 키워드 수",
    },
    {
      key: "competition",
      label: "미개척도",
      value: competition,
      weight: 25,
      raw: input.medianCompetition == null ? "상품수 미수집" : `중앙 경쟁강도 ${input.medianCompetition.toFixed(2)}`,
      source: "키워드별 경쟁강도의 중앙값",
      formula: "1 − (log₁₀(중앙 경쟁강도) + 1) ÷ 3",
    },
    {
      key: "size",
      label: "시장 크기",
      value: size,
      weight: 20,
      raw: `검색량 합 월 ${input.totalQc.toLocaleString()}회`,
      source: "이 분야 키워드 검색량 합",
      formula: "log₁₀(검색량 합) ÷ log₁₀(10,000,000)",
    },
    {
      key: "sourceable",
      label: "매입 가능 비율",
      value: sourceable,
      weight: 20,
      raw: sourceable == null ? "도매 조회 안 함" : `${(sourceable * 100).toFixed(0)}%의 키워드에 도매 매물 확인`,
      source: "도매꾹 조회 결과",
      formula: "도매 매물이 있는 키워드 수 ÷ 조회한 키워드 수",
    },
  ]);
}

// ─────────────────────────────────────────────────────────────────────────
// 3) 상품 등급 — 실물이라 확정 판정이 가능하다. **탈락은 여기서만** 일어난다.
// ─────────────────────────────────────────────────────────────────────────

export interface ProductGradeInput {
  title: string;
  /** 판매가 기준 마진율 0~1 */
  marginRate: number | null;
  /** 마진액(원) */
  marginAmount: number | null;
  /** 동일 상품 확정 근거 — 이미지 해시 일치면 "image", 제목 유사면 "title", 없으면 null */
  matchBasis: "image" | "title" | null;
  matchConfidence?: number | null;
  /** 매입 후보 수(도매매·도매꾹·해외 합) */
  supplierCount: number;
  /** 최소 주문 수량. 1이면 위탁 가능 */
  moq: number | null;
  /** 시장 판매가 분포에서 내 진입가의 백분위(0=최저가, 1=최고가) */
  pricePosition: number | null;
  /** 등록을 막는 사유. 있으면 하드 게이트 */
  registrationBlockers: string[];
  /** 사업 조건 — 이 아래로는 팔지 않는다 */
  minMarginRate: number;
}

export function gradeProduct(input: ProductGradeInput): Scored {
  const blocked = input.registrationBlockers.length
    ? `등록 불가 — ${input.registrationBlockers.join(" · ")}`
    : null;

  // 마진율 — 최소 기준을 0점, 그 2.5배를 만점으로 둔다(사업 조건 기준의 상대 평가).
  const marginCeil = Math.max(input.minMarginRate * 2.5, input.minMarginRate + 0.1);
  const margin =
    input.marginRate == null
      ? null
      : clamp01((input.marginRate - input.minMarginRate) / (marginCeil - input.minMarginRate));

  // 확실성 — 이미지 일치가 1급 근거, 제목 유사도는 보조다(제목은 브랜드·세트 표기가 갈린다).
  const certainty =
    input.matchBasis === "image"
      ? 1
      : input.matchBasis === "title"
        ? clamp01((input.matchConfidence ?? 0.5) * 0.6)
        : null;

  // 매입 안정성 — 공급처가 여럿이면 한 곳이 품절나도 죽지 않는다. MOQ 1이면 재고 부담 0.
  const suppliers = clamp01(input.supplierCount / 3);
  const moqEase = input.moq == null ? null : input.moq <= 1 ? 1 : clamp01(1 - Math.log10(input.moq) / 2);
  const stability = moqEase == null ? suppliers : (suppliers + moqEase) / 2;

  // 가격 경쟁력 — 최저가 경쟁은 피하고 중앙값 아래가 유리하다. 0.25 지점이 최적.
  const price =
    input.pricePosition == null ? null : clamp01(1 - Math.abs(input.pricePosition - 0.25) / 0.75);

  return combine(
    [
      {
        key: "margin",
        label: "마진율",
        value: margin,
        weight: 35,
        raw:
          input.marginRate == null
            ? "마진 계산 불가"
            : `${(input.marginRate * 100).toFixed(1)}%${input.marginAmount != null ? ` · 건당 ${Math.round(input.marginAmount).toLocaleString()}원` : ""}`,
        source: "판매가 − 매입가 − 배송비 − 수수료(실효 15.2%)",
        formula: `(마진율 − 최소 ${(input.minMarginRate * 100).toFixed(0)}%) ÷ (${(marginCeil * 100).toFixed(0)}% − ${(input.minMarginRate * 100).toFixed(0)}%)`,
      },
      {
        key: "certainty",
        label: "동일상품 확실성",
        value: certainty,
        weight: 25,
        raw:
          input.matchBasis === "image"
            ? "대표이미지 일치 — 같은 공급 원본"
            : input.matchBasis === "title"
              ? `제목 유사도 ${((input.matchConfidence ?? 0) * 100).toFixed(0)}% — 규격 확인 필요`
              : "동일 상품 미확인 — 마진은 추정치",
        source: "이미지 해시 대조(1급) / 제목 유사도(보조)",
        formula: "이미지 일치 = 1 · 제목만 일치 = 유사도 × 0.6",
      },
      {
        key: "stability",
        label: "매입 안정성",
        value: stability,
        weight: 20,
        raw: `공급처 ${input.supplierCount}곳${input.moq != null ? ` · 최소주문 ${input.moq.toLocaleString()}개` : ""}`,
        source: "도매꾹·도매매·해외 매입 후보",
        formula: "(min(공급처수÷3, 1) + MOQ 용이도) ÷ 2",
      },
      {
        key: "price",
        label: "가격 경쟁력",
        value: price,
        weight: 20,
        raw:
          input.pricePosition == null
            ? "시장가 분포 미확인"
            : `시장 분포의 하위 ${(input.pricePosition * 100).toFixed(0)}% 지점`,
        source: "동일·유사 상품 실판매가 분포",
        formula: "1 − |백분위 − 0.25| ÷ 0.75  (최저가 경쟁 회피, 중앙값 아래 선호)",
      },
    ],
    blocked,
  );
}

/** 상품 단계의 절대 하한 — 여기서만 실제 탈락이 일어난다. */
export function productFloors(input: ProductGradeInput): { ok: boolean; reason: string }[] {
  return [
    {
      ok: input.registrationBlockers.length === 0,
      reason: `등록 불가: ${input.registrationBlockers.join(" · ")}`,
    },
    {
      ok: input.marginRate != null && input.marginRate >= input.minMarginRate,
      reason:
        input.marginRate == null
          ? "마진을 계산하지 못했습니다"
          : `마진율 ${(input.marginRate * 100).toFixed(1)}% < 최소 ${(input.minMarginRate * 100).toFixed(0)}%`,
    },
    { ok: input.supplierCount > 0, reason: "매입처를 찾지 못했습니다" },
  ];
}
