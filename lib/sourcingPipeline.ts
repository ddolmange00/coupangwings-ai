import type { DatabaseSync } from "node:sqlite";
import { searchSupply, supplyDetail, type Result as DomeResult, type SupplyDetail, type SupplyItem } from "./domeggook.ts";
import { shopItems, shopItemsForProduct, type MarketResult, type ShopItem, type ShopSearchData } from "./marketSearch.ts";
import { classifyShopChannel } from "./priceCompare.ts";
import { classifyMarket, type MarketRow, type ProductCandidate } from "./productResolve.ts";
import { judgeSale, purchaseCost, shippedTotalMedian, type FeeChoice } from "./margin.ts";
import { keywordCategoryFee } from "./fees.ts";
import { marketLink } from "./marketLinks.ts";
import { regularOfferIssue } from "./marketOffer.ts";
import { KEYWORD_POLICY, keywordSupplyState, minMarginRateFor } from "./sourcingPolicy.ts";
import { SIGNAL_WINDOW_DAYS } from "./keywordSignals.ts";
const SUPPLY_THROTTLE_MS = 400;
const MARKET_BETWEEN_REQUESTS_MS = 120;
const MATCH_KEYWORD_LIMIT = 40;
const MATCH_ITEM_LIMIT = 6;

export type DownstreamPhase = "watchlist" | "supply" | "market" | "match" | "signals";

/**
 * 스냅샷 날짜(로컬 달력일).
 *
 * 🔴 lib/sourcingCollector.ts 의 `ymd()` 와 **같은 규칙**이어야 한다 — 배치가 쓴 날짜와
 *    화면·단건 경로가 판정하는 날짜가 어긋나면 "오늘 수집했는데 오늘 것이 없다"가 된다.
 */
export function todaySnapshotDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export interface StageProgress {
  phase: DownstreamPhase;
  total: number;
  done: number;
  failed: number;
  /** 지금 처리 중인 대상(키워드) — 작업 현황 시각화가 "얘가 뭐 하는지"를 보여줄 근거 */
  currentItem?: string;
  rowsWritten: number;
}

export interface StageResult {
  phase: DownstreamPhase;
  total: number;
  done: number;
  failed: number;
  rowsWritten: number;
  notes: string[];
}

export interface SourcingPipelineDeps {
  searchSupply: (
    keyword: string,
    market?: "dome" | "supply",
    size?: number,
  ) => Promise<DomeResult<{ totalCount: number; items: SupplyItem[] }>>;
  shopItems: (
    query: string,
    display?: number,
  ) => Promise<MarketResult<ShopSearchData>>;
  /**
   * 확정 짝의 사진을 대조한다. 없으면 대조를 건너뛴다(제목·브랜드까지가 근거로 남는다).
   *
   * 🔴 확정 짝에만 걸리도록 호출부가 보장한다. 실측 비용(2026-09-02):
   *    해시 0.07초/장 · 시장 사진을 얻는 다나와 상품페이지 10초(robots crawl-delay).
   *    밴드·미지는 마진을 안 내므로 사진이 불필요하다.
   */
  confirmWithImage?: (
    supply: SupplyItem,
    market: MarketRow,
  ) => Promise<"same" | "unclear" | "different">;
  /**
   * 도매꾹 상세 — 확정 짝·시세 밴드가 난 후보의 **원가를 확정**한다(lib/margin.ts purchaseCost).
   * 🔴 목록 가격은 원가가 아니다. 없으면(주입 안 함) 그 행은 cost_source='list'(원가 미확인)로 남고 판정을 내지 않는다.
   */
  supplyDetail?: (no: string, market: "supply" | "dome") => Promise<DomeResult<SupplyDetail>>;
  delay: (milliseconds: number) => Promise<void>;
  now: () => Date;
}

export interface SourcingPipelineOptions {
  /**
   * 공급·시세·대조 단계까지 돌릴 것인가. 기본 true.
   * 🔴 2026-08-28~09-05 동안 자동 수집이 false 로 돌아 supply_daily·market_price 가 하루 1행으로 말랐다
   *    (온디맨드로 미룬다는 설계였지만 온디맨드를 부르는 자동화가 없었다). 지금은 예산 상한과 함께 켠다.
   */
  includeProductEnrichment?: boolean;
  /** 시세 배치 키워드 상한 — 호출부가 Bright Data 하루 몫에서 계산한다(brightDataAllowance). */
  marketLimit?: number;
  /** 상품 대조 배치 키워드 상한 — 키워드당 최대 6건 × 제목 검색 1~7콜이라 작게 둔다. */
  matchLimit?: number;
}

export const defaultSourcingPipelineDeps: SourcingPipelineDeps = {
  searchSupply,
  shopItems,
  supplyDetail,
  // 확정 짝 한 건당 다나와 상품페이지 1회(10초)가 든다 — 확정은 드물어 배치 증가가 제한적이다.
  confirmWithImage: async (supply, market) => {
    if (!market.productId) return "unclear";
    const [{ productOffers }, { compareProductImages }] = await Promise.all([
      import("./marketSearch.ts"),
      import("./imageMatch.ts"),
    ]);
    const offers = await productOffers(String(market.productId));
    const marketImage = offers.ok ? offers.data.image : null;
    const verdict = await compareProductImages(supply.thumb || null, marketImage);
    return verdict?.verdict ?? "unclear";
  },
  delay: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now: () => new Date(),
};

type Emit = (progress: StageProgress) => void;

function beginRun(db: DatabaseSync, tier: DownstreamPhase, date: string, total: number, now: Date) {
  return Number(
    db.prepare(
      `INSERT INTO collect_run(tier,snapshot_date,seeds_total,started_at)
       VALUES(?,?,?,?)`,
    ).run(tier, date, total, now.toISOString()).lastInsertRowid,
  );
}

function finishRun(
  db: DatabaseSync,
  runId: number,
  result: Omit<StageResult, "phase" | "total">,
  now: Date,
) {
  db.prepare(
    `UPDATE collect_run SET seeds_ok=?,seeds_failed=?,rows_written=?,finished_at=?,error_text=?
     WHERE run_id=?`,
  ).run(
    result.done,
    result.failed,
    result.rowsWritten,
    now.toISOString(),
    result.notes.length ? result.notes.join(" | ") : null,
    runId,
  );
}

function recordError(db: DatabaseSync, runId: number, target: string, reason: string, now: Date) {
  db.prepare("INSERT INTO collect_error(run_id,target,reason,at) VALUES(?,?,?,?)").run(
    runId,
    target,
    reason.slice(0, 500),
    now.toISOString(),
  );
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * ratio;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return Math.round(sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower));
}

/** 최신 수요 스냅샷의 1단 게이트 통과분을 후보로 올린다. 기존 판정은 되돌리지 않는다. */
export function refreshWatchlist(db: DatabaseSync, snapshotDate: string): number {
  // 이전 스냅샷에서만 통과했던 미판정 후보는 이번 공급 수집 대상에서 제외한다.
  // confirmed/rejected 같은 판정 결과와 사용자가 비활성화한 행은 그대로 보존한다.
  db.prepare("UPDATE watchlist SET active=0 WHERE status='candidate'").run();
  const result = db.prepare(
    `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
     SELECT keyword,@date,
            '검색량 ' || printf('%,d',total_qc) || ' · 광고깊이 ' || pl_avg_depth,
            seed,total_qc,pl_avg_depth,1,'candidate'
     FROM keyword_daily
     WHERE snapshot_date=@date
       AND total_qc>=${KEYWORD_POLICY.intakeMinMonthlyQc}
       AND pl_avg_depth BETWEEN ${KEYWORD_POLICY.minAdDepth} AND ${KEYWORD_POLICY.maxAdDepth}
       AND (mobile_clk>0 OR pc_clk>0)
      ON CONFLICT(keyword) DO UPDATE SET
        reason=excluded.reason,seed=excluded.seed,base_qc=excluded.base_qc,
        base_depth=excluded.base_depth,
        active=CASE WHEN watchlist.status IN ('candidate','starred') THEN 1 ELSE watchlist.active END`,
  ).run({ date: snapshotDate });
  return Number(result.changes);
}

