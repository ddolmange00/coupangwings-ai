import type { DatabaseSync } from "node:sqlite";
import { keywordLineageSql } from "./db.ts";
import { readMarketStats } from "./marketStats.ts";
import { supplyCountEvidence } from "./keywordSignals.ts";
import type { ScoreComponent } from "./sourcingRun.ts";
import {
  DEFAULT_CUTOFFS,
  GRADE_ACTION,
  gradeByPercentile,
  gradeByReference,
  gradeKeyword,
  type Grade,
  type Scored,
} from "./grade.ts";

/**
 * 키워드 결과의 **단일 계약**.
 *
 * 직접 검색·분야 드릴다운·스냅샷 목록은 지금 각자 다른 API 를 불러 서로 다른 모양을 만든다
 * (실사 2026-09-02: 키워드 화면 4개가 keyword-preview / keyword-bids / datalab-rank /
 * keyword-products 를 제각각 사용). 화면부터 통일하면 데이터가 안 맞아 다시 갈라지므로,
 * **무엇을 담는지**를 먼저 못 박고 공급을 한 곳으로 모은다.
 *
 * 🔴 어떤 경로로 왔든 이 모양이다. 화면은 출처를 알 필요가 없다.
 */

export interface KeywordEvidence {
  monthlyQc: number | null;
  pcQc: number | null;
  mobileQc: number | null;
  /** 파워링크 광고 깊이 0~10 */
  adDepth: number | null;
  monthlyClicks: number | null;
  compIdx: string | null;
  bid1: number | null;
  bid3: number | null;
  /** 도매 매물 수 */
  supplyCount: number | null;
  /** 마지막 원천 관측. 오래된 0의 제외 게이트를 유지하며 현재 점수/표시와 구분한다. */
  supplyObservedCount?: number | null;
  supplyAsOf?: string | null;
  supplyNote?: string | null;
  /** 네이버 등록 상품수 — 확보 경로가 아직 없어 대개 null */
  productCount: number | null;
  trendRatio: number | null;
  /**
   * 12개월 검색 추이. ratio 는 데이터랩 상대 지수(요청 단위 정규화)라 키워드끼리 비교할 수
   * 없다. estimatedQc 는 그 지수를 **현재 절대 검색량으로 되돌린 추정치**라 비교가 된다.
   */
  trendSeries: { period: string; ratio: number; estimatedQc: number | null }[] | null;
  newsShare: number | null;
  adult: boolean | null;
  sourcingFit: boolean | null;
  /** 시장 상위 상품 리뷰 중앙값 — 판매 흔적 축(lib/marketStats.ts). null = 모름 */
  reviewMedian: number | null;
  /** 시세 중앙값 — 가격대 축. null = 모름 */
  marketMedianPrice: number | null;
  marketPriceNote?: string;
  marketReviewNote?: string;
}

export const EMPTY_EVIDENCE: KeywordEvidence = {
  monthlyQc: null,
  pcQc: null,
  mobileQc: null,
  adDepth: null,
  monthlyClicks: null,
  compIdx: null,
  bid1: null,
  bid3: null,
  supplyCount: null,
  productCount: null,
  trendRatio: null,
  trendSeries: null,
  newsShare: null,
  adult: null,
  sourcingFit: null,
  reviewMedian: null,
  marketMedianPrice: null,
};

export interface KeywordCandidate {
  keyword: string;
  /** snapshot=수집 배치가 쌓아둔 것 · category=분야 랭킹 · live=이 자리에서 조회 */
  origin: "snapshot" | "category" | "live";
  /**
   * 분야 소속. 분야 발굴로 왔으면 확정(datalab), 그 외에는 추천·카테고리 화면과 같은 소속 기준
   * (lib/db.ts keywordLineageSql — ① 쿠팡 판정 ② 발굴 시드의 큐레이션 계보). LLM 분류는 소속에 쓰지 않는다.
   * source — coupang-predict: 쿠팡 카테고리 추천 · seed: 수집 계보 · datalab: 데이터랩 분야 랭킹(cid·rank 와 짝).
   */
  category: {
    cid: string | null;
    path: string | null;
    rank: number | null;
    source: "coupang-predict" | "seed" | "datalab";
  } | null;
  /**
   * 수집 끝 채점(keyword_score)이 이 키워드를 추천에서 뺀 이유 — 추천·카테고리 화면과 같은 "제외" 판정.
   * legal = 키워드 자체가 인증·판매금지 품목 · scope = 실제 카테고리(쿠팡 판정)가 켜진 큐레이션 밖이거나 제외 하위.
   * 그 스냅샷이 아직 채점 전이거나 채점 풀에 없는 키워드면 null.
   */
  exclusion: { kind: "legal" | "scope"; reason: string } | null;
  score: number;
  /** 모집단이 얇으면 참조 컷오프로 매긴다. 그래도 못 매기면 null */
  grade: Grade | null;
  action: string | null;
  /** 성분·가중치·원본 수치·출처·산출식 전량 — 화면이 "왜 이 등급인지"를 그대로 설명한다 */
  scored: Scored;
  evidence: KeywordEvidence;
  /** 이 값들이 확인된 시각 */
  collectedAt: string;
  /** 못 채운 항목과 이유. 조용히 비우지 않는다. */
  missing: { field: string; reason: string }[];
}

