/**
 * S6 소싱 기준 — Node 어댑터(`app/api/v2/sourcing/{criteria,markets,runs,daily-run,export.xls}` · `app/api/v2/drafts/sync`).
 *   #21 GET·PUT /api/v2/sourcing/criteria[?profile=auto|search]      조건 두 벌(항상 함께 읽는다) · 한 벌씩 저장
 *   #22 GET     /api/v2/sourcing/criteria/trial?keyword=&criteria=   조건 시험 — 키워드 1개 후보에 지금 만지는 조건을 비춘다(저장 안 함)
 *   #23 GET·PUT /api/v2/sourcing/markets                             수집 시장 켜기 · 사용자 시드 · 한 번에 분류할 키워드 수
 *   #24 GET     /api/v2/sourcing/runs                                매일 소싱 상태·마지막 결과 · 수집 이력 · 선별 제외 · 수집 규모
 *   #25 POST    /api/v2/sourcing/daily-run                           매일 소싱 지금 실행(저장된 자동 조건으로)
 *   #26 POST    /api/v2/drafts/sync                                  승인대기 폴더와 맞추기
 *   #27 GET     /api/v2/sourcing/export.xls                          시장가 엑셀(옛 price-compare/export 그대로)
 *
 * 원본 타입: lib/criteria.ts SourcingCriteria — 복사본이다(ui 는 루트 lib 를 부르지 않는다).
 * 🔴 조건은 거르기만 하지 않는다 — 막는 조건별 건수와 "풀면 +N"을 함께 낸다. 모르는 것은 탈락이 아니라 unknown.
 * 🔴 자동 실행은 **저장된** 조건만 쓴다 — 화면이 저장 전 실행을 막는다.
 * 🔴 동업자도 쓴다(소싱 조회) — 연결 키·폴더 경로는 싣지 않는다(S14 주인 전용).
 */
import type { Res } from "./common";

export type CriteriaProfile = "auto" | "search";
export type EvidenceLevel = "image" | "confirmed" | "any";
export type Grade = "A" | "B" | "C" | "D";
export type StockRisk = "낮음" | "보통" | "높음" | "미확인";

export interface SourcingCriteria {
  minMarginRate: number;
  minMarginRateDome: number;
  cost: { min: number | null; max: number | null };
  maxMoq: number | null;
  maxInitialCapital: number | null;
  allow: { consign: boolean; purchase: boolean; overseas: boolean };
  evidence: EvidenceLevel;
  minGrade: Grade | null;
  maxStockRisk: StockRisk;
  sellPricePercentile: number;
}

export type CriteriaRes = Res<{
  auto: SourcingCriteria;
  search: SourcingCriteria;
  defaults: Record<CriteriaProfile, SourcingCriteria>;
  /** 조건을 시험해 볼 키워드 — 도매 매물이 실제로 있는 것(최근 공급 스냅샷) */
  samples: string[];
}>;

export type CriteriaSaveRes = Res<{ profile: CriteriaProfile; criteria: SourcingCriteria }>;

/** 막는 조건 칸 — 화면이 그 칸을 짚는다 */
export type CriteriaField = "minMarginRate" | "minMarginRateDome" | "cost" | "evidence" | "minGrade" | "moq" | "allow" | "capital" | "risk" | "resale";

export interface TrialRow {
  id: string;
  title: string;
  /** 위탁 · 사입 · 해외 */
  mode: string;
  cost: number | null;
  moq: number | null;
  /** 확정 마진 또는 추천가 마진 */
  marginRate: number | null;
  grade: Grade | null;
  pass: boolean;
  failures: { field: CriteriaField; why: string }[];
  unknown: { field: CriteriaField; why: string }[];
}

export type TrialRes = Res<{
  keyword: string;
  total: number;
  passed: number;
  /** 조건별 막은 건수 */
  blockedBy: Partial<Record<CriteriaField, number>>;
  /** 이 조건만 풀면 더 통과하는 건수(풀 수 있는 조건만) */
  gains: Partial<Record<CriteriaField, number>>;
  avgMarginRate: number | null;
  rows: TrialRow[];
  /** 같은 키워드 후보를 서버가 잠시 들고 있다 — 조건만 바꿔 다시 부르면 도매꾹을 다시 부르지 않는다 */
  cachedAt: string;
}>;

export interface MarketInfo {
  label: string;
  note: string;
  midCount: number;
  leafCount: number;
  /** 이 시장 하위에서 나온 고유 시드(다른 시장과 겹칠 수 있다) */
  seedCount: number;
}

export interface MarketExclusion {
  market: string;
  path: string;
  reason: string;
  kind: "policy" | "structural";
}

export interface MarketCorrection {
  market: string;
  path: string;
  kind: "ignoreRule" | "keep";
  rules: string;
  reason: string;
}

export type MarketsRes = Res<{
  /** 켜진 시장 라벨 */
  focus: string[];
  /** 전체 시장 라벨(순서 = 큐레이션 파일) — 트리를 못 읽어도 켜고 끌 수 있다 */
  labels: string[];
  seeds: string[];
  seedsMax: number;
  classifyLimit: number;
  classifyMax: number;
  /** 쿠팡 카테고리 트리로 푼 시장 구조. 못 풀면 null + treeReason */
  markets: MarketInfo[] | null;
  excluded: MarketExclusion[];
  corrections: MarketCorrection[];
  /** 전 시장 합집합 시드 수 */
  seedsTotal: number | null;
  treeReason: string | null;
  treeNote: string | null;
}>;

export interface MarketsSaveReq {
  focus?: string[];
  seeds?: string[];
  classifyLimit?: number;
}

export interface CollectRunRow {
  runId: number;
  tier: string;
  tierLabel: string;
  snapshotDate: string;
  seedsTotal: number;
  seedsOk: number;
  seedsFailed: number;
  rowsWritten: number;
  finishedAt: string | null;
}

export type RunsRes = Res<{
  daily: {
    running: boolean;
    trigger: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    /** 지금 하는 일(실행 중일 때) */
    current: string | null;
    error: string | null;
    /** 이 프로세스가 돌린 마지막 결과 — 키워드마다 한 줄 + 상품별 한 줄. 재시작 뒤에는 lastRun.note 만 */
    details: string[];
  };
  /** DB 의 마지막 매일 소싱(collect_run tier=sourcing) */
  lastRun: { snapshotDate: string; startedAt: string; finishedAt: string | null; note: string | null } | null;
  history: CollectRunRow[];
  gate: { counts: Record<string, number>; rejected: { keyword: string; baseQc: number; note: string }[]; supplyDays: number } | null;
  gateReason: string | null;
  scale: { days: number; firstDay: string | null; lastDay: string | null; distinctKeywords: number; seeds: number; computedAt: string } | null;
  scaleReason: string | null;
  drafts: Record<string, number>;
}>;

export type DailyRunRes = Res<{ started: boolean; message: string }>;

export type SyncRes = Res<{ approved: number; rejected: number; written: number; skipped: number; errors: string[] }>;