/**
 * 🔴 회당 외부호출 상한 — 공급·시장가 배치가 confirmed **전량**(6천 키워드)을 매 실행
 *    쓸어 도매꾹 쿼터를 하루 만에 태웠다(실사고 2026-08-26: 이후 모든 호출 429).
 *    ①부적합 키워드 제외 ②오늘 이미 수집한 키워드 스킵(재시작하면 이어서)
 *    ③회당 상한 — 여러 번 돌면 커버리지가 누적된다. 상한은 [가정]이며 쿼터 실측 전 보수값.
 */
const SUPPLY_KEYWORD_LIMIT = 600;
const MARKET_KEYWORD_LIMIT = 300;

function unfitGateSql(db: DatabaseSync, keywordExpr: string): string {
  const hasCategory = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_category'")
      .get(),
  );
  return hasCategory
    ? `AND NOT EXISTS (
         SELECT 1 FROM keyword_category c
         WHERE c.keyword = ${keywordExpr}
           AND (c.is_product = 0 OR COALESCE(c.sourcing_fit, 1) = 0)
       )`
    : "";
}

/** 기존 600건 안에서 오래된 최신 추천 후보를 먼저 재관측한다. 거절·비활성 게이트는 그대로다. 읽기 전용. */
export function supplyTargets(db: DatabaseSync, snapshotDate: string): { keyword: string; base_qc: number }[] {
  const hasScore = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_score'").get());
  const columns = hasScore ? new Set((db.prepare("PRAGMA table_info(keyword_score)").all() as { name: string }[]).map((c) => c.name)) : new Set<string>();
  const recommended = hasScore ? `EXISTS (
    SELECT 1 FROM keyword_score ks WHERE ks.keyword=w.keyword
      AND ks.snapshot_date=(SELECT MAX(snapshot_date) FROM keyword_score WHERE snapshot_date<=@date)
      AND ks.legal_blocked=0${columns.has("scope_blocked") ? " AND ks.scope_blocked=0" : ""}
  )` : "0";
  return db.prepare(
    `WITH eligible AS (
      SELECT w.keyword,w.base_qc,w.status,${recommended} AS recommended,
        (SELECT MAX(s.snapshot_date) FROM supply_daily s
          WHERE s.keyword=w.keyword AND s.market='supply' AND s.snapshot_date<=@date) AS supply_as_of
      FROM watchlist w
     WHERE active=1 AND status IN ('candidate','confirmed','starred')
       ${unfitGateSql(db, "w.keyword")}
       AND NOT EXISTS (
         SELECT 1 FROM supply_daily s
         WHERE s.keyword = w.keyword AND s.snapshot_date = @date
        )
    ) SELECT keyword,base_qc FROM eligible
      ORDER BY CASE WHEN recommended=1 AND (supply_as_of IS NULL OR supply_as_of<date(@date,'-${SIGNAL_WINDOW_DAYS} days')) THEN 0 ELSE 1 END,
        CASE WHEN recommended=1 AND (supply_as_of IS NULL OR supply_as_of<date(@date,'-${SIGNAL_WINDOW_DAYS} days')) THEN supply_as_of ELSE NULL END,
        CASE status WHEN 'candidate' THEN 0 ELSE 1 END,base_qc DESC,keyword
     LIMIT @limit`,
  ).all({ date: snapshotDate, limit: SUPPLY_KEYWORD_LIMIT }) as unknown as {
    keyword: string;
    base_qc: number;
  }[];
}

export async function collectSupplyStage(
  db: DatabaseSync,
  snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
  emit?: Emit,
): Promise<StageResult> {
  return runSupplyStage(db, supplyTargets(db, snapshotDate), snapshotDate, deps, emit);
}

/**
 * 키워드 1건의 공급 수집 — /api/watch-add 가 트렌드·직접검색 키워드를 즉시 심사 가능하게
 * 만들 때 쓴다. 배치와 같은 runSupplyStage 를 공유한다(로직 이원화 금지).
 */
export async function collectSupplyForKeyword(
  db: DatabaseSync,
  keyword: string,
  snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
  emit?: Emit,
): Promise<StageResult> {
  return runSupplyStage(db, [{ keyword, base_qc: 0 }], snapshotDate, deps, emit);
}

async function runSupplyStage(
  db: DatabaseSync,
  targets: { keyword: string; base_qc: number }[],
  snapshotDate: string,
  deps: SourcingPipelineDeps,
  emit?: Emit,
): Promise<StageResult> {
  const runId = beginRun(db, "supply", snapshotDate, targets.length, deps.now());
  let done = 0;
  let failed = 0;
  let rowsWritten = 0;
  const notes: string[] = [];
  let current: string | undefined;
  const progress = () =>
    emit?.({ phase: "supply", total: targets.length, done, failed, rowsWritten, currentItem: current });
  progress();
  try {
    for (const target of targets) {
      current = target.keyword;
      progress();
      const result = await deps.searchSupply(target.keyword, "supply", 20);
      if (!result.ok) {
        failed += 1;
        recordError(db, runId, target.keyword, result.reason, deps.now());
        if (notes.length < 10) notes.push(`${target.keyword}: ${result.reason}`);
        progress();
        const fatal = result.status === 401 || result.status === 403 || result.reason.includes(".env 에 없습니다");
        if (fatal) {
          notes.push("도매꾹 연결 설정 오류로 남은 공급 후보를 건너뜁니다");
          break;
        }
        await deps.delay(SUPPLY_THROTTLE_MS);
        continue;
      }

      const items = result.data.items.filter((item) => Number.isFinite(item.price) && item.price > 0);
      const prices = items.map((item) => item.price).sort((a, b) => a - b);
      const cheapest = items.reduce<SupplyItem | null>(
        (best, item) => (!best || item.price < best.price ? item : best),
        null,
      );
      db.prepare(
        `INSERT INTO supply_daily(
           snapshot_date,keyword,market,supply_count,min_cost,median_cost,top_item_no,
           resale_min,ship_fee,ship_bearer
         ) VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(snapshot_date,keyword,market) DO UPDATE SET
           supply_count=excluded.supply_count,min_cost=excluded.min_cost,
           median_cost=excluded.median_cost,top_item_no=excluded.top_item_no,
           resale_min=excluded.resale_min,ship_fee=excluded.ship_fee,
           ship_bearer=excluded.ship_bearer`,
      ).run(
        snapshotDate,
        target.keyword,
        "supply",
        result.data.totalCount,
        prices[0] ?? null,
        prices.length ? median(prices) : null,
        cheapest?.no ?? null,
        null,
        cheapest?.shippingFee ?? null,
        cheapest?.shippingBearer ?? null,
      );

      if (result.data.totalCount > 0 && prices.length === 0) {
        const reason = `공급 ${result.data.totalCount.toLocaleString("ko-KR")}건이지만 유효한 매입가 표본이 없습니다`;
        failed += 1;
        rowsWritten += 1;
        recordError(db, runId, target.keyword, reason, deps.now());
        db.prepare(
          "UPDATE watchlist SET status='candidate',gate_note=?,gated_at=? WHERE keyword=?",
        ).run(`판정 보류: ${reason}`, snapshotDate, target.keyword);
        if (notes.length < 10) notes.push(`${target.keyword}: ${reason}`);
        progress();
        await deps.delay(SUPPLY_THROTTLE_MS);
        continue;
      }

      const status = keywordSupplyState(target.base_qc, result.data.totalCount);
      const countText = result.data.totalCount.toLocaleString("ko-KR");
      const gateNote =
        status === "confirmed"
          ? `키워드 통과: 검색 ${target.base_qc.toLocaleString("ko-KR")}회 · 공급 ${countText}건 — 상품 후보 검증으로 진행`
          : status === "candidate"
            ? `확인 대기: 검색 ${target.base_qc.toLocaleString("ko-KR")}회 · 공급 ${countText}건 — 신호는 있으나 자동 통과선 미달`
            : `키워드 제외: 공급 0건 — 현재 매입 후보를 확인하지 못함 (${snapshotDate})`;
      db.prepare(
        `UPDATE watchlist SET
           status=CASE WHEN status='starred' THEN 'starred' ELSE ? END,
           gate_note=?,gated_at=?,
           active=CASE WHEN status='starred' THEN 1 ELSE ? END
         WHERE keyword=?`,
      ).run(status, gateNote, snapshotDate, status === "rejected" ? 0 : 1, target.keyword);
      done += 1;
      rowsWritten += 1;
      progress();
      await deps.delay(SUPPLY_THROTTLE_MS);
    }
  } finally {
    finishRun(db, runId, { done, failed, rowsWritten, notes }, deps.now());
  }
  return { phase: "supply", total: targets.length, done, failed, rowsWritten, notes };
}