/**
 * `/api/keywords/resolve?mode=recommend` 한 줄 — 같은 KeywordCandidate 에 추천 판정
 * (lib/sourcingRun.ts recommendKeywords, screen 기준)을 붙인 것. 화면은 KeywordCandidate 로 그대로 넘길 수 있다.
 */
export interface RecommendedCandidate extends KeywordCandidate {
  /** 근거 비율이 KEYWORD_POLICY.minConfidence 이상이면 통과, 미만이면 확인 대기 */
  lane: "통과" | "확인 대기";
  /** 상위 — 쿠팡 카테고리 추천 경로의 depth1, 예측이 없으면 발굴 시드의 쿠팡 depth1(사용자 추가 시드면 null) */
  topCategory: string | null;
  /** 중위 — 같은 출처의 depth2, 쿼터 단위(사용자 추가 시드면 null) */
  midCategory: string | null;
  /** 추천 판정에 쓴 근거 비율(gradeKeyword evidence.coverage) — 저장 스냅샷만의 값, 추이 성분 제외 */
  coverage: number;
  /** 추천 순위 점수 — 수집이 끝날 때 굳힌 값(keyword_score). `score` 는 이 화면에서 다시 잰 값이다 */
  recommendScore: number;
  /** 판정 사유 한 줄 */
  reason: string;
  /** recommendScore 를 만든 성분 전량(저장 시점 값) — "왜 이 점수인지"를 화면이 그대로 펼친다 */
  scoreComponents: ScoreComponent[];
}

type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

export type ResolveInput =
  /** 사용자가 직접 친 검색어. DB 에 없으면 그 자리에서 수집한다. */
  | { mode: "search"; query: string }
  /**
   * 분야 랭킹에서 내려온 키워드들. 소속이 확정돼 있다.
   * snapshotDate 는 keyword_daily 쪽 날짜다 — 랭킹 날짜는 분야마다 달라서 여기서 정하지 않고
   * 그 분야에 실제로 저장된 최신 날짜를 쓴다(아래 latestRankSnapshot).
   */
  | { mode: "category"; cid: string; snapshotDate: string; limit?: number }
  /**
   * 최신 스냅샷의 후보 목록.
   * trends=false 면 **데이터랩 추이를 부르지 않는다** — 저장분만으로 행을 만든다(추천 화면 경로).
   * 대신 추이 축이 왜 비었는지 missing 에 남는다. 기본값은 지금까지대로 조회한다.
   */
  | { mode: "list"; snapshotDate: string; keywords?: string[]; limit?: number; trends?: boolean };

export interface ResolveDeps {
  /** 검색광고 키워드도구 — 검색량·광고 깊이·클릭의 유일한 출처 */
  keywordTool: (hints: string[]) => Promise<
    | { ok: true; data: { relKeyword: string; monthlyPcQcCnt: number | string; monthlyMobileQcCnt: number | string; compIdx?: string | null; plAvgDepth?: number | null; monthlyAvePcClkCnt?: number | string; monthlyAveMobileClkCnt?: number | string }[] }
    | { ok: false; reason: string }
  >;
  averagePositionBid: (
    keywords: string[],
    positions: number[],
  ) => Promise<{ ok: true; data: { keyword: string; position: number; bid: number | null }[] } | { ok: false; reason: string }>;
  keywordFingerprint: (keyword: string) => Promise<Result<{ newsShare: number }>>;
  isAdultKeyword: (keyword: string) => Promise<Result<boolean>>;
  searchSupply: (
    keyword: string,
  ) => Promise<{ ok: true; data: { totalCount: number } } | { ok: false; reason: string }>;
  /** 데이터랩 12개월 추이. 한 요청에 여러 키워드를 담을 수 있어 목록에서도 1회로 끝난다. */
  fetchTrends: (
    keywords: string[],
  ) => Promise<Result<{ keyword: string; ratio: number | null; series: { period: string; ratio: number }[] }[]>>;
  /**
   * 데이터랩 분야 인기검색어를 그 자리에서 크롤해 저장한다.
   * 아직 수집 배치가 돌지 않은 분야를 "수집되지 않았습니다"로 비워 두지 않기 위한 것이다.
   */
  categoryRanks: (
    cid: string,
  ) => Promise<Result<{ category: string; date: string; rows: { rank: number; keyword: string }[] }>>;
  now: () => Date;
}

