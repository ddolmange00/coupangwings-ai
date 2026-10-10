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
 *  - 벤치마킹 추가(2026-09-05, 1차 출처 school.itemscout.io/wiki/keyword-index · coupilot.net):
 *      아이템스카우트는 검색수·상품수·경쟁강도 외에 **광고 클릭 경쟁률(상품수÷클릭수)·클릭당 광고비·
 *      상위 40/80 상품의 6개월 매출·판매량·평균가**를, 쿠파일럿은 **예상 순마진율·메인 배송(로켓) 점유율·
 *      급등 키워드**를 판다. 그중 우리가 지금 가진 데이터로 계산 가능한 두 축을 더했다 —
 *      ① 시장 상위 상품 리뷰 중앙값(처음엔 진입 장벽 감점으로 넣었으나 2026-10-01 백테스트로 판매 흔적 가점으로 뒤집었다 — salesProofScore)
 *      ② 가격대(시세 중앙값 — 3천원짜리는 수수료·배송비를 먹고 남지 않는다).
 *      상품수·로켓 비율은 확보 경로가 없어(네이버 쇼핑 검색 API 부재 · 쿠팡 403) 여전히 null 이다.
 *
 * 🔴 등급은 **탈락이 아니라 탐색 순서**다(analyze 스킬 적용 경계).
 *    판매 성과 표본이 없는 상태에서 "C=제외"는 무효다 — 키워드·카테고리는 순위만 매기고,
 *    실제 탈락은 실물이 확정된 **상품 단계에서만** 일어난다.
 *
 * 🔴 등급 컷오프는 절대 임계가 아니라 **분포 백분위**다. 상품수·가격은 매일 바뀌어서
 *    고정 임계는 같은 키워드의 판정을 날마다 뒤집는다. 대신 백분위가 "나쁜 모집단의 1등"을
 *    A 로 올리는 것을 막기 위해 절대 하한 게이트를 병행한다.
 */

import keywordGradePolicy from "../ui/src/lib/api/contract/keywordPolicy.json" with { type: "json" };
import { DEFAULT_CATEGORY_FEE, PAYMENT_FEE_RATE, VAT_RATE } from "./margin.ts";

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

/** Node·Rust가 같은 자료를 읽는다. Rust는 빌드에 포함하므로 운영 중 파일 I/O가 없다. */
export const DEFAULT_CUTOFFS: GradeCutoffs = keywordGradePolicy.percentileCutoffs;

/**
 * 같은 모집단 안에서의 상대 등급. 모집단이 바뀌어도 각 등급의 **양**이 일정하게 유지된다.
 * 표본이 20 미만이면 분포를 신뢰할 수 없어 등급을 만들지 않는다(전부 null).
 */