export interface MarketSegmentDraft {
  low: number;
  high: number;
  median: number;
  n: number;
}

/** 큰 가격 단절만 분리한다. 단절이 없으면 한 구간으로 남겨 UI의 퇴화 판정이 과장을 막는다. */
export function segmentMarketItems(items: ShopItem[]): MarketSegmentDraft[] {
  const prices = items.map((item) => item.lowestPrice).filter((price) => price > 0).sort((a, b) => a - b);
  if (prices.length === 0) return [];
  const cuts: number[] = [];
  for (let index = 2; index < prices.length - 3; index += 1) {
    if (prices[index] / Math.max(1, prices[index - 1]) >= 1.8) cuts.push(index);
  }
  const groups: number[][] = [];
  let start = 0;
  for (const cut of cuts.slice(0, 2)) {
    if (cut - start < 3) continue;
    groups.push(prices.slice(start, cut));
    start = cut;
  }
  groups.push(prices.slice(start));
  return groups.filter((group) => group.length > 0).map((group) => ({
    low: group[0],
    high: group.at(-1) ?? group[0],
    median: median(group),
    n: group.length,
  }));
}

/** 추천 풀 키워드 한 줄 — 시세 대상 순서를 정하는 재료 */
export interface PoolMarketCandidate {
  keyword: string;
  /** 채점 당시 월검색(keyword_score.monthly_qc) */
  monthlyQc: number;
  /** 시세 수집 마지막 시도 시각(market_attempt.attempted_at — 성공·실패 모두). 한 번도 없으면 null */
  lastAttemptAt: string | null;
  /** 실패 뒤 다시 시도할 수 있는 시각(market_attempt.retry_after). 성공·시도 없음이면 null */
  retryAfter: string | null;
}

/**
 * 시세 배치에서 워치리스트(confirmed·★)가 먼저 확보하는 몫 [가정 — 대표님 결정 전 prior].
 * 🔴 왜 나누나: 풀을 다 채운 뒤 워치리스트였더니 풀(359개)이 하루 몫(≈100)을 늘 넘어 워치리스트가 시세에서 사실상 빠졌다 —
 *    워치리스트의 경쟁 신호(signal_daily)·S3 시장 근거가 그날 값으로 굳는다(2026-09-26 검수). 풀은 70%(≈70건)로
 *    5일 안팎에 한 바퀴 돌아 판매 속도 창(28일) 안에 5~6회 쌓인다. 한쪽이 몫을 다 못 쓰면 남는 자리는 다른 쪽이 쓴다.
 */
export const MARKET_WATCH_SHARE = 0.3;

/**
 * 시세 배치 대상 — **워치리스트 몫(MARKET_WATCH_SHARE)을 먼저 확보하고 나머지를 추천 풀**, 남는 몫은 서로에게 넘긴다. 순수 함수.
 *   풀 순서 = 마지막 시도 시각이 없는 것(한 번도 안 본 것) → 오래된 것 → 검색량 큰 것 → 가나다. 실패 뒤 유예(retryAfter > now)인 것은 뺀다.
 *   워치리스트 순서 = 호출부가 준 순서(검색량순). 둘 다에 있는 키워드는 워치리스트 자리 한 번만.
 * 🔴 왜 "마지막 시도"인가: "마지막 리뷰 스냅샷" 기준이면 매번 실패하거나 리뷰 없는 결과만 오는 키워드가 늘 null(맨 앞)이라
 *    매일 같은 키워드가 크레딧을 먹고 순환이 멈췄다(2026-09-26 검수). 판매 속도·가격 여유·경쟁 과열 신호(lib/keywordSignals.ts)는
 *    풀 키워드의 **반복 관측**이 있어야 서므로 가장 오래 안 본 풀 키워드부터 돌아 풀 전체를 일정한 주기로 훑는다.
 */
export function orderMarketTargets(
  pool: readonly PoolMarketCandidate[],
  watch: readonly { keyword: string; base_qc: number }[],
  limit: number,
  now: Date,
): { keyword: string; base_qc: number }[] {
  const nowIso = now.toISOString();
  const cap = Math.max(0, limit);
  const watchShare = Math.round(cap * MARKET_WATCH_SHARE);
  const uniqueWatch = watch.filter((row, i) => watch.findIndex((w) => w.keyword === row.keyword) === i);
  const inWatch = new Set(uniqueWatch.map((w) => w.keyword));
  const poolOrdered = pool
    .filter((p) => !inWatch.has(p.keyword) && !(p.retryAfter && p.retryAfter > nowIso))
    .sort(
      (a, b) =>
        (a.lastAttemptAt ?? "").localeCompare(b.lastAttemptAt ?? "") ||
        b.monthlyQc - a.monthlyQc ||
        a.keyword.localeCompare(b.keyword),
    )
    .map((p) => ({ keyword: p.keyword, base_qc: p.monthlyQc }));
  // 각자 몫 → 남는 자리는 서로에게(워치리스트가 모자라면 풀이, 풀이 모자라면 워치리스트가 더 쓴다)
  const watchTake = Math.min(uniqueWatch.length, Math.max(watchShare, cap - poolOrdered.length));
  const poolTake = Math.min(poolOrdered.length, cap - watchTake);
  return [...uniqueWatch.slice(0, watchTake), ...poolOrdered.slice(0, poolTake)];
}

/** 최신 채점 스냅샷의 추천 풀(법무·범위 제외 뺀 keyword_score) — 오늘 이미 시세를 받은 것·지금 부적합 판정은 뺀다 */
function poolMarketCandidates(db: DatabaseSync, snapshotDate: string): PoolMarketCandidate[] {
  const hasScore = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_score'").get());
  if (!hasScore) return [];
  const columns = new Set((db.prepare("PRAGMA table_info(keyword_score)").all() as { name: string }[]).map((c) => c.name));
  // 범위 제외 열이 없는 옛 표는 범위를 모른다 — 추측으로 풀을 넓히지 않고 풀 우선을 쓰지 않는다(워치리스트 순서만)
  if (!columns.has("scope_blocked")) return [];
  return (
    db
      .prepare(
        `SELECT ks.keyword AS keyword, ks.monthly_qc AS monthlyQc,
                ma.attempted_at AS lastAttemptAt, ma.retry_after AS retryAfter
           FROM keyword_score ks
           LEFT JOIN market_attempt ma ON ma.keyword = ks.keyword
          WHERE ks.snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_score)
            AND ks.legal_blocked = 0 AND ks.scope_blocked = 0
            ${unfitGateSql(db, "ks.keyword")}
            AND NOT EXISTS (
              SELECT 1 FROM market_price mp
              WHERE mp.keyword = ks.keyword AND mp.snapshot_date = @date
            )`,
      )
      .all({ date: snapshotDate }) as unknown as PoolMarketCandidate[]
  );
}

function confirmedTargets(db: DatabaseSync, snapshotDate: string, limit: number, now: Date): { keyword: string; base_qc: number }[] {
  // 시장가 배치도 전량 스윕 금지 — 부적합 제외·오늘 수집분 스킵·실패 유예·회당 상한(supplyTargets 주석 참조)
  const watch = db.prepare(
    `SELECT keyword,base_qc FROM watchlist w
     WHERE active=1 AND status IN ('confirmed','starred')
       ${unfitGateSql(db, "w.keyword")}
       AND NOT EXISTS (
         SELECT 1 FROM market_price mp
         WHERE mp.keyword = w.keyword AND mp.snapshot_date = @date
       )
       AND NOT EXISTS (
         SELECT 1 FROM market_attempt ma
         WHERE ma.keyword = w.keyword AND ma.retry_after > @now
       )
     ORDER BY base_qc DESC
     LIMIT @limit`,
  ).all({ date: snapshotDate, limit, now: now.toISOString() }) as unknown as {
    keyword: string;
    base_qc: number;
  }[];
  return orderMarketTargets(poolMarketCandidates(db, snapshotDate), watch, limit, now);
}

/** 키워드 1개의 시장가 수집 결과. 실패는 사유와 함께 돌려준다(조용한 실패 금지). */
export interface MarketKeywordResult {
  ok: boolean;
  keyword: string;
  /** 성공이면 null */
  reason: string | null;
  /** 최종 공급자까지 차단된 실패 — 배치는 여기서 남은 후보를 건너뛴다 */
  terminal: boolean;
  source: string | null;
  sampleN: number;
  median: number | null;
  low: number | null;
  high: number | null;
  segments: number;
}