const toInt = (value: unknown): number => {
  const n = Number(String(value ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const keywordKey = (value: string): string => value.replace(/\s+/g, "").toLowerCase();

export async function defaultResolveDeps(): Promise<ResolveDeps> {
  const [naver, hub, dome, datalab] = await Promise.all([
    import("./naver.ts"),
    import("./naverApiHub.ts"),
    import("./domeggook.ts"),
    import("./datalabCrawl.ts"),
  ]);
  return {
    keywordTool: naver.keywordTool as ResolveDeps["keywordTool"],
    averagePositionBid: naver.averagePositionBid as ResolveDeps["averagePositionBid"],
    keywordFingerprint: async (keyword) => {
      const r = await hub.keywordFingerprint(keyword);
      return r.ok ? { ok: true, data: { newsShare: r.data.newsShare } } : r;
    },
    isAdultKeyword: hub.isAdultKeyword,
    searchSupply: (keyword) => dome.searchSupply(keyword, "supply", 1),
    fetchTrends: async (keywords) => {
      const r = await hub.fetchSearchTrends(keywords);
      if (!r.ok) return r;
      return {
        ok: true,
        data: r.data.map((series) => {
          const buzz = hub.buzzOf(series);
          return { keyword: series.keyword, ratio: buzz.score, series: buzz.series };
        }),
      };
    },
    categoryRanks: datalab.categoryRanks,
    now: () => new Date(),
  };
}

// ─────────────────────────────────────────────────────────────────────────
// DB 읽기 — 이미 아는 것은 다시 부르지 않는다
// ─────────────────────────────────────────────────────────────────────────

interface StoredRow {
  keyword: string;
  total_qc: number | null;
  pc_qc: number | null;
  mobile_qc: number | null;
  pl_avg_depth: number | null;
  mobile_clk: number | null;
  pc_clk: number | null;
  comp_idx: string | null;
  bid1: number | null;
  bid3: number | null;
  news_share: number | null;
  adult: number | null;
  sourcing_fit: number | null;
  /** 소속 경로·출처 — lib/db.ts keywordLineageSql(쿠팡 판정 → 수집 계보). 계보가 없으면 null */
  lineage_path: string | null;
  lineage_source: "coupang-predict" | "seed" | null;
  /** 같은 스냅샷 채점(keyword_score)의 제외 판정. 채점 전·풀 밖이면 null */
  legal_blocked: number | null;
  blocked_reason: string | null;
  scope_blocked: number | null;
  scope_reason: string | null;
  /** supply_daily 최신 도매 매물 수 — 자동 선별(lib/sourcingRun.ts recommendKeywords)과 같은 읽기 */
  supply_count: number | null;
  supply_date: string | null;
  snapshot_date: string;
  /** lib/marketStats.ts 가 채운다 — 시세 중앙값·상위 상품 리뷰 중앙값 */
  market_median?: number | null;
  review_median?: number | null;
  market_price_note?: string;
  market_review_note?: string;
}

/**
 * 저장된 키워드의 분야 — 추천·카테고리 화면과 **같은 소속 기준**(대표님: "화면통일 매우 중요").
 * ① 쿠팡 카테고리 추천 경로 ② 발굴 시드의 큐레이션 계보. LLM 분류(keyword_category)는 쓰지 않는다.
 */
function storedCategory(row: StoredRow): KeywordCandidate["category"] {
  if (!row.lineage_path || !row.lineage_source) return null;
  return { cid: null, path: row.lineage_path, rank: null, source: row.lineage_source };
}

/** 채점 표의 제외 판정 — 추천(recommendKeywords)·카테고리 화면과 같은 "제외" */
function storedExclusion(row: StoredRow): KeywordCandidate["exclusion"] {
  if (row.legal_blocked === 1) return { kind: "legal", reason: row.blocked_reason ?? "법무 차단(사유 미기록)" };
  if (row.scope_blocked === 1) return { kind: "scope", reason: row.scope_reason ?? "범위 제외(사유 미기록)" };
  return null;
}

function readStored(db: DatabaseSync, snapshotDate: string, keywords: string[]): Map<string, StoredRow> {
  const out = new Map<string, StoredRow>();
  if (!keywords.length) return out;
  const lineage = keywordLineageSql(db, "k");
  // 채점 표는 수집이 끝나야 생긴다 — 표가 없으면 아직 아무것도 빼지 않은 것이다.
  // scope_* 는 범위 판정과 함께 생긴 열이라, 열이 없는 옛 표에는 범위 제외가 한 건도 없다.
  const hasScores = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_score'").get(),
  );
  const hasScope =
    hasScores &&
    (db.prepare("PRAGMA table_info(keyword_score)").all() as { name: string }[]).some((column) => column.name === "scope_blocked");
  const scoreCols = hasScores
    ? `ks.legal_blocked, ks.blocked_reason, ${hasScope ? "ks.scope_blocked, ks.scope_reason" : "0 AS scope_blocked, NULL AS scope_reason"}`
    : "NULL AS legal_blocked, NULL AS blocked_reason, NULL AS scope_blocked, NULL AS scope_reason";
  const rows = db
    .prepare(
      `SELECT k.keyword, k.snapshot_date, k.total_qc, k.pc_qc, k.mobile_qc, k.pl_avg_depth,
              k.mobile_clk, k.pc_clk, k.comp_idx, k.bid1, k.bid3,
              c.news_share, c.adult, c.sourcing_fit,
              ${lineage.path} AS lineage_path, ${lineage.source} AS lineage_source,
              ${scoreCols},
              (SELECT s.supply_count FROM supply_daily s
                WHERE s.keyword = k.keyword AND s.market = 'supply' AND s.snapshot_date <= k.snapshot_date
                ORDER BY s.snapshot_date DESC LIMIT 1) AS supply_count,
              (SELECT MAX(s.snapshot_date) FROM supply_daily s
                WHERE s.keyword = k.keyword AND s.market = 'supply' AND s.snapshot_date <= k.snapshot_date) AS supply_date
       FROM keyword_daily k
       LEFT JOIN keyword_category c ON c.keyword = k.keyword
       ${lineage.joins}
       ${hasScores ? "LEFT JOIN keyword_score ks ON ks.snapshot_date = k.snapshot_date AND ks.keyword = k.keyword" : ""}
       WHERE k.snapshot_date = ? AND k.keyword IN (${keywords.map(() => "?").join(",")})`,
    )
    .all(snapshotDate, ...keywords) as unknown as StoredRow[];
  // 시장 통계(시세 중앙값·리뷰 중앙값)는 자동 키워드 선택(lib/sourcingRun.ts)과 같은 함수로 읽는다 — 잣대 하나.
  const stats = readMarketStats(db, rows.map((row) => row.keyword), snapshotDate);
  for (const row of rows) {
    const stat = stats.get(row.keyword);
    out.set(row.keyword, { ...row, market_median: stat?.medianPrice ?? null, review_median: stat?.reviewMedian ?? null,
      market_price_note: stat?.priceNote, market_review_note: stat?.reviewNote });
  }
  return out;
}

function evidenceFromStored(row: StoredRow): KeywordEvidence {
  const supply = supplyCountEvidence(row.supply_count, row.supply_date, row.snapshot_date);
  return {
    ...EMPTY_EVIDENCE,
    monthlyQc: row.total_qc ?? null,
    pcQc: row.pc_qc ?? null,
    mobileQc: row.mobile_qc ?? null,
    adDepth: row.pl_avg_depth ?? null,
    monthlyClicks: (row.mobile_clk ?? 0) + (row.pc_clk ?? 0),
    compIdx: row.comp_idx ?? null,
    // 🔴 collectBids 가 채우는 축이다. 이 두 줄이 없어 입찰가(가중 25)가 늘 미확인이었다.
    bid1: row.bid1 ?? null,
    bid3: row.bid3 ?? null,
    // 🔴 매입 가능성(가중 20) 축. 이게 없으면 추천 판정(recommendKeywords)과 화면 채점의 근거 비율이 갈라진다.
    supplyCount: supply.count,
    supplyObservedCount: row.supply_count,
    supplyAsOf: row.supply_date,
    supplyNote: supply.note,
    newsShare: typeof row.news_share === "number" ? row.news_share : null,
    adult: row.adult == null ? null : row.adult === 1,
    sourcingFit: row.sourcing_fit == null ? null : row.sourcing_fit === 1,
    reviewMedian: typeof row.review_median === "number" ? row.review_median : null,
    marketMedianPrice: typeof row.market_median === "number" ? row.market_median : null,
    marketPriceNote: row.market_price_note,
    marketReviewNote: row.market_review_note,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 온디맨드 수집 — DB 에 없는 검색어도 결과가 나와야 한다
// ─────────────────────────────────────────────────────────────────────────

/**
 * 🔴 대표님 요구: "데이터베이스에 없다고 안 뜨는 게 아니라, 생뚱맞은 걸 검색해도
 *    실제 검색 결과가 나와야 한다." 그 자리에서 필요한 것만 병렬로 긁는다.
 *    실패한 축은 0 으로 때우지 않고 missing 에 사유를 남긴다 — 등급 산식이 미확인을
 *    분모에서 빼고 근거 비율을 낮추므로, 화면이 "근거 기초"라고 정직하게 말할 수 있다.
 */
export async function collectLive(
  keyword: string,
  deps: ResolveDeps,
): Promise<{ evidence: KeywordEvidence; missing: { field: string; reason: string }[] }> {
  const missing: { field: string; reason: string }[] = [];
  const evidence: KeywordEvidence = { ...EMPTY_EVIDENCE };

  const [tool, bids, fingerprint, adult, supply] = await Promise.all([
    deps.keywordTool([keyword]),
    deps.averagePositionBid([keyword], [1, 3]),
    deps.keywordFingerprint(keyword),
    deps.isAdultKeyword(keyword),
    deps.searchSupply(keyword),
  ]);

  if (tool.ok) {
    // 연관어만 돌아오면 그 수치를 원 검색어의 수요로 쓰지 않는다.
    const exact = tool.data.find((row) => keywordKey(row.relKeyword ?? "") === keywordKey(keyword));
    if (exact) {
      const pc = toInt(exact.monthlyPcQcCnt);
      const mobile = toInt(exact.monthlyMobileQcCnt);
      // 검색광고는 소수 노출을 음수로 준다 — 더하면 왜곡되므로 큰 쪽만 쓴다.
      evidence.monthlyQc = pc < 0 || mobile < 0 ? Math.max(pc, mobile) : pc + mobile;
      evidence.pcQc = pc;
      evidence.mobileQc = mobile;
      evidence.adDepth = typeof exact.plAvgDepth === "number" ? exact.plAvgDepth : null;
      evidence.compIdx = exact.compIdx ?? null;
      evidence.monthlyClicks =
        toInt(exact.monthlyAvePcClkCnt) + toInt(exact.monthlyAveMobileClkCnt);
    } else {
      missing.push({ field: "monthlyQc", reason: "검색광고 키워드도구에 이 검색어 통계가 없습니다" });
    }
  } else {
    missing.push({ field: "monthlyQc", reason: tool.reason });
  }

  if (bids.ok) {
    const own = bids.data.filter((row) => keywordKey(row.keyword) === keywordKey(keyword));
    evidence.bid1 = own.find((row) => row.position === 1)?.bid ?? null;
    evidence.bid3 = own.find((row) => row.position === 3)?.bid ?? null;
    if (evidence.bid1 == null && evidence.bid3 == null) missing.push({ field: "bid", reason: "이 검색어와 일치하는 입찰가 통계가 없습니다" });
  } else {
    missing.push({ field: "bid", reason: bids.reason });
  }

  if (fingerprint.ok) evidence.newsShare = fingerprint.data.newsShare;
  else missing.push({ field: "newsShare", reason: fingerprint.reason });

  if (adult.ok) evidence.adult = adult.data;
  else missing.push({ field: "adult", reason: adult.reason });

  if (supply.ok) {
    evidence.supplyCount = supply.data.totalCount;
    evidence.supplyObservedCount = supply.data.totalCount;
    evidence.supplyAsOf = deps.now().toISOString().slice(0, 10);
    evidence.supplyNote = supplyCountEvidence(supply.data.totalCount, evidence.supplyAsOf, evidence.supplyAsOf).note;
  }
  else missing.push({ field: "supplyCount", reason: supply.reason });

  return { evidence, missing };
}

// ─────────────────────────────────────────────────────────────────────────
// 채점 + 등급
// ─────────────────────────────────────────────────────────────────────────

export function scoreCandidate(
  keyword: string,
  evidence: KeywordEvidence,
  origin: KeywordCandidate["origin"],
  category: KeywordCandidate["category"],
  collectedAt: string,
  missing: { field: string; reason: string }[] = [],
  exclusion: KeywordCandidate["exclusion"] = null,
): Omit<KeywordCandidate, "grade" | "action"> {
  const scored = gradeKeyword({
    keyword,
    monthlyQc: evidence.monthlyQc ?? 0,
    adDepth: evidence.adDepth,
    bid: evidence.bid3 ?? evidence.bid1,
    productCount: evidence.productCount,
    supplyCount: evidence.supplyCount,
    supplyNote: evidence.supplyNote,
    monthlyClicks: evidence.monthlyClicks,
    trendRatio: evidence.trendRatio,
    adult: evidence.adult,
    newsShare: evidence.newsShare,
    sourcingFit: evidence.sourcingFit,
    reviewMedian: evidence.reviewMedian,
    marketMedianPrice: evidence.marketMedianPrice,
    marketPriceNote: evidence.marketPriceNote,
    marketReviewNote: evidence.marketReviewNote,
  });
  const gaps = evidence.supplyCount == null && evidence.supplyObservedCount != null && evidence.supplyNote && !missing.some((m) => m.field === "supplyCount")
    ? [...missing, { field: "supplyCount", reason: evidence.supplyNote }]
    : missing;
  return { keyword, origin, category, exclusion, score: scored.score, scored, evidence, collectedAt, missing: gaps };
}

/**
 * 등급 — 모집단이 충분하면 그 안의 백분위, 얇으면 참조 컷오프.
 * 어느 쪽을 썼는지는 화면이 알아야 하므로 결과에 함께 담지 않고 호출부가 판단한다.
 */
/** 채점의 최소 근거 — 검색량이 없으면 점수가 0 이 되는데, 그건 "나쁨"이 아니라 "모름"이다. */
const gradable = (row: Omit<KeywordCandidate, "grade" | "action">) => row.evidence.monthlyQc != null;

export function applyGrades(rows: Omit<KeywordCandidate, "grade" | "action">[]): KeywordCandidate[] {
  const byPercentile = gradeByPercentile(
    rows.filter((row) => gradable(row) && !row.scored.blocked).map((row) => row.score),
    DEFAULT_CUTOFFS,
  );
  return rows.map((row) => {
    if (row.scored.blocked) return { ...row, grade: "D" as Grade, action: GRADE_ACTION.D };
    // 🔴 검색량을 아직 안 본 키워드에 D 를 주면 "나쁜 키워드"와 구별되지 않는다.
    //    실측(2026-09-02)에서 분야 랭킹의 크록스·안전화가 차단된 밴드·추석과 똑같이
    //    D 0점으로 나왔다. 등급은 근거가 있을 때만 만들고, 없으면 화면이 "미조회"로 낸다.
    if (!gradable(row)) return { ...row, grade: null, action: null };
    const grade = byPercentile(row.score) ?? gradeByReference(row.score);
    return { ...row, grade, action: GRADE_ACTION[grade] };
  });
}

// ─────────────────────────────────────────────────────────────────────────
// 공급 함수 — 진입점이 무엇이든 같은 계약을 낸다
// ─────────────────────────────────────────────────────────────────────────

/**
 * 그 분야에 저장된 **가장 최근** 랭킹을 읽는다.
 *
 * 🔴 keyword_daily 의 최신 날짜로 datalab_rank 를 거르면 안 된다 — 두 테이블은 서로 다른
 *    배치가 채우고 날짜가 어긋난다(실측 2026-09-02: keyword_daily 2026-09-01 ·
 *    datalab_rank 2026-09-02 → 오늘 크롤한 4개 분야가 전부 "수집되지 않았습니다"로 나왔다).
 */
function readRanks(db: DatabaseSync, cid: string, limit: number) {
  return db
    .prepare(
      `SELECT keyword, category, rank FROM datalab_rank
       WHERE cid = ? AND snapshot_date = (SELECT MAX(snapshot_date) FROM datalab_rank WHERE cid = ?)
       ORDER BY rank ASC LIMIT ?`,
    )
    .all(cid, cid, limit) as unknown as { keyword: string; category: string; rank: number }[];
}

/** 검색광고 키워드도구는 한 번에 힌트 5개까지 받는다. */
const HINT_BATCH = 5;
/** 입찰가 추정은 키워드×순위를 한 요청에 담는다 — 수집기와 같은 폭을 쓴다. */
const BID_BATCH = 20;

/**
 * 검색량·광고 깊이·클릭·입찰가를 **일괄로** 채운다 — 가중치 합 65점(수요 25·클릭단가 25·
 * 경쟁강도 10·광고유입 5)에 해당하는 축이다.
 *
 * 뉴스비중·성인·도매매 매물은 키워드마다 1콜씩이라 여기서 부르지 않는다. 그 축들은
 * 사용자가 행을 고를 때 mode=search 로 그 한 건만 정밀 조회한다(넓게 싸게, 깊게 필요할 때).
 */
async function fillDemandAxes(
  rows: Omit<KeywordCandidate, "grade" | "action">[],
  deps: ResolveDeps,
): Promise<void> {
  const pending = rows.filter((row) => row.evidence.monthlyQc == null);
  if (!pending.length) return;
  const byKey = new Map(pending.map((row) => [keywordKey(row.keyword), row]));

  for (let i = 0; i < pending.length; i += HINT_BATCH) {
    const batch = pending.slice(i, i + HINT_BATCH).map((row) => row.keyword);
    const tool = await deps.keywordTool(batch);
    if (!tool.ok) {
      for (const row of pending) row.missing.push({ field: "monthlyQc", reason: tool.reason });
      return;
    }
    for (const item of tool.data) {
      const row = byKey.get(keywordKey(String(item.relKeyword ?? "")));
      // 키워드도구는 힌트 말고 연관어도 함께 준다 — 요청한 것만 받는다.
      if (!row || row.evidence.monthlyQc != null) continue;
      const pc = toInt(item.monthlyPcQcCnt);
      const mobile = toInt(item.monthlyMobileQcCnt);
      row.evidence.monthlyQc = pc < 0 || mobile < 0 ? Math.max(pc, mobile) : pc + mobile;
      row.evidence.pcQc = pc;
      row.evidence.mobileQc = mobile;
      row.evidence.adDepth = typeof item.plAvgDepth === "number" ? item.plAvgDepth : null;
      row.evidence.compIdx = item.compIdx ?? null;
      row.evidence.monthlyClicks = toInt(item.monthlyAvePcClkCnt) + toInt(item.monthlyAveMobileClkCnt);
    }
  }

  for (const row of pending) {
    if (row.evidence.monthlyQc == null) {
      row.missing.push({ field: "monthlyQc", reason: "검색광고 키워드도구에 이 검색어 통계가 없습니다" });
    }
  }

  const needBids = rows.filter((row) => row.evidence.bid3 == null && row.evidence.bid1 == null);
  for (let i = 0; i < needBids.length; i += BID_BATCH) {
    const batch = needBids.slice(i, i + BID_BATCH);
    const bids = await deps.averagePositionBid(batch.map((row) => row.keyword), [1, 3]);
    if (!bids.ok) {
      for (const row of needBids) row.missing.push({ field: "bid", reason: bids.reason });
      return;
    }
    for (const row of batch) {
      const mine = bids.data.filter((b) => b.keyword === row.keyword);
      row.evidence.bid1 = mine.find((b) => b.position === 1)?.bid ?? null;
      row.evidence.bid3 = mine.find((b) => b.position === 3)?.bid ?? null;
    }
  }
}

export async function resolveKeywords(
  db: DatabaseSync,
  input: ResolveInput,
  deps: ResolveDeps,
): Promise<Result<KeywordCandidate[]>> {
  const collectedAt = deps.now().toISOString();

  if (input.mode === "search") {
    const keyword = input.query.trim();
    if (!keyword) return { ok: false, reason: "검색어가 비어 있습니다" };

    // 오늘 스냅샷에 이미 있으면 그것부터 쓰고, 비어 있는 축만 실시간으로 채운다.
    const snapshot = latestSnapshot(db);
    const stored = snapshot ? readStored(db, snapshot, [keyword]).get(keyword) : undefined;
    const live = await collectLive(keyword, deps);
    const evidence: KeywordEvidence = stored
      ? mergeEvidence(evidenceFromStored(stored), live.evidence)
      : live.evidence;
    if (evidence.monthlyQc == null) {
      return {
        ok: false,
        reason: live.missing.find((m) => m.field === "monthlyQc")?.reason ?? "검색량을 확인하지 못했습니다",
      };
    }
    const row = scoreCandidate(
      keyword,
      evidence,
      stored ? "snapshot" : "live",
      stored ? storedCategory(stored) : null,
      collectedAt,
      live.missing,
      stored ? storedExclusion(stored) : null,
    );
    await attachTrends([row], deps);
    return { ok: true, data: applyGrades([rescore(row)]) };
  }

  if (input.mode === "category") {
    const limit = input.limit ?? 100;
    let ranks = readRanks(db, input.cid, limit);
    if (!ranks.length) {
      // 🔴 수집 배치가 아직 안 돈 분야를 빈 화면으로 내지 않는다. 데이터랩은 어느 분야든
      //    그 자리에서 인기검색어를 준다 — 크롤해 저장한 뒤 다시 읽는다(§3-O⑤ 숨김 금지).
      const crawled = await deps.categoryRanks(input.cid);
      if (!crawled.ok) return { ok: false, reason: crawled.reason };
      ranks = readRanks(db, input.cid, limit);
      if (!ranks.length) return { ok: false, reason: "이 분야는 인기검색어가 비어 있습니다" };
    }

    const stored = readStored(db, input.snapshotDate, ranks.map((r) => r.keyword));
    const rows = ranks.map((rank) => {
      const hit = stored.get(rank.keyword);
      return scoreCandidate(
        rank.keyword,
        hit ? evidenceFromStored(hit) : { ...EMPTY_EVIDENCE },
        "category",
        { cid: input.cid, path: rank.category, rank: rank.rank, source: "datalab" },
        collectedAt,
        [],
        hit ? storedExclusion(hit) : null,
      );
    });
    // 분야 랭킹 키워드의 95%(실측 2026-09-02, 80건 중 76건)는 수집 배치가 아직 안 건드린
    // 신규 유행어다. 검색량 없이 내면 전부 "미조회"라 순위표 말고는 쓸 데가 없다.
    await fillDemandAxes(rows, deps);
    await attachTrends(rows, deps);
    return { ok: true, data: applyGrades(rows.map(rescore)) };
  }

  const keywords = input.keywords?.length
    ? input.keywords
    : (
        db
          .prepare(
            `SELECT keyword FROM keyword_daily WHERE snapshot_date = ?
             ORDER BY total_qc DESC LIMIT ?`,
          )
          .all(input.snapshotDate, input.limit ?? 200) as unknown as { keyword: string }[]
      ).map((row) => row.keyword);
  if (!keywords.length) return { ok: false, reason: "이 스냅샷에 키워드가 없습니다" };

  const stored = readStored(db, input.snapshotDate, keywords);
  const rows = keywords
    .map((keyword) => {
      const hit = stored.get(keyword);
      if (!hit) return null;
      return scoreCandidate(
        keyword,
        evidenceFromStored(hit),
        "snapshot",
        storedCategory(hit),
        collectedAt,
        [],
        storedExclusion(hit),
      );
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);
  // 🔴 추천 화면은 저장분만 읽는다(trends=false) — 화면을 열 때마다 데이터랩을 부르던 것이
  //    추천 API 2.9~3.4초의 몸통이었다. 빈 축은 숨기지 않고 사유를 남긴다.
  if (input.trends === false) {
    for (const row of rows) {
      row.missing.push({
        field: "trendRatio",
        reason: "저장분만 읽는 경로입니다 — 12개월 추이는 키워드를 열 때(직접 검색) 조회합니다",
      });
    }
  } else {
    await attachTrends(rows, deps);
  }
  return { ok: true, data: applyGrades(rows.map(rescore)) };
}

/** 추이를 붙인 뒤 다시 채점한다 — 유행 성분이 늦게 도착하기 때문이다. */
function rescore(
  row: Omit<KeywordCandidate, "grade" | "action">,
): Omit<KeywordCandidate, "grade" | "action"> {
  return scoreCandidate(row.keyword, row.evidence, row.origin, row.category, row.collectedAt, row.missing, row.exclusion);
}

/**
 * 데이터랩 상대 지수를 **절대 검색량 추정치**로 되돌린다.
 *
 * 데이터랩은 요청 단위로 정규화된 지수만 준다(같은 요청에 담긴 것 중 최대가 100).
 * 그래서 지수만으로는 키워드끼리 비교할 수 없다. 그런데 그 키워드의 **현재 절대 검색량**은
 * 검색광고에서 알고 있으므로, 마지막 달 지수를 그 값에 맞춰 스케일하면 전 구간이 절대치가 된다.
 * 키워드 내부 비율은 데이터랩이 정확히 주므로 이 변환은 타당하다 — 다만 **추정**이라
 * 화면이 그렇게 표시해야 한다.
 */
export function estimateAbsoluteSeries(
  series: { period: string; ratio: number }[],
  monthlyQc: number | null,
): { period: string; ratio: number; estimatedQc: number | null }[] {
  const last = series.at(-1);
  const scale =
    monthlyQc != null && last != null && last.ratio > 0 ? monthlyQc / last.ratio : null;
  return series.map((point) => ({
    ...point,
    estimatedQc: scale == null ? null : Math.round(point.ratio * scale),
  }));
}

/** 여러 키워드의 추이를 한 번에 받아 evidence 에 얹는다. 실패해도 나머지 축은 살린다. */
async function attachTrends(
  rows: Omit<KeywordCandidate, "grade" | "action">[],
  deps: ResolveDeps,
): Promise<void> {
  const targets = rows.filter((row) => row.evidence.monthlyQc != null).slice(0, 100);
  if (!targets.length) return;
  const result = await deps.fetchTrends(targets.map((row) => row.keyword));
  if (!result.ok) {
    for (const row of targets) row.missing.push({ field: "trendRatio", reason: result.reason });
    return;
  }
  const byKeyword = new Map(result.data.map((row) => [row.keyword, row]));
  for (const row of targets) {
    const hit = byKeyword.get(row.keyword);
    if (!hit) continue;
    row.evidence.trendRatio = hit.ratio;
    row.evidence.trendSeries = estimateAbsoluteSeries(hit.series, row.evidence.monthlyQc);
  }
}

/** 저장값을 바탕으로 하되, 실시간으로 새로 확인한 값이 있으면 그것을 우선한다. */
export function mergeEvidence(base: KeywordEvidence, fresh: KeywordEvidence): KeywordEvidence {
  const out = { ...base };
  for (const key of Object.keys(fresh) as (keyof KeywordEvidence)[]) {
    const value = fresh[key];
    if (value !== null && value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

export function latestSnapshot(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT MAX(snapshot_date) AS d FROM keyword_daily").get() as
    | { d: string | null }
    | undefined;
  return row?.d ?? null;
}
