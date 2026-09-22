import type { SourcingCriteria } from "./criteria.ts";

/**
 * 자동 S급 추출의 실행 상태.
 *
 * 🔴 왜 시작·폴링으로 나누는가: 추출은 목록 2초 + 상세 50초/건이라 최대 몇 분이 걸린다.
 *    한 요청으로 붙들면 브라우저·프록시가 먼저 끊고, 그러면 무엇이 어디까지 됐는지 모른다.
 *    기존 수집(app/RefreshControls.tsx + /api/refresh)이 쓰는 방식과 같게 맞췄다 —
 *    장시간 작업 방식이 두 벌이면 다음 사람이 어느 쪽을 따라야 할지 모른다.
 *
 * 상태는 프로세스 안에만 둔다. 남길 가치가 있는 것은 결과(뽑힌 상품)이지 진행률이 아니고,
 * 앱이 죽으면 어차피 그 실행은 끝난 것이다.
 */

export interface ExtractionProgress {
  keyword: string;
  running: boolean;
  /** 지금 무엇을 하고 있나 — 50초짜리 조회 중에 화면이 멈춘 것처럼 보이지 않게. */
  phase: "목록" | "정밀 조회" | "완료" | "실패";
  scanned: number;
  /** 조건을 통과해 열어볼 대상 */
  targets: number;
  opened: number;
  picked: number;
  startedAt: string;
  finishedAt: string | null;
  /** 지금 열고 있는 상품 제목 — 진행이 실제로 나아가는지 보이게 */
  current: string | null;
  reason: string | null;
  /** 끝났을 때만 채운다 */
  result: ExtractionOutcome | null;
}

export interface ExtractionItem {
  id: string;
  title: string;
  grade: string | null;
  score: number;
  cost: number | null;
  sellPrice: number | null;
  marginRate: number | null;
  basis: string | null;
  /** exact=동일상품 실판매가, new_listing=유사상품 시세 기반 신규등록가 */
  pricingMode?: "exact" | "new_listing" | null;
  pricingViability?: "strong" | "viable" | "watch" | "uncompetitive" | "floor_only" | null;
  marketMedian?: number | null;
  marketP75?: number | null;
  marketSampleN?: number | null;
  soldSampleN?: number | null;
  image: string | null;
  marketImage: string | null;
  sellerCount: number | null;
  url: string;
}

export interface ExtractionOutcome {
  /** exact/image 근거까지 통과한 기존 S급 */
  picked: ExtractionItem[];
  /** 동일상품 없음 + strong/viable 유사시장 가격으로 경제성이 성립하는 신규등록 검토 lane */
  newListings: ExtractionItem[];
  /** 표본/판매흔적 부족으로 자동 승격하지 않는 관찰 lane */
  watch: { title: string; why: string }[];
  blockedBy: Record<string, number>;
  rejected: { title: string; why: string }[];
  tookMs: number;
  criteria: SourcingCriteria;
}

const KEY = Symbol.for("kaibra.extractionRuns");
const g = globalThis as unknown as Record<symbol, Map<string, ExtractionProgress> | undefined>;
const runs = (): Map<string, ExtractionProgress> => (g[KEY] ??= new Map());

/** 같은 키워드를 두 번 돌리지 않는다 — 다나와 간격이 있어 두 개가 겹치면 둘 다 느려진다. */
export function isRunning(keyword: string): boolean {
  return runs().get(keyword)?.running === true;
}

export function startRun(keyword: string): ExtractionProgress {
  const progress: ExtractionProgress = {
    keyword,
    running: true,
    phase: "목록",
    scanned: 0,
    targets: 0,
    opened: 0,
    picked: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    current: null,
    reason: null,
    result: null,
  };
  runs().set(keyword, progress);
  return progress;
}

export function updateRun(keyword: string, patch: Partial<ExtractionProgress>): void {
  const current = runs().get(keyword);
  if (!current) return;
  runs().set(keyword, { ...current, ...patch });
}

export function finishRun(keyword: string, patch: Partial<ExtractionProgress>): void {
  const current = runs().get(keyword);
  if (!current) return;
  runs().set(keyword, {
    ...current,
    ...patch,
    running: false,
    finishedAt: new Date().toISOString(),
    current: null,
  });
}

export function readRun(keyword: string): ExtractionProgress | null {
  return runs().get(keyword) ?? null;
}