/**
 * 키워드 1개의 시장가를 수집해 market_item·market_price·market_segment 에 영속한다.
 *
 * 🔴 배치(collectMarketStage)와 화면 진입 자동 수집(/api/market-refresh)이 **이 함수 하나**를
 *    공유한다. SQL 을 두 벌 두면 두 경로가 만드는 행 모양이 갈라지고, 화면은 어느 쪽을 보는지
 *    모르는 채로 판정하게 된다.
 */
export async function collectMarketForKeyword(
  db: DatabaseSync,
  snapshotDate: string,
  keyword: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
): Promise<MarketKeywordResult> {
  const blank = {
    keyword,
    source: null,
    sampleN: 0,
    median: null,
    low: null,
    high: null,
    segments: 0,
  } satisfies Omit<MarketKeywordResult, "ok" | "reason" | "terminal">;

  const result = await deps.shopItems(keyword, 40);
  if (!result.ok) {
    const failed = { ...blank, ok: false, reason: result.reason, terminal: Boolean(result.terminal) };
    recordMarketAttempt(db, failed, deps.now());
    return failed;
  }
  const items = result.data.items.filter((item) => Number.isFinite(item.lowestPrice) && item.lowestPrice > 0);
  // 원본 상품 표본은 보존하되 렌탈·조건부가·중고 상태는 일반 구매가 분포에 섞지 않는다.
  const priceItems = items.filter((item) => regularOfferIssue(item.title) === null);
  const prices = priceItems.map((item) => item.lowestPrice).sort((a, b) => a - b);
  if (prices.length < 3) {
    const thin = {
      ...blank,
      ok: false,
      reason: `시장가 가격 표본 부족 — ${prices.length}건 (최소 3건 필요)${items.length > priceItems.length ? ` · 판매 조건이 다른 ${items.length - priceItems.length}건 제외` : ""}`,
      terminal: false,
    };
    recordMarketAttempt(db, thin, deps.now());
    return thin;
  }
  const marketSource = result.data.source;
  db.prepare(
    `DELETE FROM market_item WHERE snapshot_date=? AND keyword=?
     AND source IN ('brightdata_naver','serpapi_naver','danawa_live')`,
  ).run(snapshotDate, keyword);
  const insertItem = db.prepare(
    `INSERT OR REPLACE INTO market_item(
       snapshot_date,keyword,source,name,price,mall_name,link,product_id,channel,review_count,rating,category_path,category_cid,shipping_fee
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const tagged = items.map((item) => {
    const inferred = item.channel ?? classifyShopChannel(item);
    return {
      ...item,
      // 네이버 공급자가 돌려준 출처 미상 몰은 임의의 외부몰이 아니라 네이버 결과다.
      channel: inferred === "other" && marketSource.includes("naver") ? "naver" : inferred,
    };
  });
  for (const item of tagged) {
    insertItem.run(
      snapshotDate,
      keyword,
      marketSource,
      item.title,
      item.lowestPrice,
      item.mallName,
      item.link,
      item.productId,
      item.channel,
      item.reviewCount ?? null,
      item.rating ?? null,
      item.categoryPath ?? null,
      item.categoryCid ?? null,
      item.shippingFee ?? null,
    );
  }
  const platformTotal =
    typeof result.data.platformTotal === "number" && Number.isFinite(result.data.platformTotal)
      ? Math.round(result.data.platformTotal)
      : null;
  const writeQuote = (source: string, quotePrices: number[], productTotal?: number | null) => {
    db.prepare(
      `INSERT OR REPLACE INTO market_price(
         snapshot_date,keyword,source,sample_n,median,p25,p75,low,high,product_total
       ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      snapshotDate,
      keyword,
      source,
      quotePrices.length,
      percentile(quotePrices, 0.5),
      percentile(quotePrices, 0.25),
      percentile(quotePrices, 0.75),
      quotePrices[0],
      quotePrices.at(-1) ?? quotePrices[0],
      productTotal === undefined ? null : productTotal,
    );
  };
  writeQuote(marketSource, prices, platformTotal);
  const smartstorePrices = tagged
    .filter((item) => item.channel === "smartstore" && regularOfferIssue(item.title) === null)
    .map((item) => item.lowestPrice)
    .sort((a, b) => a - b);
  if (smartstorePrices.length >= 3) writeQuote("smartstore", smartstorePrices);
  else {
    db.prepare(
      `DELETE FROM market_price WHERE snapshot_date=? AND keyword=? AND source='smartstore'`,
    ).run(snapshotDate, keyword);
  }
  db.prepare(
    `DELETE FROM market_segment WHERE snapshot_date=? AND keyword=?
     AND source IN ('brightdata_naver','serpapi_naver','danawa_live')`,
  ).run(snapshotDate, keyword);
  const insertSegment = db.prepare(
    `INSERT INTO market_segment(snapshot_date,keyword,source,seg,label,low,high,median,n)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  );
  const segments = segmentMarketItems(priceItems);
  segments.forEach((segment, index) => {
    insertSegment.run(
      snapshotDate,
      keyword,
      marketSource,
      index,
      `${segment.low.toLocaleString("ko-KR")}~${segment.high.toLocaleString("ko-KR")}원`,
      segment.low,
      segment.high,
      segment.median,
      segment.n,
    );
  });

  const collected: MarketKeywordResult = {
    keyword,
    ok: true,
    reason: null,
    terminal: false,
    source: marketSource,
    sampleN: prices.length,
    median: percentile(prices, 0.5),
    low: prices[0],
    high: prices.at(-1) ?? prices[0],
    segments: segments.length,
  };
  recordMarketAttempt(db, collected, deps.now());
  return collected;
}

/**
 * 시세 수집 실패 뒤 그 키워드를 다시 시도하기까지 미루는 일수 [가정] — 풀 한 바퀴(약 5일, MARKET_SHARE_OF_DAILY_ALLOWANCE 주석)보다 길게 두어
 * 표본 부족·공급자 오류가 되풀이되는 키워드가 매 바퀴 크레딧을 먹지 않게 한다. 실패율을 실측하면 다시 잡는다.
 */
export const MARKET_RETRY_AFTER_FAIL_DAYS = 7;

/**
 * 시세 수집 시도를 market_attempt 에 남긴다(키워드당 마지막 한 줄 — 성공·실패 모두). 배치(collectMarketStage)와 화면 진입 수집
 * (/api/market-refresh)이 같은 함수를 지나므로 둘 다 "시도"로 센다.
 * 🔴 공급자 차단(terminal — 최종 공급자까지 막힘)은 그 키워드의 결과가 아니라 적지 않는다 — 적으면 막힌 동안 돈 키워드들이 순서 뒤로 밀리고
 *    실패 유예까지 받는다.
 */
function recordMarketAttempt(db: DatabaseSync, outcome: MarketKeywordResult, now: Date): void {
  if (outcome.terminal) return;
  db.prepare(
    `INSERT INTO market_attempt(keyword, attempted_at, ok, reason, retry_after) VALUES(?,?,?,?,?)
     ON CONFLICT(keyword) DO UPDATE SET attempted_at=excluded.attempted_at, ok=excluded.ok, reason=excluded.reason, retry_after=excluded.retry_after`,
  ).run(
    outcome.keyword,
    now.toISOString(),
    outcome.ok ? 1 : 0,
    outcome.reason ? outcome.reason.slice(0, 300) : null,
    outcome.ok ? null : new Date(now.getTime() + MARKET_RETRY_AFTER_FAIL_DAYS * 86_400_000).toISOString(),
  );
}

export async function collectMarketStage(
  db: DatabaseSync,
  snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
  emit?: Emit,
  limit = MARKET_KEYWORD_LIMIT,
): Promise<StageResult> {
  const targets = confirmedTargets(db, snapshotDate, Math.max(0, Math.min(limit, MARKET_KEYWORD_LIMIT)), deps.now());
  const runId = beginRun(db, "market", snapshotDate, targets.length, deps.now());
  let done = 0;
  let failed = 0;
  let rowsWritten = 0;
  const notes: string[] = [];
  let current: string | undefined;
  const progress = () =>
    emit?.({ phase: "market", total: targets.length, done, failed, rowsWritten, currentItem: current });
  progress();
  try {
    for (const target of targets) {
      current = target.keyword;
      progress();
      const outcome = await collectMarketForKeyword(db, snapshotDate, target.keyword, deps);
      if (!outcome.ok) {
        const reason = outcome.reason ?? "시장가 수집 실패";
        failed += 1;
        recordError(db, runId, target.keyword, reason, deps.now());
        if (notes.length < 10) notes.push(`${target.keyword}: ${reason}`);
        progress();
        if (outcome.terminal) {
          notes.push("시장가 최종 공급자가 차단되어 남은 후보를 건너뜁니다");
          break;
        }
        await deps.delay(MARKET_BETWEEN_REQUESTS_MS);
        continue;
      }
      done += 1;
      rowsWritten += 1;
      progress();
      await deps.delay(MARKET_BETWEEN_REQUESTS_MS);
    }
  } finally {
    finishRun(db, runId, { done, failed, rowsWritten, notes }, deps.now());
  }
  return { phase: "market", total: targets.length, done, failed, rowsWritten, notes };
}

/** product_match 한 행. 컬럼과 1:1 이라 호출부가 열 순서를 알 필요가 없다. */
export interface ProductMatchRow {
  matchedDate: string;
  /** 스키마상 NOT NULL — 키워드 문맥이 없는 단건 대조는 상품명을 그대로 쓴다 */
  keyword: string;
  domeNo: string;
  domeMarket: string;
  domeName: string;
  domePrice: number;
  deliFee: number | null;
  deliWho: string | null;
  marketSource: string;
  marketName: string | null;
  marketPrice: number | null;
  similarity: number | null;
  verdict: string;
  verdictNote: string | null;
  breakeven: number | null;
  margin: number | null;
  marginRate: number | null;
  /** domePrice 의 출처 — detail = 도매꾹 상세로 확정한 원가(purchaseCost) · list = 목록가/호출자 값(원가 미확인, 판정 안 함) */
  costSource: "detail" | "list";
  /**
   * 판매가 예측 — 같은 종류·용도 상품군(시세 밴드) 중앙값·표본 수·대표 표본(JSON 최대 3 —
   * [{title,price,mall,shippingFee,url,linkKind,reviewCount}], 2026-09-26 이전 행은 [{title,price}])·판매 흔적(리뷰 1건 이상) 표본 수. 없으면 null
   */
  predictedPrice: number | null;
  predictedN: number | null;
  predictedSamples: string | null;
  predictedSoldN: number | null;
  /**
   * 대조한 시장 상품(확정 짝 · 단건 대조는 가장 닮은 후보)의 링크(광고·중계 주소 아님 — lib/marketLinks.ts)·판매처·배송비·리뷰 수.
   * null = 짝이 없거나 공급자가 안 줬다(모름). 리뷰 수는 동일상품가를 판매가 근거로 쓸지 가르는 값이다(lib/margin.ts judgeSale).
   */
  marketLink: string | null;
  marketMall: string | null;
  marketShippingFee: number | null;
  marketReviewCount: number | null;
}

/**
 * 상품단위 대조 결과 1건을 영속한다.
 *
 * 🔴 배치(collectMatchStage)와 단건 대조(/api/product-match)가 **이 함수 하나**를 공유한다.
 *    단건 경로가 저장을 안 하던 탓에 [시장가 대조 지금 실행] 결과가 새로고침에 사라졌고,
 *    키워드 상세의 비교표는 영원히 "매칭 대기"였다.
 *
 * 같은 날·같은 키워드·같은 상품·같은 시장 출처(UNIQUE)는 한 행이다. 겹칠 때의 규칙(생산자 한 곳에서 보장):
 * - 목록가 행(cost_source='list')은 마진·마진율·손익분기를 싣지 않는다 — 원가 미확인 원가로 낸 마진은 없는 이익이다
 *   (옛 단건 경로가 목록가로 낸 마진이 matched·margin>0 집계에 섞였다).
 * - 목록가 행이 같은 날 **상세 확정 원가 행**(detail)을 만나면 원가·판정 묶음을 강등하지 않고 기존 행을 유지한다.
 *   오후 대조가 도매꾹 한도(429)에 걸려 목록가밖에 못 얻어도 오전의 확정 원가·마진이 지워지지 않게.
 *   시장 짝·판정·마진은 그 원가로 함께 낸 한 묶음이라 일부만 바꾸면 행 안의 숫자가 서로 어긋난다 — 묶음째 둔다.
 * - 판매가 예측(predicted_*)은 새 값이 없으면 기존 값을 둔다 — 단건 대조는 예측을 만들지 않으므로 배치 예측을 지우지 않는다.
 *
 * @returns keptConfirmedCost — 목록가 행이 와서 기존 확정 원가 행을 유지했으면 true(호출자가 사용자에게 알린다)
 */
export function persistProductMatchRow(db: DatabaseSync, row: ProductMatchRow): { keptConfirmedCost: boolean } {
  const listCost = row.costSource === "list";
  // 기존 확정 원가 행을 목록가 행이 덮으려는가 — SET 의 각 열이 이 조건으로 기존 값을 고른다
  const keep = "(excluded.cost_source='list' AND product_match.cost_source='detail')";
  const judged = [
    "dome_price", "deli_fee", "deli_who", "cost_source",
    "market_name", "market_price", "similarity", "verdict", "verdict_note",
    "breakeven", "margin", "margin_rate",
    // 시장 짝의 근거(링크·판매처·배송비·리뷰 수)는 짝·판정과 한 묶음이다
    "market_link", "market_mall", "market_shipping_fee", "market_review_count",
  ].map((c) => `${c}=CASE WHEN ${keep} THEN product_match.${c} ELSE excluded.${c} END`);
  const predicted = ["predicted_price", "predicted_n", "predicted_samples", "predicted_sold_n"].map(
    (c) => `${c}=CASE WHEN excluded.predicted_price IS NULL THEN product_match.${c} ELSE excluded.${c} END`,
  );
  const saved = db.prepare(
    `INSERT INTO product_match(
       matched_date,keyword,dome_no,dome_market,dome_name,dome_price,deli_fee,deli_who,
       market_source,market_name,market_price,similarity,verdict,verdict_note,
       breakeven,margin,margin_rate,cost_source,predicted_price,predicted_n,predicted_samples,predicted_sold_n,
       market_link,market_mall,market_shipping_fee,market_review_count
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(matched_date,keyword,dome_no,market_source) DO UPDATE SET
       dome_market=excluded.dome_market,
       dome_name=excluded.dome_name,
       ${[...judged, ...predicted].join(",\n       ")}
     RETURNING cost_source`,
  ).get(
    row.matchedDate,
    row.keyword,
    row.domeNo,
    row.domeMarket,
    row.domeName,
    row.domePrice,
    row.deliFee,
    row.deliWho,
    row.marketSource,
    row.marketName,
    row.marketPrice,
    row.similarity,
    row.verdict,
    row.verdictNote,
    listCost ? null : row.breakeven,
    listCost ? null : row.margin,
    listCost ? null : row.marginRate,
    row.costSource,
    row.predictedPrice,
    row.predictedN,
    row.predictedSamples,
    row.predictedSoldN,
    row.marketLink,
    row.marketMall,
    row.marketShippingFee,
    row.marketReviewCount,
  ) as { cost_source: string | null } | undefined;
  return { keptConfirmedCost: listCost && saved?.cost_source === "detail" };
}

function matchTargets(db: DatabaseSync, snapshotDate: string, limit = MATCH_KEYWORD_LIMIT): { keyword: string }[] {
  // 비상품·소싱 부적합 판정 키워드는 대조 예산(회당 LIMIT)에서 뺀다 — 아반떼류에
  // 도매꾹·시장가 호출을 태우면 그만큼 진짜 후보의 매칭이 늦어진다(2026-08-26).
  // 분류 테이블이 없는 DB(부분 파이프라인 테스트 등)에선 이 필터만 생략한다.
  const hasCategory = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_category'")
      .get(),
  );
  const unfitGate = hasCategory
    ? `AND NOT EXISTS (
         SELECT 1 FROM keyword_category c
         WHERE c.keyword = w.keyword
           AND (c.is_product = 0 OR COALESCE(c.sourcing_fit, 1) = 0)
       )`
    : "";
  return db.prepare(
    `SELECT w.keyword FROM watchlist w
     WHERE w.active=1 AND w.status IN ('confirmed','starred')
       ${unfitGate}
     ORDER BY CASE WHEN EXISTS(
       SELECT 1 FROM product_match pm WHERE pm.keyword=w.keyword AND pm.matched_date=@date
     ) THEN 1 ELSE 0 END,w.base_qc DESC
     LIMIT @limit`,
  ).all({ date: snapshotDate, limit }) as unknown as { keyword: string }[];
}

export async function collectMatchStage(
  db: DatabaseSync,
  snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
  emit?: Emit,
  limit = MATCH_KEYWORD_LIMIT,
): Promise<StageResult> {
  return runMatchStage(db, matchTargets(db, snapshotDate, Math.max(0, Math.min(limit, MATCH_KEYWORD_LIMIT))), snapshotDate, deps, emit);
}

/**
 * 키워드 1건의 상품단위 대조 — 심사 화면의 "대조 실행" 버튼(/api/keyword-match-run)이 쓴다.
 * 배치 LIMIT(40)과 무관하게 사용자가 보고 있는 키워드를 즉시 대조한다.
 */
export async function collectMatchForKeyword(
  db: DatabaseSync,
  keyword: string,
  snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
  emit?: Emit,
): Promise<StageResult> {
  return runMatchStage(db, [{ keyword }], snapshotDate, deps, emit);
}

async function runMatchStage(
  db: DatabaseSync,
  targets: { keyword: string }[],
  snapshotDate: string,
  deps: SourcingPipelineDeps,
  emit?: Emit,
): Promise<StageResult> {
  const runId = beginRun(db, "match", snapshotDate, targets.length, deps.now());
  let done = 0;
  let failed = 0;
  let rowsWritten = 0;
  const notes: string[] = [];
  let current: string | undefined;
  const progress = () =>
    emit?.({ phase: "match", total: targets.length, done, failed, rowsWritten, currentItem: current });
  progress();
  try {
    for (const target of targets) {
      current = target.keyword;
      progress();
      const supply = await deps.searchSupply(target.keyword, "supply", 20);
      if (!supply.ok) {
        failed += 1;
        recordError(db, runId, target.keyword, supply.reason, deps.now());
        if (notes.length < 10) notes.push(`${target.keyword}: ${supply.reason}`);
        progress();
        const fatal = supply.status === 401 || supply.status === 403 || supply.reason.includes(".env 에 없습니다");
        if (fatal) {
          notes.push("도매꾹 연결 설정 오류로 남은 상품 대조 후보를 건너뜁니다");
          break;
        }
        continue;
      }
      let keywordFailed = false;
      let stopForConfiguration = false;
      const candidates = supply.data.items
        .filter((candidate) => candidate.price > 0)
        .slice(0, MATCH_ITEM_LIMIT);
      if (candidates.length === 0) {
        const reason = "상품 대조에 쓸 유효한 공급 상품 가격이 없습니다";
        failed += 1;
        recordError(db, runId, target.keyword, reason, deps.now());
        if (notes.length < 10) notes.push(`${target.keyword}: ${reason}`);
        progress();
        continue;
      }
      for (const item of candidates) {
        // 🔴 제목 원문 검색은 다나와에서 0건이 나기 쉽다(홍보 문구·괄호 — 실측 2026-08-17).
        //    검색어 사다리를 태우되 유사도 판정은 아래에서 원제목(item.title)으로 한다.
        // 🔴 **키워드를 앵커로 넘긴다.** 안 넘기면 사다리가 내려가며 상품 명사를 잃는다 —
        //    실측(2026-09-02): "모던 안심 위생 칼블럭 … 칼꽂이" → "모던 안심 위생" →
        //    다나와가 "모던 하우스 안심 계란보관함"(유사도 0.23)을 물어 왔다.
        //    화면 경로는 고쳤는데 자동화가 안 고쳐져 있었다(§ 소비자까지가 완결).
        const market = await shopItemsForProduct(item.title, 30, deps.shopItems, target.keyword);
        if (!market.ok) {
          keywordFailed = true;
          recordError(db, runId, `${target.keyword}/${item.no}`, market.reason, deps.now());
          if (notes.length < 10) notes.push(`${target.keyword}/${item.no}: ${market.reason}`);
          const fatal = Boolean(market.terminal);
          if (fatal) {
            notes.push("시장가 최종 공급자가 차단됐습니다");
            stopForConfiguration = true;
          }
          await deps.delay(MARKET_BETWEEN_REQUESTS_MS);
          if (fatal) break;
          continue;
        }
        // 🔴 옛 매처(evaluateProductMatch)는 후보 중 **가장 닮은 하나**를 골라 정답인 척했다.
        //    실측(2026-09-02): 매입 5,900원 "로에드 스테인레스 칼블럭"에 22,410원
        //    "제우스원목 칼 블럭"(유사도 0.50)이 붙어 마진 +45% 라는 없는 이익이 나왔다.
        //    같은 제목으로 직접 검색하면 같은 상품이 7,760원이고 실제로는 적자다.
        //    화면과 **같은 판정기**(classifyMarket)를 쓴다 — 확정 짝이 아니면 짝을 만들지 않는다.
        const rows: MarketRow[] = market.data.items
          .filter((x) => x.lowestPrice > 0)
          .map((x) => ({
            name: x.title,
            price: x.lowestPrice,
            source: market.data.source,
            link: x.link ?? null,
            productId: x.productId ?? null,
            // 🔴 별점·리뷰를 여기서 버리면 자동화만 품질을 못 본다. 화면과 같은 것을 본다
            //    (대표님 지시: "과정 정밀화 되는거도 자동화할때 적용해야해").
            rating: x.rating ?? null,
            reviewCount: x.reviewCount ?? null,
            mallName: x.mallName || null,
            shippingFee: x.shippingFee ?? null,
          }));
        const split = classifyMarket(item.title, rows, item.price, target.keyword);
        let confirmed = split.confirmed;
        const band = split.band;

        // 🔴 사진 대조는 **확정 짝이 났을 때만** 건다. 실측(2026-09-02) 비용 분해:
        //    해시 자체는 장당 0.07초로 사실상 공짜지만, 시장 사진을 얻으려면
        //    다나와 상품페이지를 한 번 더 불러야 하고 그게 robots crawl-delay 10초다.
        //    밴드·미지는 어차피 마진을 안 내므로 사진이 필요 없다 —
        //    확정 짝만 거르면 배치 증가가 확정 건수만큼으로 묶인다.
        if (confirmed && deps.confirmWithImage) {
          const verdict = await deps.confirmWithImage(item, confirmed.row);
          if (verdict === "different") {
            // 제목·브랜드가 맞아도 규격이 다른 제품이다(실측: 로에드 스테인레스 vs 원목 거리 25).
            confirmed = null;
          }
        }

        // 🔴 원가 확정 — 판정(동일상품·예측)이 날 후보만 도매꾹 상세를 부른다(목록가는 원가가 아니다, 대표님 2026-09-24).
        //    짝도 밴드도 없는 후보는 판매가 미상이라 어차피 판단 보류 — 상세 호출을 쓰지 않는다.
        let cost: { price: number; shippingFee: number; shippingBearer: string; source: "detail" | "list"; note: string | null } = {
          price: item.price,
          shippingFee: item.shippingFee,
          shippingBearer: item.shippingBearer,
          source: "list",
          note: "원가 미확인 — 도매꾹 목록가뿐입니다(상세 미확인)",
        };
        // 🔴 상세 조회 실패는 원가 미확인 사유로만 두지 않는다 — 실패로 세고 오류로 남긴다(단계가 성공처럼 보이지 않게).
        //    인증(401/403)·키 없음·한도(429)는 다음 후보도 똑같이 막히므로 이 상품까지 목록가로 남기고 단계를 멈춘다.
        let detailBlocked = false;
        let supplyCategoryPath: string[] | null = null;
        if ((confirmed || band) && deps.supplyDetail) {
          const detail = await deps.supplyDetail(item.no, "supply");
          if (!detail.ok) {
            cost = { ...cost, note: `원가 미확인 — 도매꾹 상세 조회 실패: ${detail.reason}` };
            keywordFailed = true;
            recordError(db, runId, `${target.keyword}/${item.no}`, `도매꾹 상세 조회 실패: ${detail.reason}`, deps.now());
            if (notes.length < 10) notes.push(`${target.keyword}/${item.no}: 도매꾹 상세 조회 실패 — ${detail.reason}`);
            detailBlocked =
              detail.status === 401 || detail.status === 403 || detail.status === 429 || detail.reason.includes(".env 에 없습니다");
            if (detailBlocked) {
              notes.push("도매꾹 상세 조회가 인증·호출 한도 오류로 막혀 남은 상품 대조 후보를 건너뜁니다");
              stopForConfiguration = true;
            }
          } else {
            const bought = purchaseCost(detail.data, "supply");
            supplyCategoryPath = detail.data.categoryPath ?? null;
            cost = bought.ok
              ? { price: bought.cost, shippingFee: detail.data.shippingFee, shippingBearer: detail.data.shippingBearer, source: "detail", note: null }
              : { ...cost, note: bought.reason };
          }
        }

        // 판매수수료 — 키워드의 쿠팡 카테고리 추천 경로 → 도매꾹 분류(상세가 있으면) → 상한(lib/fees.ts). 화면·초안과 같은 요율
        const evaluation = summarizeAutoMatch(confirmed, band, cost, keywordCategoryFee(db, target.keyword, supplyCategoryPath));
        const pairLink = confirmed ? marketLink(confirmed.row.link, confirmed.row.name) : null;
        persistProductMatchRow(db, {
          matchedDate: snapshotDate,
          keyword: target.keyword,
          domeNo: item.no,
          domeMarket: "supply",
          domeName: item.title,
          domePrice: cost.price,
          deliFee: cost.shippingFee,
          deliWho: cost.shippingBearer,
          marketSource: market.data.source,
          marketName: evaluation.marketName,
          marketPrice: evaluation.marketPrice,
          similarity: evaluation.similarity,
          verdict: evaluation.verdict,
          verdictNote: evaluation.note,
          breakeven: evaluation.breakeven,
          margin: evaluation.margin,
          marginRate: evaluation.marginRate,
          costSource: cost.source,
          predictedPrice: band ? band.median : null,
          predictedN: band ? (band.sampleN ?? band.samples.length) : null,
          predictedSamples: band
            ? JSON.stringify(
                (band.allSamples ?? band.samples).map((x) => ({
                  title: x.title,
                  price: x.price,
                  mall: x.mall ?? null,
                  shippingFee: x.shippingFee ?? null,
                  url: x.link,
                  linkKind: x.linkKind ?? null,
                  reviewCount: x.reviewCount ?? null,
                })),
              )
            : null,
          predictedSoldN: band ? band.soldSamples : null,
          marketLink: pairLink?.url ?? null,
          marketMall: confirmed?.row.mallName ?? null,
          marketShippingFee: confirmed?.row.shippingFee ?? null,
          marketReviewCount: confirmed?.row.reviewCount ?? null,
        });
        rowsWritten += 1;
        if (detailBlocked) break;
        await deps.delay(MARKET_BETWEEN_REQUESTS_MS);
      }
      done += 1;
      if (keywordFailed) failed += 1;
      progress();
      if (stopForConfiguration) break;
      await deps.delay(SUPPLY_THROTTLE_MS);
    }
  } finally {
    finishRun(db, runId, { done, failed, rowsWritten, notes }, deps.now());
  }
  return { phase: "match", total: targets.length, done, failed, rowsWritten, notes };
}

/**
 * 자동 대조 1건의 결론 — 화면과 **같은 어휘**로 낸다.
 *
 * 🔴 확정 짝이 없으면 marketPrice 를 만들지 않는다. 옛 매처는 "가장 닮은 남"의 가격을
 *    넣어 마진을 냈고, 그래서 product_match 테이블의 matched 29건 평균 마진율이
 *    -43.5% 였다(실측 2026-09-02). 모르는 것을 숫자로 채우면 그 위의 판단이 전부 틀린다.
 *    비슷한 것들이 있으면 시세 밴드로만 남기고 판정은 ambiguous 로 둔다.
 */
function summarizeAutoMatch(
  confirmed: { row: MarketRow; similarity: number } | null,
  band: ProductCandidate["band"],
  cost: { price: number; shippingFee: number; shippingBearer: string; source: "detail" | "list"; note: string | null },
  /** 카테고리 판매수수료. 생략하면 상한 10.9% */
  fee?: FeeChoice | null,
): {
  verdict: "matched" | "ambiguous" | "no_match";
  marketName: string | null;
  marketPrice: number | null;
  similarity: number;
  margin: number | null;
  marginRate: number | null;
  breakeven: number | null;
  note: string;
} {
  // 판정은 화면과 같은 한 함수(lib/margin.ts judgeSale) — 위탁 최소마진. 원가 미확인이면 마진·판정을 만들지 않는다.
  const decision = judgeSale({
    cost: cost.source === "detail" ? cost.price : null,
    costNote: cost.note,
    shippingFee: cost.shippingFee,
    shippingBearer: cost.shippingBearer,
    minMarginRate: minMarginRateFor("supply"),
    fee: fee ?? null,
    // 🔴 동일상품가는 판매 흔적(리뷰 1건 이상)이 있을 때만 판매가 근거 — 화면(buildCandidate)·초안과 같은 규칙(judgeSale)
    same: confirmed
      ? {
          price: confirmed.row.price,
          label: `${confirmed.row.source} ${confirmed.row.name}`,
          reviewCount: confirmed.row.reviewCount ?? null,
          shippingFee: confirmed.row.shippingFee ?? null,
        }
      : null,
    predicted: band
      ? {
          price: band.median,
          sampleN: band.sampleN ?? band.samples.length,
          soldN: band.soldSamples,
          samples: band.samples.slice(0, 3).map((x) => ({ title: x.title, price: x.price })),
          label: `같은 종류 상품 ${band.sampleN ?? band.samples.length}건 중앙값`,
          shipped: band.shipped !== undefined ? band.shipped : shippedTotalMedian(band.allSamples ?? band.samples),
        }
      : null,
  });
  const judged = `${decision.judgement} — ${decision.reason}`;
  if (confirmed) {
    // 🔴 margin 칸은 **동일상품 기준**만 싣는다(matched 행만 읽는 요약·목록이 예측 마진을 확정 마진으로 오해하지 않게).
    const m = decision.basis === "same" ? decision.margin : null;
    return {
      verdict: "matched",
      marketName: confirmed.row.name,
      marketPrice: confirmed.row.price,
      similarity: confirmed.similarity,
      margin: m ? m.margin : null,
      marginRate: m ? m.marginRate : null,
      breakeven: m ? m.breakEvenPrice : null,
      // 짝의 가격이 판매가 근거가 아니면(판매 흔적 없음·미확인) 그 사유와 대신 쓴 근거를 함께 남긴다
      note: `확정 짝(유사도 ${confirmed.similarity.toFixed(2)}) — 브랜드·제목이 일치합니다 · ${decision.basis === "same" ? "" : `${decision.basisLabel} · `}${judged}`,
    };
  }
  if (band) {
    return {
      verdict: "ambiguous",
      marketName: null,
      marketPrice: null,
      similarity: band.samples[0]?.similarity ?? 0,
      margin: null,
      marginRate: null,
      breakeven: null,
      note: `같은 상품은 못 찾았고 같은 종류 ${band.samples.length}건이 ${band.low.toLocaleString()}~${band.high.toLocaleString()}원에 팔립니다(판매가 예측 중앙값 ${band.median.toLocaleString()}원) · ${judged}`,
    };
  }
  return {
    verdict: "no_match",
    marketName: null,
    marketPrice: null,
    similarity: 0,
    margin: null,
    marginRate: null,
    breakeven: null,
    note: `시장에서 비슷한 상품조차 찾지 못했습니다 · ${judged}`,
  };
}

/** 현재 격차와, 실제 이전 스냅샷이 있을 때만 수요·공급 변화율을 기록한다. */
export function persistSignals(db: DatabaseSync, snapshotDate: string): number {
  const keywords = db.prepare(
    "SELECT keyword FROM watchlist WHERE active=1 AND status IN ('confirmed','starred') ORDER BY base_qc DESC",
  ).all() as unknown as { keyword: string }[];
  const insert = db.prepare(
    `INSERT OR REPLACE INTO signal_daily(date,keyword,kind,value,note) VALUES(?,?,?,?,?)`,
  );
  let written = 0;
  for (const { keyword } of keywords) {
    const demand = db.prepare(
      `SELECT snapshot_date,total_qc FROM keyword_daily WHERE keyword=?
       ORDER BY snapshot_date DESC LIMIT 2`,
    ).all(keyword) as unknown as { snapshot_date: string; total_qc: number }[];
    const supply = db.prepare(
      `SELECT snapshot_date,supply_count FROM supply_daily
       WHERE keyword=? AND market='supply' ORDER BY snapshot_date DESC LIMIT 2`,
    ).all(keyword) as unknown as { snapshot_date: string; supply_count: number }[];
    if (demand[0] && supply[0] && supply[0].supply_count > 0) {
      const value = demand[0].total_qc / supply[0].supply_count;
      insert.run(
        snapshotDate,
        keyword,
        "gap",
        value,
        `월 검색 ${demand[0].total_qc.toLocaleString("ko-KR")}회 ÷ 공급 ${supply[0].supply_count.toLocaleString("ko-KR")}건 = ${value.toFixed(1)}`,
      );
      written += 1;
    }
    if (demand.length >= 2 && demand[1].total_qc > 0) {
      const value = (demand[0].total_qc - demand[1].total_qc) / demand[1].total_qc;
      insert.run(snapshotDate, keyword, "demand_change", value, `수요 ${(value * 100).toFixed(1)}% 변화 (${demand[1].snapshot_date} → ${demand[0].snapshot_date})`);
      written += 1;
    }
    if (supply.length >= 2 && supply[1].supply_count > 0) {
      const value = (supply[0].supply_count - supply[1].supply_count) / supply[1].supply_count;
      insert.run(snapshotDate, keyword, "supply_change", value, `공급 ${(value * 100).toFixed(1)}% 변화 (${supply[1].snapshot_date} → ${supply[0].snapshot_date})`);
      written += 1;
    }
  }
  return written;
}

/**
 * 시장 경쟁 강도(0~100) — 출처 다양성·가격 분산·리뷰 규모로 "이 시장이 얼마나 붙어 있는가"를 요약한다.
 *
 * 🔴 등록 상품수(product_total)는 점수에 넣지 않는다. 플랫폼마다 집계 정의가 달라(네파 전체 vs
 *    쇼핑몰 수) 점수보다 근거 표시가 정확하다 — note 로만 전달한다.
 * 리뷰 중앙값이 모두 미수집(NULL)이면 그 항목을 0점 처리하지 않고 40:35 비율로 재분배한다.
 */
export function computeCompetitionScore(
  items: { price: number; mallName: string; reviewCount?: number | null }[],
): { score: number; sources: number; priceCv: number | null; reviewMedian: number | null } {
  const prices = items.map((item) => item.price).filter((price) => price > 0);
  const sources = new Set(items.map((item) => item.mallName).filter(Boolean)).size;
  const reviews = items
    .map((item) => item.reviewCount)
    .filter((count): count is number => typeof count === "number" && Number.isFinite(count));
  const mean = prices.length ? prices.reduce((sum, price) => sum + price, 0) / prices.length : 0;
  // 단일 표본 CV는 정의상 0 — "격차 없음"으로 읽히면 과장이므로 null(판단 보류)로 둔다.
  const variance =
    prices.length > 1 ? prices.reduce((sum, price) => sum + (price - mean) ** 2, 0) / prices.length : null;
  const priceCv = variance == null || mean <= 0 ? null : Math.sqrt(variance) / mean;
  const reviewMedian = reviews.length ? median([...reviews].sort((a, b) => a - b)) : null;

  // norm: 관측 구간 가정. 출처는 1~10개, CV는 0~0.6, 리뷰는 log 스케일 10~100,000.
  const sourceNorm = Math.min(1, Math.max(0, (sources - 1) / 9));
  const cvNorm = priceCv == null ? null : Math.min(1, Math.max(0, priceCv / 0.6));
  const reviewNorm =
    reviewMedian == null ? null : Math.min(1, Math.max(0, (Math.log10(reviewMedian) - 1) / 4));

  const wSource = 40;
  const wCv = 35;
  const wReview = 25;
  let score = wSource * sourceNorm;
  if (cvNorm != null && reviewNorm != null) {
    score += wCv * (1 - cvNorm) + wReview * reviewNorm;
  } else if (cvNorm != null) {
    score += (wCv + wReview) * (wCv / (wCv + wReview)) * (1 - cvNorm);
  } else if (reviewNorm != null) {
    score += (wCv + wReview) * (wReview / (wCv + wReview)) * reviewNorm;
  }
  return { score: Math.round(score), sources, priceCv, reviewMedian };
}

/** 오늘 시장가 표본이 있는 confirmed·starred 키워드의 경쟁 강도를 signal_daily에 기록한다. */
export function persistCompetitionSignals(db: DatabaseSync, snapshotDate: string): number {
  const keywords = db.prepare(
    "SELECT keyword FROM watchlist WHERE active=1 AND status IN ('confirmed','starred') ORDER BY base_qc DESC",
  ).all() as unknown as { keyword: string }[];
  const insert = db.prepare(
    `INSERT OR REPLACE INTO signal_daily(date,keyword,kind,value,note) VALUES(?,?,?,?,?)`,
  );
  let written = 0;
  for (const { keyword } of keywords) {
    const rows = db.prepare(
      "SELECT price,mall_name,review_count FROM market_item WHERE snapshot_date=? AND keyword=?",
    ).all(snapshotDate, keyword) as unknown as {
      price: number;
      mall_name: string;
      review_count: number | null;
    }[];
    if (rows.length < 3) continue;
    const result = computeCompetitionScore(
      rows.map((row) => ({ price: row.price, mallName: row.mall_name, reviewCount: row.review_count })),
    );
    const quote = db.prepare(
      "SELECT product_total FROM market_price WHERE snapshot_date=? AND keyword=? ORDER BY rowid LIMIT 1",
    ).get(snapshotDate, keyword) as { product_total: number | null } | undefined;
    const totalText =
      quote?.product_total != null ? `등록상품 ${quote.product_total.toLocaleString("ko-KR")}건 · ` : "";
    const gapPct = result.priceCv == null ? "미상" : `${Math.round(result.priceCv * 100)}%`;
    insert.run(
      snapshotDate,
      keyword,
      "competition",
      result.score,
      `${totalText}출처 ${result.sources}곳 · 가격격차 ${gapPct} · 리뷰 중앙 ${result.reviewMedian?.toLocaleString("ko-KR") ?? "미상"}`,
    );
    written += 1;
  }
  return written;
}

export async function runSourcingPipeline(
  db: DatabaseSync,
  snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps,
  emit?: Emit,
  options: SourcingPipelineOptions = {},
): Promise<StageResult[]> {
  const includeProductEnrichment = options.includeProductEnrichment !== false;
  const results: StageResult[] = [];
  const watchStarted = deps.now();
  const watchRun = beginRun(db, "watchlist", snapshotDate, 1, watchStarted);
  const watchRows = refreshWatchlist(db, snapshotDate);
  const watchResult: StageResult = {
    phase: "watchlist",
    total: 1,
    done: 1,
    failed: 0,
    rowsWritten: watchRows,
    notes: [],
  };
  emit?.({ phase: "watchlist", total: 1, done: 1, failed: 0, rowsWritten: watchRows });
  finishRun(db, watchRun, watchResult, deps.now());
  results.push(watchResult);

  if (includeProductEnrichment) {
    results.push(await collectSupplyStage(db, snapshotDate, deps, emit));
    results.push(await collectMarketStage(db, snapshotDate, deps, emit, options.marketLimit ?? MARKET_KEYWORD_LIMIT));
    results.push(await collectMatchStage(db, snapshotDate, deps, emit, options.matchLimit ?? MATCH_KEYWORD_LIMIT));
  }

  const signalRun = beginRun(db, "signals", snapshotDate, 1, deps.now());
  const signalRows =
    persistSignals(db, snapshotDate) +
    (includeProductEnrichment ? persistCompetitionSignals(db, snapshotDate) : 0);
  const signalResult: StageResult = {
    phase: "signals",
    total: 1,
    done: 1,
    failed: 0,
    rowsWritten: signalRows,
    notes: [],
  };
  emit?.({ phase: "signals", total: 1, done: 1, failed: 0, rowsWritten: signalRows });
  finishRun(db, signalRun, signalResult, deps.now());
  results.push(signalResult);
  return results;
}