export function gradeByPercentile(
  scores: number[],
  cutoffs: GradeCutoffs = DEFAULT_CUTOFFS,
): (score: number) => Grade | null {
  const sorted = [...scores].filter((s) => Number.isFinite(s)).sort((a, b) => b - a);
  if (sorted.length < keywordGradePolicy.minimumPopulation) return () => null;
  const at = (ratio: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
  const [ta, tb, tc] = [at(cutoffs.a), at(cutoffs.b), at(cutoffs.c)];
  return (score) => (score >= ta ? "A" : score >= tb ? "B" : score >= tc ? "C" : "D");
}

/**
 * 참조 컷오프 — 단건 조회처럼 **모집단이 없을 때만** 쓴다.
 * 가정값이 아니라 실측이다: 2026-09-01 스냅샷의 월검색 500+ 키워드를 이 산식으로 채점해
 * 얻은 백분위. 산식이 바뀌면 이 값도 다시 뽑아야 한다 — 안 하면 단건 조회의 등급만 조용히
 * 어긋난다.
 *   2026-09-02 재측정(서비스·정보탐색 규칙 게이트 도입 후, 유효 4,816건):
 *     상위 10% ≥ 79 · 30% ≥ 66 · 60% ≥ 53 · 중앙 57
 *   2026-09-05 재측정(진입장벽·가격대 성분 추가 후, 같은 2026-09-01 스냅샷 유효 4,734건 — 분류 갱신으로 차단이 늘었다):
 *     상위 10% ≥ 81 · 30% ≥ 66 · 60% ≥ 53 · 중앙 57 → a 만 79→81.
 *   🔴 이 값은 **입찰가 축이 있는 모집단** 기준이다. 입찰가가 없는 스냅샷(2026-09-05·08-29)은 미확인 축이
 *      분모에서 빠져 같은 산식으로도 10% ≥ 91 · 30% ≥ 74 가 나온다 — 단건 참조 등급은 입찰가가 있을 때만 믿을 수 있다.
 *   2026-09-26 추천 신호 성분(판매 속도·가격 여유·경쟁 과열·공급 안정성 + 유행의 검색 가속도·계절성) 추가 뒤 — **값 유지**:
 *     ① 신호는 추천 풀 키워드만 계산하고, 신호 행이 없는 키워드(이 값을 쓰는 단건·풀 밖 조회 대부분)는 신호 성분이 성분 목록에 없다
 *        (KeywordGradeInput.signals) → 산식이 2026-09-05 측정 때와 같다.
 *     ② 풀 키워드 영향 실측(실 DB 읽기 전용, 2026-09-25 채점 스냅샷 추천 풀 719개 — 신호 재료: 판매 속도 9 · 가격 여유 16 · 경쟁 과열 16 ·
 *        공급 안정성 93 · 검색 가속도 458): 풀 안 백분위 컷이 신호 없이 10% 98 · 30% 97 · 60% 91 → 신호 포함 97 · 94 · 89(점수가 바뀐 키워드 450개).
 *        풀은 걸러진 모집단이라 이 컷 자체를 참조값으로 쓰지 않는다(풀이 20건 이상이면 gradeByPercentile 이 쓰인다).
 *     재료가 쌓이면(판매 속도·가격 여유 재료가 풀 대부분에 생기면) 같은 방식으로 다시 잰다.
 *   2026-10-01 재설계(판매 흔적 가점·수요 25→10·매입 가능성 20→10 — WEIGHTS 머리말) 뒤 같은 2026-09-01 스냅샷(입찰가 있는 유효 4,727건) 재측정:
 *     상위 10% ≥ 82 · 30% ≥ 71 · 60% ≥ 57 · 중앙 61 → a 81→82 · b 66→71 · c 53→57.
 * 모집단이 있으면 언제나 gradeByPercentile 이 우선이다.
 */
export const REFERENCE_CUTOFFS = keywordGradePolicy.referenceCutoffs;

export function gradeByReference(score: number): Grade {
  return score >= REFERENCE_CUTOFFS.a
    ? "A"
    : score >= REFERENCE_CUTOFFS.b
      ? "B"
      : score >= REFERENCE_CUTOFFS.c
        ? "C"
        : "D";
}

/** 추천 표·검색·상세는 같은 추천 풀을 모집단으로 쓴다. */
export function gradeForPool(score: number, poolScores: number[]): Grade {
  return gradeByPercentile(poolScores)(score) ?? gradeByReference(score);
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

// ─────────────────────────────────────────────────────────────────────────
// 정규화 앵커 — 임의 상수가 아니라 **실측 분포의 백분위**로 0~1 을 만든다
// ─────────────────────────────────────────────────────────────────────────

/**
 * 왜 백분위인가.
 *
 * 처음에는 로그 스케일에 추정 상수를 박았다(수요 캡 20,000 · 입찰가 최적 2,000원 ·
 * 광고 깊이 최적 4). 라이브 5,917건을 재보니 그 상수들이 실제 분포와 크게 어긋나 있었다:
 *   월 검색량   중앙 1,310  p95 13,502   → 캡 20,000 은 p95 보다 높아 대부분이 하위에 눌렸다
 *   3위 입찰가  중앙 1,000  p95  7,312   → 최적 2,000 은 p60 근처라 절반이 "너무 싸다"로 감점
 *   광고 깊이   p05 = 4                  → 최적 4 로 두어 표본의 95% 가 감점받았다
 * 백분위로 매기면 "이 키워드는 검색량 상위 12%"처럼 뜻이 분명해지고, 시장이 통째로
 * 움직여도 기준이 따라간다.
 *
 * 앵커 출처: 2026-09-01 스냅샷, 월검색 500+ 이고 입찰가를 확보한 5,917건.
 * 표본이 바뀌면 이 값도 다시 뽑아야 한다(측정 없이 손대지 말 것).
 */
export interface Anchors {
  /** 오름차순 백분위 0~1 */
  p: number[];
  /** 같은 길이의 값 — p[i] 백분위에 해당하는 실측치 */
  v: number[];
}

export const ANCHORS = {
  monthlyQc: {
    p: [0, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 1],
    v: [500, 540, 590, 780, 1_310, 2_980, 7_338, 13_502, 481_800],
  },
  bid: {
    p: [0, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 1],
    v: [70, 180, 320, 570, 1_000, 1_900, 4_254, 7_312, 83_240],
  },
  clicks: {
    p: [0, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 1],
    v: [0, 2, 3, 8, 19, 45, 110, 189, 6_434],
  },
} as const satisfies Record<string, Anchors>;

/** 값이 실측 분포에서 차지하는 위치(0~1). 앵커 사이는 선형보간한다. */
export function percentileOf(anchors: Anchors, value: number): number {
  if (!Number.isFinite(value)) return 0;
  const { p, v } = anchors;
  if (value <= v[0]) return p[0];
  if (value >= v[v.length - 1]) return p[p.length - 1];
  for (let i = 1; i < v.length; i += 1) {
    if (value <= v[i]) {
      const span = v[i] - v[i - 1];
      const ratio = span === 0 ? 0 : (value - v[i - 1]) / span;
      return clamp01(p[i - 1] + (p[i] - p[i - 1]) * ratio);
    }
  }
  return 1;
}

/** 수요 — 실측 검색량 분포에서의 위치. */
export function demandScore(monthlyQc: number): number {
  return percentileOf(ANCHORS.monthlyQc, monthlyQc);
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
 * 🔴 **변별력이 거의 없다**(실측 2026-09-02, 5,917건):
 *      깊이 8 = 46.5% · 깊이 10 = 35.2% — **82% 가 두 값에 몰려 있다**
 *      p05 가 이미 4 이고, 검색량과의 상관도 r=0.096 로 없다
 *      입찰가와는 r=0.540 으로 겹친다(같은 신호를 두 번 세면 안 된다)
 *    그래서 점수 기여를 크게 낮추고 **비상업 배제** 용도로만 쓴다.
 *    광고주가 거의 없는 하위 5%(깊이 0~3)는 "경쟁 없음"이 아니라
 *    "아무도 여기서 돈이 안 된다고 판단한 것"이라 감점한다. 그 위는 평평하다.
 */
const AD_DEPTH_FLOOR = 4;

export function adDensityScore(depth: number | null | undefined): number | null {
  if (typeof depth !== "number" || !Number.isFinite(depth) || depth < 0) return null;
  return depth >= AD_DEPTH_FLOOR ? 1 : clamp01(depth / AD_DEPTH_FLOOR);
}

/**
 * 판매 흔적(시장) — 시장 상위 상품들의 **리뷰 수 중앙값**이 실측 분포에서 차지하는 위치. 리뷰는 산 사람만 남긴다 —
 * 리뷰가 쌓인 시장은 실제로 팔리는 시장이다.
 *
 * 🔴 예전에는 같은 값을 "진입 장벽"으로 읽어 **감점**했다(리뷰 많음 = 신규 셀러 자리 없음). 백테스트(2026-10-01, 읽기 전용)에서
 *    그 방향이 판매와 정반대였다 — 정답 = 그 뒤 네이버 상위 상품의 주당 리뷰 증가:
 *      · 09-27→30 추천 풀 359개: 리뷰 중앙값과 판매 증가의 순위상관 +0.73 · 리뷰 100건 이하 상품만 봐도 +0.26(p 0.02)
 *      · 09-08→30(22일) 풀 밖 38개: +0.78
 *    즉 리뷰가 쌓인 시장일수록 신규·소규모 상품도 더 팔렸다. 그래서 가점으로 뒤집는다.
 *    독점(상위 3개가 리뷰를 쓸어가는지)은 따로 "경쟁 과열" 신호(lib/keywordSignals.ts)가 본다.
 * null 은 모름이다 — 다나와 표본은 리뷰를 안 주므로 네이버 공급자로 수집된 키워드에만 값이 있다.
 */
export const SALES_PROOF_ANCHORS: Anchors = {
  // 실측 2026-10-01 실 DB(읽기 전용) 네이버 공급자 최신 표본 603개 키워드의 상위 상품 리뷰 중앙값
  p: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1],
  v: [0, 227, 630, 1_461, 3_351, 6_304, 39_348],
};

export function salesProofScore(reviewMedian: number | null | undefined): number | null {
  if (typeof reviewMedian !== "number" || !Number.isFinite(reviewMedian) || reviewMedian < 0) return null;
  return percentileOf(SALES_PROOF_ANCHORS, reviewMedian);
}

/**
 * 가격대 — 시세 중앙값이 **위탁 셀러가 남길 수 있는 자리**에 있는가.
 *
 * 🔴 [가정] 실측 분포가 아니라 사업 판단이다(§3-G): 판매수수료·수수료 부가세 + 배송비 3,000원 안팎이면
 *    3천원 미만은 팔수록 손해고, 1만~6만원이 위탁 소량 판매의 통상 구간이며, 30만원을 넘으면
 *    반품·자본 부담이 마진을 넘는다. 가중치를 낮게(8) 둔 이유가 이것이다 — 성과 표본이 쌓이면 재측정한다.
 */
export const PRICE_LEVEL = { floor: 3_000, sweetLow: 10_000, sweetHigh: 60_000, ceiling: 300_000 } as const;

export function priceLevelScore(median: number | null | undefined): number | null {
  if (typeof median !== "number" || !Number.isFinite(median) || median <= 0) return null;
  const { floor, sweetLow, sweetHigh, ceiling } = PRICE_LEVEL;
  if (median < floor) return 0;
  if (median < sweetLow) return clamp01((median - floor) / (sweetLow - floor));
  if (median <= sweetHigh) return 1;
  if (median <= ceiling) return clamp01(1 - (0.7 * (median - sweetHigh)) / (ceiling - sweetHigh));
  return 0.2;
}

/**
 * 입찰가 — 실측 분포에서의 위치. **단조 증가**다.
 *
 * 처음에는 역U자(최적 2,000원)로 두었다. 근거가 "너무 비싸면 대형 셀러 각축"이었는데,
 * 그건 **광고를 집행할 때** 이야기다. 이 앱의 사용자는 광고를 하지 않으므로 입찰가는
 * 비용이 아니라 **그 키워드에서 돈이 도는 정도의 증언**으로만 읽힌다 —
 * 광고주가 클릭당 7,000원을 낸다면 그만큼 남는다는 뜻이다.
 * 오가닉 경쟁과 광고 경쟁은 다른 축이고, 과열 페널티는 성과 라벨이 쌓여
 * 실제로 불리하다는 것이 확인된 뒤에 넣는다(지금 넣으면 근거 없는 감점이다).
 *
 * 실측 근거: 같은 표본에서 깊이는 1.3배 폭인데 입찰가는 33배였다
 * (턱관절병원 15,930원 vs 강아지치즈 480원). 검색량과 독립이다(r=0.109).
 */
export function bidHeatScore(bid: number | null | undefined): number | null {
  if (typeof bid !== "number" || !Number.isFinite(bid) || bid <= 0) return null;
  return percentileOf(ANCHORS.bid, bid);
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
  /** 관측일·신선도 판정. 오래된 공급 개수를 제외한 사유도 함께 남긴다. */
  supplyNote?: string | null;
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
  /** 시장 상위 상품 리뷰 수 중앙값(lib/marketStats.ts). null = 모름 */
  reviewMedian?: number | null;
  /** 시세 중앙값(market_price). null = 모름 */
  marketMedianPrice?: number | null;
  marketPriceNote?: string;
  marketReviewNote?: string;
  /**
   * 수집 끝에 굳힌 추천 신호(lib/keywordSignals.ts → keyword_signal). 채점(scoreKeywordSnapshot)·검색 행(keywordLookup)이 넘긴다.
   * 🔴 두 가지 "없음"을 가른다(규칙은 여기 한 곳 — gradeKeyword):
   *   null·생략 = **계산 대상 아님**(신호 행이 아예 없는 키워드 — 추천 풀 밖 검색 행·단건 조회). 신호 성분 4개(판매 속도·가격 여유·
   *     경쟁 과열·공급 안정성)를 성분 목록에 넣지 않는다 → 근거 비율 분모에서 빠진다(안 잰 것을 "근거 부족"으로 깎지 않는다).
   *   값이 있는데 score null = **계산했으나 재료 없음·실패** — 그 성분은 미확인으로 분모에 남는다(점수에는 안 든다, 0 으로 세지 않는다).
   */
  signals?: GradeSignals | null;
}

/** 신호 한 칸 — score 0~1(1 = 유리), evidence = 사람이 읽는 근거 문장 */
export interface SignalInput {
  score: number | null;
  evidence: string;
}

export type GradeSignals = Partial<
  Record<"searchMomentum" | "seasonality" | "salesVelocity" | "priceRoom" | "supplyStability" | "overheat", SignalInput>
>;

/**
 * 유행(trend) 성분 — 데이터랩 12개월 배율(trendRatio, 직접 검색 조회만 받는다)이 있으면 그것,
 * 없으면 수집 신호의 검색 가속도(searchMomentum)와 계절성(seasonality) 중 확인된 것의 평균.
 * 계절성이 "매년 반복 아님"이면 0.5(중립)라 가속도만 있을 때보다 한쪽으로 쏠리지 않는다 — 계절 보정은 "다가오는 달이 작년에 강했나"로만 든다.
 */
function trendPart(input: KeywordGradeInput): { value: number | null; raw: string; source: string; formula: string } {
  if (input.trendRatio != null) {
    const value = trendScore(input.trendRatio);
    return {
      value,
      raw: value == null ? "추이 미확인" : `최근 2개월이 이전 6개월의 ${input.trendRatio.toFixed(2)}배`,
      source: "네이버 데이터랩 검색어 트렌드",
      formula: "(log₂(배율) + 1) ÷ 2",
    };
  }
  const parts = [input.signals?.searchMomentum, input.signals?.seasonality].filter(
    (s): s is SignalInput & { score: number } => s != null && typeof s.score === "number" && Number.isFinite(s.score),
  );
  return {
    value: parts.length ? parts.reduce((sum, s) => sum + s.score, 0) / parts.length : null,
    raw: parts.length ? parts.map((s) => s.evidence).join(" · ") : "추이 미확인",
    source: "검색광고 월검색 스냅샷 비교(keyword_daily) + 데이터랩 24개월 월별 추이(keyword_trend_monthly)",
    formula: "검색 가속도 점수(28일 전 대비 배율 → (log₂+1)÷2)와 계절성 점수(작년 다음 두 달 ÷ 연평균 → 같은 식, 매년 반복 아니면 0.5) 중 확인된 것의 평균",
  };
}

/** 신호 성분 한 칸 — 값은 신호 score 그대로, 없으면 미확인 */
function signalPart(signal: SignalInput | undefined, missing: string): { value: number | null; raw: string } {
  const value = signal && typeof signal.score === "number" && Number.isFinite(signal.score) ? clamp01(signal.score) : null;
  return { value, raw: value == null ? (signal?.evidence ? `미확인 — ${signal.evidence}` : missing) : signal!.evidence };
}

/**
 * 신호 성분 가중치 — 🔴 [가정] prior 다. 판매 성과 표본이 0건이라(ops_order_line 0행, 2026-09-26) 실측으로 맞출 수 없다 —
 * **5단계에서 판매 결과(주문·반품)로 조정 예정**. 정한 근거:
 *   판매 속도 10 — 실제로 팔린 증거(리뷰 증가)라 검색·광고 대리지표보다 직접적이다. 다만 표본이 상위 ~10개 상품뿐이라 입찰가(25)·수요(25)보다 낮게.
 *   가격 여유 8  — 가격대(8)와 같은 무게. 가격대는 "시세가 남는 자리인가", 여유는 "도매가로 사서 판매 흔적 가격에 팔면 남는가"다.
 *   경쟁 과열 4 · 공급 안정성 4 — 판매 흔적(20)·매입 가능성(10)과 일부 겹치는 보조 축이라 작게(같은 신호를 두 번 세지 않게).
 * 🔴 성분이 늘면 근거 비율(coverage)의 분모가 커진다 — 신호를 계산한(추천 풀) 키워드 중 재료가 아직 없는 것은 근거 비율이 내려간다
 *    (재료가 쌓이면 회복된다). 신호를 계산하지 않은 키워드(signals null)는 이 성분이 아예 없다(KeywordGradeInput.signals).
 */
export const SIGNAL_WEIGHTS = { salesVelocity: 20, priceRoom: 8, overheat: 4, supplyStability: 4 } as const;

/**
 * 키워드 성분 가중치 — 2026-10-01 재설계(대표님 승인 "추천 점수 재설계 진행").
 *
 * 근거 = 백테스트(읽기 전용 · 정답: 그 뒤 네이버 상위 상품 주당 리뷰 증가 · 순위상관):
 *                    09-27→30 풀 359개   09-08→30 풀 밖 38개
 *   예전 점수(저장)       +0.03(무작위)          —
 *   수요(월 검색량)       −0.02               −0.07      → 25 에서 10 으로. 판매를 못 맞혔다(수요 하한 역할만)
 *   광고 클릭단가         +0.29(n 76)         +0.43      → 25 유지. 돈이 도는 곳이라는 증언이 실제로 맞았다
 *   시장 리뷰 누적        +0.73               +0.78      → 판매 흔적 20(예전 진입 장벽 10 은 감점이었다 — 방향이 반대)
 *   도매 매물 수          +0.06               +0.11      → 20 에서 10 으로. 살 수 있는가의 조건이지 팔리는가의 증거가 아니다
 *   가격대               +0.13               +0.16      → 8 유지
 *   판매 속도 신호(리뷰 증가 자체)는 정답과 같은 종류의 직접 증거라 신호 가중치 10 → 20.
 * 🔴 창이 짧다(풀 표본은 3일) — 판매 흔적 표본이 2~4주 쌓이면 같은 백테스트로 다시 잰다(측정 없이 손대지 말 것).
 */
export const WEIGHTS = {
  adDensity: 5,
  bidHeat: 25,
  competition: 10,
  demand: 10,
  sourceability: 10,
  commercial: 10,
  trend: 5,
  salesProof: 20,
  priceLevel: 8,
} as const;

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

/**
 * 상품이 아니라 **누가 해주는 일**을 찾는 검색어. 접미사가 결정적이라 LLM 없이 판정한다.
 *
 * LLM 만 믿으면 흔들린다 — 실측(2026-09-02) 에서 "티셔츠주문제작"이 cat1=의류·
 * sourcing_fit=1 로 상품 판정을 받아 A등급 93점 상위에 올라왔다("티셔츠"라는 상품 명사에
 * 끌린 것이다). "사원증제작"·"단체티주문제작"·"거북이분양"도 같았다.
 * 규칙은 흔들리지 않으므로 LLM 앞에 세운다.
 */
export const SERVICE_SUFFIX =
  /(제작|인쇄|시공|수리|출장|대행|견적|학원|자격증|과외|강의|병원|의원|치과|시술|성형|교정|치료|보험|대출|채용|알바|구인|분양|임대|여행|숙소|펜션|호텔|맛집|대여|렌탈|렌트|설치|교체|공사|청소|수선|철거|세탁|이사|배송|납품|예약|상담|촬영|편집|번역|레슨|클래스|교실|체험|창업|가맹|모집|점검|검사|시험|디자인|교육|(?<!메모)리폼)$/;
// 🔴 넣지 않은 것들 — 접미사가 상품과 겹친다(실측 2026-09-02, 전체 383,804개 스캔):
//    연장 → 물호스연장·수도꼭지연장·가스배관연장이 진짜 부품이다(속눈썹연장만 서비스)
//    케어 → LG퓨리케어·각질케어·구강케어가 상품이다
//    보관 → 사료보관·계란보관은 보관용기를 찾는 말이라 상품 의도다
//    실   → 치실이 상품이다
//    이런 것은 규칙이 아니라 LLM sourcing_fit 판정에 맡긴다. 과차단 비용이 더 크다.

/**
 * 상품이 아니라 **어디로 가는지**를 찾는 검색어. 서비스와 부적합 사유가 달라 따로 둔다.
 *
 * 실측(2026-09-02) 에서 코엑스전시회 37,740회·곤충박물관 23,720회처럼 검색량이 큰 장소
 * 검색어가 규칙에 안 걸려 LLM 판정에만 의존했고, LLM 은 흔들린다(§ SERVICE_SUFFIX 주석).
 */
export const PLACE_SUFFIX =
  /(매장|센터|판매점|백화점|아울렛|대리점|공장|농장|캠핑장|주차장|박물관|전시회|축제|샵)$/;

/**
 * 상품을 찾긴 하지만 **그 말로 상품을 등록하지는 않는** 검색어.
 * "올리브유추천"으로 검색하는 사람은 올리브유를 사려는 사람이지만, 상품명에 "추천"을
 * 넣어 팔지는 않는다. 서비스와는 부적합 사유가 다르므로 따로 표기한다.
 */
export const RESEARCH_SUFFIX = /(추천|후기|비용|가격|요금|방법|뜻|디시|나무위키|순위|비교)$/;

export function keywordShape(keyword: string): "service" | "place" | "research" | null {
  const trimmed = keyword.trim();
  if (SERVICE_SUFFIX.test(trimmed)) return "service";
  if (PLACE_SUFFIX.test(trimmed)) return "place";
  if (RESEARCH_SUFFIX.test(trimmed)) return "research";
  return null;
}

export function gradeKeyword(input: KeywordGradeInput): Scored {
  const shape = keywordShape(input.keyword);
  const blocked =
    input.adult === true
      ? "성인 검색어 — 취급 대상이 아닙니다"
      : shape === "service"
        ? "서비스·용역 검색어 — 상품이 아니라 누가 해주는 일을 찾는 말입니다"
        : shape === "place"
          ? "장소 검색어 — 상품이 아니라 어디로 갈지를 찾는 말입니다"
          : shape === "research"
            ? "정보 탐색형 검색어 — 상품을 찾지만 이 말로 상품을 등록하지는 않습니다"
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
  const trend = trendPart(input);
  // 신호를 계산한 키워드만 신호 성분을 둔다 — 계산 대상이 아니었으면(signals null) 분모에서 뺀다(KeywordGradeInput.signals 머리말)
  const computed = input.signals ?? null;
  const signalComponents: Component[] = computed
    ? (() => {
        const velocity = signalPart(computed.salesVelocity, "판매 속도 미확인 — 이 스냅샷 신호에 없음(같은 상품 리뷰 증가)");
        const room = signalPart(computed.priceRoom, "가격 여유 미확인 — 이 스냅샷 신호에 없음(판매 흔적 가격 − 최소마진가)");
        const heat = signalPart(computed.overheat, "경쟁 과열 미확인 — 이 스냅샷 신호에 없음(리뷰 독점도·새 상품 비율)");
        const stability = signalPart(computed.supplyStability, "공급 안정성 미확인 — 이 스냅샷 신호에 없음(도매 매물·원가 변화)");
        return [
          {
            key: "salesVelocity",
            label: "판매 속도",
            value: velocity.value,
            weight: SIGNAL_WEIGHTS.salesVelocity,
            raw: velocity.raw,
            source: "시장 표본의 같은 상품(nvMid) 리뷰 수 변화(market_item.review_count)",
            formula: "상위 상품 주당 리뷰 증가 중앙값의 실측 분포 백분위(lib/keywordSignals.ts VELOCITY_ANCHORS)",
          },
          {
            key: "priceRoom",
            label: "가격 여유",
            value: room.value,
            weight: SIGNAL_WEIGHTS.priceRoom,
            raw: room.raw,
            source: "판매 흔적(리뷰 1건 이상) 시장 가격 중앙값 − 위탁 최소마진가(도매 목록 중앙가 + 셀러 부담 배송비)",
            formula: "[가정] 여유율 0% 이하 0 · 30% 이상 1 · 사이는 선형",
          },
          {
            key: "overheat",
            label: "경쟁 과열",
            value: heat.value,
            weight: SIGNAL_WEIGHTS.overheat,
            raw: heat.raw,
            source: "시장 표본 상위 3개 상품 리뷰 점유율 + 최근 28일 새로 나타난 상품 비율",
            formula: "1 − (두 비율의 실측 분포 백분위 평균) — 과열이 낮을수록 1",
          },
          {
            key: "supplyStability",
            label: "공급 안정성",
            value: stability.value,
            weight: SIGNAL_WEIGHTS.supplyStability,
            raw: stability.raw,
            source: "도매매 매물 수·원가 중앙값의 최근 28일 변화(supply_daily)",
            formula: "[가정] 1 − max(매물 감소율 ÷ 50%, 원가 상승률 ÷ 20%)",
          },
        ];
      })()
    : [];

  // 이슈어는 제외하지 않고 상업성 성분을 깎는다 — "말복"처럼 검색은 많지만 팔 상품이 없는 것.
  const issue = typeof input.newsShare === "number" && input.newsShare > NEWS_SHARE_LIMIT;
  const commercial = clicks == null ? null : issue ? 0 : clicks > 0 ? 1 : 0;

  return combine(
    [
      {
        key: "adDensity",
        label: "광고 유입",
        value: adDensityScore(input.adDepth),
        weight: WEIGHTS.adDensity,
        raw:
          input.adDepth == null
            ? "광고 깊이 미수집"
            : input.adDepth === 0
              ? "광고주 0 — 경쟁 없음이자 수익성 미확인"
              : `파워링크 깊이 ${input.adDepth}`,
        source: "네이버 검색광고 plAvgDepth",
        formula: "깊이 ≥ 4 이면 1 · 미만이면 깊이 ÷ 4 (하위 5%만 감점)",
      },
      {
        key: "bidHeat",
        // 🔴 "수익성"이라 부르면 상품 마진으로 읽힌다(대표님 오독 2026-09-02:
        //    "종합비타민 8,030원 — 종류가 많은데 가격이 벌써 나오는 게 말이 되냐").
        //    이 값은 광고 클릭 1회 단가이지 상품 가격이 아니다. 라벨에 단위를 박는다.
        label: "광고 클릭단가",
        value: bidHeatScore(input.bid),
        weight: WEIGHTS.bidHeat,
        raw:
          input.bid == null
            ? "입찰가 미확인"
            : `클릭 1회당 ${input.bid.toLocaleString()}원 — 광고주가 이만큼 내고 데려간다 (상품 가격 아님)`,
        source: "네이버 검색광고 순위별 예상 입찰가",
        formula: "실측 분포 백분위 (중앙 1,000원 · p95 7,312원 · 2026-09-01 5,917건)",
      },
      {
        key: "competition",
        label: "경쟁강도",
        value: productSignal,
        weight: WEIGHTS.competition,
        raw:
          product == null
            ? "등록 상품수 미확인 — 현재 채점 입력에 값이 없습니다"
            : `${product.toLocaleString()}개 ÷ 월 ${input.monthlyQc.toLocaleString()}회 = ${(product / Math.max(1, input.monthlyQc)).toFixed(2)}`,
        source: "네이버 등록 상품수 ÷ 검색광고 월 검색량",
        formula: "평균(경쟁강도: 1 − (log₁₀(상품수÷검색량) + 1) ÷ 3, 상품밀도: 1 − (log₁₀(max(100, 상품수)) − 2) ÷ 3), 각 값은 0~1로 제한",
      },
      {
        key: "demand",
        label: "수요",
        value: demandScore(input.monthlyQc),
        weight: WEIGHTS.demand,
        raw: `월 ${input.monthlyQc.toLocaleString()}회`,
        source: "네이버 검색광고 키워드도구",
        formula: "실측 분포 백분위 (중앙 1,310회 · p95 13,502회 · 2026-09-01 5,917건)",
      },
      {
        key: "sourceability",
        label: "매입 가능성",
        value: supply,
        weight: WEIGHTS.sourceability,
        raw: input.supplyNote ?? (input.supplyCount == null ? "도매 조회 안 함" : `도매 매물 ${input.supplyCount.toLocaleString()}건`),
        source: "도매꾹 getItemList totalCount",
        formula: "log₁₀(매물수) ÷ log₁₀(50)",
      },
      {
        key: "commercial",
        label: "상업성",
        value: commercial,
        weight: WEIGHTS.commercial,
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
        value: trend.value,
        weight: WEIGHTS.trend,
        raw: trend.raw,
        source: trend.source,
        formula: trend.formula,
      },
      ...signalComponents,
      {
        key: "salesProof",
        label: "판매 흔적",
        value: salesProofScore(input.reviewMedian),
        weight: WEIGHTS.salesProof,
        raw:
          (input.reviewMedian == null
            ? "상위 상품 리뷰 미수집 — 네이버 공급자 표본이 있어야 잡힙니다"
            : `상위 상품 리뷰 중앙 ${Math.round(input.reviewMedian).toLocaleString()}건 — 실제로 사 간 사람이 남긴 수`) + (input.marketReviewNote ? ` · ${input.marketReviewNote}` : ""),
        source: "시장 표본 리뷰 수(market_item.review_count)",
        formula: "실측 분포 백분위 (중앙 1,461건 · p90 6,304건 · 2026-10-01 603개 키워드)",
      },
      {
        key: "priceLevel",
        label: "가격대",
        value: priceLevelScore(input.marketMedianPrice),
        weight: WEIGHTS.priceLevel,
        raw:
          (input.marketMedianPrice == null
            ? "시세 미수집"
            : `시세 중앙 ${Math.round(input.marketMedianPrice).toLocaleString()}원`) + (input.marketPriceNote ? ` · ${input.marketPriceNote}` : ""),
        source: "시세 중앙값(market_price)",
        formula: "[가정] 3천원 미만 0 · 1만~6만원 1 · 30만원 초과 0.2 — 수수료·배송비를 먹고 남는 자리",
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
  /**
   * 공급사 재고 수량(도매꾹 상세). **null = 모름** — 목록 단계는 상세를 안 열었다.
   * 🔴 모르는 것을 0 으로 넣지 않는다. 0 은 "품절"이라는 사실이고 등록 게이트가 된다.
   */
  inventory: number | null;
  /** 반품배송비(원, 도매꾹 상세). null = 모름(목록 단계). */
  returnShippingFee: number | null;
  /** 시장 판매가 분포에서 내 진입가의 백분위(0=최저가, 1=최고가) */
  pricePosition: number | null;
  /** 등록을 막는 사유. 있으면 하드 게이트 */
  registrationBlockers: string[];
  /** 사업 조건 — 이 아래로는 팔지 않는다 */
  minMarginRate: number;
}

/**
 * 공급사 재고 0 — 주문이 들어와도 보낼 물건이 없다. 위탁의 최대 사고(품절 취소)라 등록 게이트다.
 * 상세의 listing.blockers(lib/productResolve.ts)도 이 문구를 쓴다 — 두 곳이 다른 말을 하지 않게.
 */
export const OUT_OF_STOCK_BLOCKER = "공급사 재고 0 — 품절";

/**
 * [가정] 이 수량 이상이면 재고 충분도 1점. 근거 실측은 없다 —
 * 상세의 품절 위험(stockRisk) '낮음' 경계와 같은 값을 써서 두 판정이 어긋나지 않게 한다.
 */
export const STOCK_AMPLE_UNITS = 200;

/**
 * [가정] 판매 1건당 반품 확률. 실측 반품률이 없어 가정값이다.
 * 반품 부담 = 이 확률로 반품이 났을 때 개당 이익 중 반품배송비로 사라지는 몫.
 */
export const ASSUMED_RETURN_RATE = 0.1;

/** 채점·하한이 같은 게이트를 보게 — 호출부가 넘긴 사유 + 재고 0. */
function productBlockers(input: ProductGradeInput): string[] {
  const outOfStock = input.inventory != null && input.inventory <= 0;
  return outOfStock && !input.registrationBlockers.includes(OUT_OF_STOCK_BLOCKER)
    ? [...input.registrationBlockers, OUT_OF_STOCK_BLOCKER]
    : input.registrationBlockers;
}

export function gradeProduct(input: ProductGradeInput): Scored {
  const blockers = productBlockers(input);
  const blocked = blockers.length ? `등록 불가 — ${blockers.join(" · ")}` : null;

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
  // 🔴 재고·반품은 상세에서만 안다. 목록 단계(null)는 0 으로 세지 않고 평균에서 뺀다 —
  //    넣으면 안 본 것이 나쁜 것으로 둔갑한다(combine 과 같은 규칙).
  const suppliers = clamp01(input.supplierCount / 3);
  const moqEase = input.moq == null ? null : input.moq <= 1 ? 1 : clamp01(1 - Math.log10(input.moq) / 2);
  // 재고 충분도 [가정] — 1개 = 0 · STOCK_AMPLE_UNITS 이상 = 1, 그 사이는 로그.
  const stock =
    input.inventory == null
      ? null
      : input.inventory <= 0
        ? 0
        : clamp01(Math.log10(input.inventory) / Math.log10(STOCK_AMPLE_UNITS));
  // 반품 부담 [가정] — 반품 1건이 개당 순이익 몇 건을 지우나(반품배송비 ÷ 개당 순이익)를
  // 가정 반품률로 기대값 환산해, 이익 중 남는 몫을 점수로 둔다.
  const unitProfit = input.marginAmount;
  const returnWipes =
    input.returnShippingFee == null || unitProfit == null || unitProfit <= 0
      ? null
      : input.returnShippingFee / unitProfit;
  const returnBurden =
    input.returnShippingFee == null
      ? null
      : input.returnShippingFee <= 0
        ? 1
        : unitProfit == null
          ? null
          : unitProfit <= 0
            ? 0
            : clamp01(1 - ASSUMED_RETURN_RATE * (returnWipes ?? 0));
  const stabilityParts = [suppliers, moqEase, stock, returnBurden].filter((v): v is number => v != null);
  const stability = stabilityParts.reduce((sum, v) => sum + v, 0) / stabilityParts.length;
  const stabilityRaw = [
    `공급처 ${input.supplierCount}곳`,
    input.moq != null ? `최소주문 ${input.moq.toLocaleString()}개` : null,
    input.inventory == null ? "재고 미확인" : `재고 ${input.inventory.toLocaleString()}개`,
    input.returnShippingFee == null
      ? "반품비 미확인"
      : input.returnShippingFee <= 0
        ? "반품배송비 0원"
        : returnWipes != null
          ? `반품 1건 = 이익 ${returnWipes.toFixed(1)}건`
          : unitProfit != null && unitProfit <= 0
            ? `반품배송비 ${Math.round(input.returnShippingFee).toLocaleString()}원 — 개당 이익이 없어 메울 수 없음`
            : `반품배송비 ${Math.round(input.returnShippingFee).toLocaleString()}원 — 개당 이익 미확인`,
  ].filter((part): part is string => part != null);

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
        source: `판매가 − 매입가 − 배송비 − 수수료(기본 실효 ${((DEFAULT_CATEGORY_FEE + PAYMENT_FEE_RATE) * (1 + VAT_RATE) * 100).toFixed(2)}%, SKU 요율 우선)`,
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
        raw: stabilityRaw.join(" · "),
        source: "도매꾹·도매매·해외 매입 후보 + 도매꾹 상세(재고·반품배송비)",
        formula:
          `min(공급처수÷3, 1) · MOQ 용이도 · 재고 충분도 · 반품 부담 중 확인된 것의 평균 — ` +
          `[가정] 재고 충분도 = log₁₀(재고) ÷ log₁₀(${STOCK_AMPLE_UNITS}) (${STOCK_AMPLE_UNITS}개↑ = 1, 0개 = 등록 불가) · ` +
          `[가정] 반품 부담 = 1 − 반품률 ${(ASSUMED_RETURN_RATE * 100).toFixed(0)}% × (반품배송비 ÷ 개당 순이익)`,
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
  const blockers = productBlockers(input);
  return [
    {
      ok: blockers.length === 0,
      reason: `등록 불가: ${blockers.join(" · ")}`,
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
