import { DatabaseSync } from "node:sqlite";
import { approvalDir, exportDrafts, pendingDrafts, reasonReportLines, syncApprovalFolder, type SyncResult } from "./approvalQueue.ts";
import { readKeywordReasons, type StoredReasons } from "./db.ts";
import { judge as legalJudge } from "./legalGate.ts";
import { pickKeywords, runSourcing, type RunDeps, type RunResult } from "./sourcingRun.ts";
import { RUN_INTERRUPTED_MARK } from "./sourcingSchema.ts";
import { keywordLegalBlock } from "./sourcingSeeds.ts";
import { activeSeedsForSupplyFirst, supplyFirstKeywords, type PopularSearch } from "./supplyFirst.ts";

/**
 * 매일 소싱 — **수집이 끝난 뒤 키워드 → 상품 → 초안 → AI 재검증 → 승인 대기함**까지 한 번에.
 *
 * 대표님 목표(2026-09-05): "매일 오후 6시에는 최고의 키워드 및 상품을 찾을 수 있도록…
 * 상세페이지까지 자동으로 미리 생성 후 사람 검토 대기하도록 저장".
 *
 * 🔴 지금까지 18:00 job(control/registry/jobs.json → scripts/collect-keywords.mjs → /api/refresh)은
 *    **키워드 수집에서 끝났다.** 공급·시세·초안 단계는 아무도 부르지 않았고(실측: supply_daily 가
 *    8/28 이후 하루 1행), 초안은 사람이 `run-sourcing.mjs` 를 손으로 돌릴 때만 생겼다.
 *    여기가 그 뒤를 잇는 실행부다 — 수집 완료(/api/refresh) 가 자동으로 부르고, 크론이 보험으로 한 번 더 두드린다.
 *
 * 🔴 **등록은 하지 않는다.** 초안은 ai_reviewed 로 남고, 사람이 승인해야 나간다(create 라우트 fail-closed).
 *
 * 후보는 두 갈래(키워드-퍼스트 + 공급-퍼스트), 그 뒤는 한 파이프라인(runSourcing)이다 — 이원화 금지.
 */

export interface DailySourcingInput {
  /** 스냅샷 날짜(로컬 달력일). 기본 오늘 */
  date?: string;
  /** 키워드-퍼스트로 고를 수 */
  keywordLimit?: number;
  /** 공급-퍼스트로 고를 수 */
  supplyFirstLimit?: number;
  /** 키워드당 상세를 열 상품 수 — 상세 한 건이 비싸다(50초). */
  take?: number;
  /** 벽시계 상한(분). 넘으면 남은 키워드는 다음 날로 */
  maxMinutes?: number;
  /** 최근 며칠 안에 초안을 만든 키워드는 다시 안 본다 */
  recentDays?: number;
  approvalDir?: string;
  now?: () => Date;
}

export interface DailySourcingDeps extends RunDeps {
  /** 공급-퍼스트 — 시드의 도매 인기 매물. 없으면 키워드-퍼스트만 돈다. */
  popularSupply?: PopularSearch;
}

export interface KeywordRunSummary {
  keyword: string;
  via: "keyword" | "supply";
  seed?: string;
  scanned: number;
  opened: number;
  drafted: number;
  ready: number;
  dropped: number;
  seconds: number;
  failures: string[];
  /** 판정이 "추천"이 아니라 자동 초안을 안 만든 상품(비추천·판단 보류) — 실패가 아니다(lib/sourcingRun.ts RunResult.held) */
  held: string[];
  /** 상품별 한 줄(사진 장수·판독 항목·검수 결과) — 초안이 왜 그렇게 나왔는지 여기서 본다. 조용히 사라지지 않게. */
  notes: string[];
  /** 이 키워드를 왜 골랐나 — 최신 채점의 사유 카드(lib/db.ts readKeywordReasons). 손상이면 ok:false + 사유 */
  reasons: StoredReasons;
}

export interface DailySourcingResult {
  date: string;
  /** 폴더에서 들여온 사람 판정 */
  synced: SyncResult;
  keywordFirst: string[];
  supplyFirst: { keyword: string; seed: string; hits: number; volume: number }[];
  /** 법무 게이트·시간 예산으로 건너뛴 것 — 조용히 사라지지 않는다 */
  skipped: { keyword: string; why: string }[];
  runs: KeywordRunSummary[];
  drafted: number;
  ready: number;
  dropped: number;
  /** 승인 대기함에 새로 낸 파일 */
  exported: string[];
  exportDir: string;
  failures: string[];
  tookMs: number;
}

export const DEFAULT_KEYWORD_LIMIT = 12;
export const DEFAULT_SUPPLY_FIRST_LIMIT = 6;
export const DEFAULT_TAKE = 2;
export const DEFAULT_MAX_MINUTES = 90;
export const DEFAULT_RECENT_DAYS = 7;

export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 최근 N일 안에 초안이 생긴 키워드 — 같은 것을 매일 다시 열지 않는다(상세 한 건 50초). */
export function recentlyDraftedKeywords(db: DatabaseSync, date: string, days: number): string[] {
  const since = new Date(`${date}T00:00:00`);
  since.setDate(since.getDate() - days);
  const rows = db
    .prepare("SELECT DISTINCT keyword FROM product_draft WHERE created_at >= ?")
    .all(since.toISOString()) as { keyword: string }[];
  return rows.map((r) => r.keyword);
}

/**
 * 최근 N일 안에 **열어 본** 키워드(초안 유무와 무관) — sourcing_attempt 가 진실이다.
 * 초안이 안 생긴 키워드도 같은 기간 다시 열지 않는다: 후보가 전부 하한에 막힌 키워드는 내일도 막힌다(공급이 같다).
 */
export function recentlyAttemptedKeywords(db: DatabaseSync, date: string, days: number): string[] {
  const since = new Date(`${date}T00:00:00`);
  since.setDate(since.getDate() - days);
  const sinceDate = localDate(since);
  const rows = db
    .prepare("SELECT DISTINCT keyword FROM sourcing_attempt WHERE snapshot_date >= ?")
    .all(sinceDate) as { keyword: string }[];
  return rows.map((r) => r.keyword);
}

/** 키워드 한 건의 시도를 남긴다 — 같은 날 다시 돌면 덮어쓴다(멱등). */
export function recordAttempt(
  db: DatabaseSync,
  row: { keyword: string; date: string; via: "keyword" | "supply"; opened: number; drafted: number; seconds: number; note: string | null },
): void {
  db.prepare(
    `INSERT OR REPLACE INTO sourcing_attempt(keyword, snapshot_date, via, opened, drafted, seconds, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.keyword, row.date, row.via, row.opened, row.drafted, row.seconds, row.note);
}

export async function runDailySourcing(
  db: DatabaseSync,
  deps: DailySourcingDeps,
  input: DailySourcingInput = {},
  onProgress?: (current: string) => void,
): Promise<DailySourcingResult> {
  const now = input.now ?? (() => new Date());
  const started = now().getTime();
  const date = input.date ?? localDate(now());
  const dir = input.approvalDir ?? approvalDir();
  const take = input.take ?? DEFAULT_TAKE;
  const budgetMs = (input.maxMinutes ?? DEFAULT_MAX_MINUTES) * 60_000;
  const failures: string[] = [];
  const skipped: { keyword: string; why: string }[] = [];

  // ① 사람 판정을 먼저 들여온다 — 어제 폴더에서 승인·반려한 것이 DB 에 반영돼야 오늘 목록이 맞다.
  onProgress?.("승인 대기함 동기화");
  const synced = syncApprovalFolder(db, dir, now);
  failures.push(...synced.errors);

  // ② 후보 — 두 갈래
  const recentDays = input.recentDays ?? DEFAULT_RECENT_DAYS;
  const recent = [...new Set([...recentlyDraftedKeywords(db, date, recentDays), ...recentlyAttemptedKeywords(db, date, recentDays)])];
  // 🔴 키워드-퍼스트는 **수집이 끝날 때 저장한 채점**(keyword_score)을 읽는다. 저장분이 없으면
  //    그 사유를 실패로 올린다 — 0건을 "오늘은 좋은 키워드가 없었다"로 위장하지 않는다.
  const picked = pickKeywords(db, { limit: input.keywordLimit ?? DEFAULT_KEYWORD_LIMIT, exclude: recent });
  if (picked.reason) failures.push(`키워드-퍼스트: ${picked.reason}`);
  const keywordFirst = picked.keywords;
  let supplyFirst: DailySourcingResult["supplyFirst"] = [];
  if (deps.popularSupply) {
    onProgress?.("공급-퍼스트 후보 조회");
    const seeds = activeSeedsForSupplyFirst(db, 8);
    const found = await supplyFirstKeywords(db, deps.popularSupply, {
      seeds,
      limit: input.supplyFirstLimit ?? DEFAULT_SUPPLY_FIRST_LIMIT,
      exclude: [...recent, ...keywordFirst],
    });
    failures.push(...found.failures.map((f) => `공급-퍼스트: ${f}`));
    supplyFirst = found.candidates.map((c) => ({ keyword: c.keyword, seed: c.seed, hits: c.hits, volume: c.volume }));
  }
  const queue: { keyword: string; via: "keyword" | "supply"; seed?: string }[] = [
    ...keywordFirst.map((keyword) => ({ keyword, via: "keyword" as const })),
    ...supplyFirst.map((c) => ({ keyword: c.keyword, via: "supply" as const, seed: c.seed })),
  ];

  // ③ 한 파이프라인으로 흐른다 — 고른 키워드의 사유 카드는 한 번에 읽어 결과에 싣는다(보고·승인대기 문서가 같은 사유를 말한다)
  const reasons = readKeywordReasons(db, queue.map((item) => item.keyword));
  const runs: KeywordRunSummary[] = [];
  const seenImages: { no: string; urls: string[] }[] = [];
  for (const item of queue) {
    const elapsed = now().getTime() - started;
    if (elapsed > budgetMs) {
      skipped.push({ keyword: item.keyword, why: `시간 예산(${Math.round(budgetMs / 60_000)}분) 소진 — 다음 날로` });
      continue;
    }
    // 🔴 팔 수 없거나 인허가·KC가 필요한 키워드는 열지 않는다 — 상세 조회 비용도 아깝다.
    //    키워드-퍼스트는 recommendKeywords 가 같은 게이트(시장 보정 포함)로 이미 걸렀다. 공급-퍼스트만 여기서 본다.
    const seedPath =
      item.via === "supply" && item.seed
        ? ((db.prepare("SELECT path FROM seed_universe WHERE seed=?").get(item.seed) as { path: string } | undefined)?.path ?? null)
        : null;
    const block = item.via === "supply" ? keywordLegalBlock(item.keyword, seedPath, legalJudge) : null;
    if (block) {
      skipped.push({ keyword: item.keyword, why: `법무 차단 — ${block.label}: ${block.action}` });
      continue;
    }
    onProgress?.(item.keyword);
    const t0 = now().getTime();
    let r: RunResult;
    try {
      r = await runSourcing(db, { keyword: item.keyword, take, seenImages }, deps);
    } catch (error) {
      failures.push(`${item.keyword}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const s of r.steps) if (s.draft) seenImages.push({ no: s.no, urls: [] });
    const seconds = Math.round((now().getTime() - t0) / 1000);
    recordAttempt(db, {
      keyword: item.keyword, date, via: item.via, opened: r.opened, drafted: r.drafted, seconds,
      note: r.drafted === 0 ? (r.steps.find((s) => s.note)?.note ?? r.failures[0] ?? null) : null,
    });
    runs.push({
      keyword: item.keyword,
      via: item.via,
      ...(item.seed ? { seed: item.seed } : {}),
      scanned: r.scanned,
      opened: r.opened,
      drafted: r.drafted,
      ready: r.ready,
      dropped: r.dropped,
      seconds,
      failures: r.failures,
      held: r.held,
      notes: r.steps.map((s) => `${s.title.slice(0, 24)} — ${s.note}`),
      reasons: reasons.get(item.keyword) ?? { ok: false, reason: `${item.keyword} 사유를 읽은 결과가 없습니다` },
    });
  }

  // ④ 승인 대기함으로 — 오늘 만든 ai_reviewed 만. 사람이 볼 건수를 줄이는 것이 자동화의 일이다.
  onProgress?.("승인 대기함 출력");
  /**
   * 🔴 "오늘"은 **현지 날짜**로 센다. createdAt 은 UTC ISO 라 앞 10자를 자르면 00:00~09:00 KST 사이에는 어제 날짜가 된다 —
   *    실측(2026-09-06 02:36 자동 실행): date=09-06 인데 초안 created_at 은 "2026-09-05T17:4x" 라 출력 0건이 될 뻔했다.
   */
  const dayOf = (iso: string) => localDate(new Date(iso));
  const todays = pendingDrafts(db).filter((d) => dayOf(d.createdAt) === date || dayOf(d.updatedAt) === date);
  const exported = exportDrafts(db, todays, { dir, date });

  return {
    date,
    synced,
    keywordFirst,
    supplyFirst,
    skipped,
    runs,
    drafted: runs.reduce((n, r) => n + r.drafted, 0),
    ready: runs.reduce((n, r) => n + r.ready, 0),
    dropped: runs.reduce((n, r) => n + r.dropped, 0),
    exported: exported.written,
    exportDir: exported.dir,
    failures,
    tookMs: now().getTime() - started,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 프로세스 안의 실행 상태 — 시작·조회를 나눈다(수집 /api/refresh 와 같은 방식)
// ─────────────────────────────────────────────────────────────────────────

export interface DailySourcingState {
  running: boolean;
  date: string | null;
  trigger: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  current: string | null;
  result: DailySourcingResult | null;
  error: string | null;
}

const STATE_KEY = Symbol.for("kaibra.dailySourcing");
const g = globalThis as unknown as Record<symbol, DailySourcingState | undefined>;

export function dailySourcingState(): DailySourcingState {
  return (g[STATE_KEY] ??= {
    running: false,
    date: null,
    trigger: null,
    startedAt: null,
    finishedAt: null,
    current: null,
    result: null,
    error: null,
  });
}

/**
 * 오늘 이미 끝까지 돌았나 — collect_run(tier='sourcing') 이 진실이다. 프로세스가 재시작돼도 두 번 돌지 않는다.
 * 🔴 중단 판정은 접두 표지(lib/sourcingSchema.ts RUN_INTERRUPTED_MARK)만 본다 — 요약에 키워드·사유 문장이 들어가므로
 *    "중단" 글자 부분 일치는 "중단발 가발" 같은 키워드에 걸려 완료한 날을 다시 돌렸다(2026-09-26 검수).
 */
export function ranToday(db: DatabaseSync, date: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM collect_run WHERE tier='sourcing' AND snapshot_date=? AND finished_at IS NOT NULL
         AND (error_text IS NULL OR instr(error_text, ?) <> 1) LIMIT 1`,
    )
    .get(date, RUN_INTERRUPTED_MARK);
  return Boolean(row);
}

/** 요약 한 줄용 사유 — 좋은 점 첫 줄 + 주의 수. 재시작 뒤 화면에는 collect_run 의 이 요약만 남는다 */
function reasonGist(stored: StoredReasons): string {
  if (!stored.ok) return `사유 기록 손상 — ${stored.reason}`;
  const good = stored.reasons.find((r) => r.tone === "good");
  const caution = stored.reasons.filter((r) => r.tone === "caution").length;
  if (!good && caution === 0) return stored.reasons.length ? `판단 재료 없음(미확인 ${stored.reasons.length}건)` : "사유 기록 없음";
  return [good ? `✓ ${good.text}` : "좋은 점 없음", caution ? `주의 ${caution}건` : null].filter(Boolean).join(" · ");
}

export function summarizeResult(r: DailySourcingResult): string {
  return [
    `키워드-퍼스트 ${r.keywordFirst.length}개 · 공급-퍼스트 ${r.supplyFirst.length}개 · 건너뜀 ${r.skipped.length}개`,
    `초안 ${r.drafted}건 · 등록준비 ${r.ready}건 · 접음 ${r.dropped}건 · 자동 보류(비추천·판단 보류) ${r.runs.reduce((n, run) => n + run.held.length, 0)}건 · 승인대기 출력 ${r.exported.length}건`,
    `폴더 동기화 승인 ${r.synced.approved.length} · 반려 ${r.synced.rejected.length}`,
    `${Math.round(r.tookMs / 60_000)}분`,
    ...(r.runs.length ? [`고른 이유 — ${r.runs.map((run) => `${run.keyword}: ${reasonGist(run.reasons)}`).join(" | ")}`] : []),
    ...(r.failures.length ? [`실패 ${r.failures.length}건: ${r.failures.slice(0, 3).join(" | ")}`] : []),
  ].join(" · ");
}

/**
 * 화면용 상세 — 키워드마다 한 줄 + 고른 사유(좋은 점·주의 — "  사유 " 로 시작) + 상품별 한 줄(사진·판독·검수·왜 초안이 안 됐는지).
 * 🔴 요약 숫자만 보이면 "초안 0건"이 왜 0인지 아무도 모른다(실측 2026-09-05: 6건 열람·초안 1건 — 5건은 이익 하한).
 * 사유 줄은 "!"(실패 줄 표시)로 시작하지 않는다 — 화면(ui RunsPanel)이 "!" 로 시작하는 줄을 실패로 칠한다.
 */
export function runDetails(r: DailySourcingResult): string[] {
  const lines: string[] = [];
  for (const run of r.runs) {
    lines.push(`[${run.keyword}${run.seed ? ` ← ${run.seed}` : ""}] 스캔 ${run.scanned} · 열람 ${run.opened} · 초안 ${run.drafted} · 등록준비 ${run.ready} · 접음 ${run.dropped} · 자동 보류 ${run.held.length} · ${run.seconds}초`);
    for (const line of reasonReportLines(run.reasons)) lines.push(`  사유 ${line}`);
    for (const n of run.notes) lines.push(`  · ${n}`);
    // 실패 줄은 상품 note 와 같은 사유를 다시 말하는 경우가 많다(제목 앞머리만 다르게 잘림) — 사유 부분이 같으면 한 번만 싣는다.
    const reasonOf = (line: string) => line.slice(line.indexOf(" — ") + 3);
    for (const f of run.failures) if (!run.notes.some((n) => reasonOf(n) === reasonOf(f))) lines.push(`  ! ${f}`);
  }
  for (const sk of r.skipped) lines.push(`[건너뜀] ${sk.keyword} — ${sk.why}`);
  for (const f of r.failures) lines.push(`! ${f}`);
  return lines;
}

/**
 * 이번 실행이 만든 초안(검수 대기)의 검수 준비 — 이 서버의 일괄 자동 채우기 API(POST /api/v2/drafts/autofill { prepare })를 부른다.
 * lib 가 app 쪽 함수를 직접 불러오지 않으려고 HTTP 로 부른다(instrumentation 에서 라우트 모듈을 불러오면 Edge 빌드가 깨졌다 2026-10-20).
 * Next 서버 안(PORT 가 있을 때)에서만 — 스크립트 실행(scripts/run-sourcing.mjs)에서는 아무것도 안 한다.
 */
export async function prepareTodaysDrafts(since: string): Promise<void> {
  const port = process.env.PORT;
  if (!port) return;
  const { DB_PATH } = await import("./db.ts");
  const ro = new DatabaseSync(DB_PATH, { readOnly: true });
  let ids: string[];
  try {
    ids = (ro.prepare("SELECT id FROM product_draft WHERE status IN ('draft','ai_reviewed') AND created_at >= ? ORDER BY created_at").all(since) as { id: string }[]).map((r) => r.id);
  } finally {
    ro.close();
  }
  if (!ids.length) return;
  const res = await fetch(`http://127.0.0.1:${port}/api/v2/drafts/autofill`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prepare: ids }),
    // 비전(사진 읽기)이 초안마다 수 분 — 넉넉히
    signal: AbortSignal.timeout(4 * 3600_000),
  });
  const j = (await res.json().catch(() => null)) as { ok?: boolean; prepared?: number; filled?: number; left?: number; reason?: string } | null;
  console.log(j?.ok ? `[draft-prep] 새 초안 ${j.prepared}건 검수 준비 — 채움 ${j.filled}칸 · 못 채움 ${j.left}칸` : `[draft-prep] 실패 — ${j?.reason ?? `HTTP ${res.status}`}`);
}

export interface StartOptions {
  trigger: string;
  /** 오늘 이미 돌았어도 다시 돈다 */
  force?: boolean;
  keywordLimit?: number;
  supplyFirstLimit?: number;
  take?: number;
  maxMinutes?: number;
}

/**
 * 백그라운드로 오늘 실행을 시작한다. 실제 의존성(lib/sourcingDeps.ts)과 실DB 를 쓴다.
 * 🔴 같은 날 두 번 돌지 않는다(폴더·DB 진실 기준). 수집이 돌고 있으면 시작하지 않는다 —
 *    같은 DB·같은 API 를 두 실행이 두드리면 둘 다 느려지고 도매꾹 429 가 난다.
 */
export async function startDailySourcing(options: StartOptions): Promise<{ ok: boolean; started: boolean; reason: string }> {
  const state = dailySourcingState();
  if (state.running) return { ok: true, started: false, reason: `이미 실행 중입니다 (${state.trigger} · ${state.startedAt})` };

  const { sourcingCollectionState } = await import("./sourcingCollectionState.ts");
  if (sourcingCollectionState.promise) return { ok: true, started: false, reason: "키워드 수집이 진행 중입니다 — 끝나면 자동으로 이어집니다" };

  const { DB_PATH } = await import("./db.ts");
  const { ensureSourcingDb } = await import("./sourcingCollector.ts");
  ensureSourcingDb();
  const date = localDate();
  const check = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    if (!options.force && ranToday(check, date)) {
      return { ok: true, started: false, reason: `오늘(${date}) 이미 완료했습니다 — 다시 돌리려면 force` };
    }
  } finally {
    check.close();
  }

  const { realDailyDeps } = await import("./sourcingDeps.ts");
  Object.assign(state, {
    running: true,
    date,
    trigger: options.trigger,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    current: null,
    result: null,
    error: null,
  });

  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA busy_timeout=5000");
  const runId = Number(
    db
      .prepare("INSERT INTO collect_run(tier, snapshot_date, seeds_total, started_at) VALUES('sourcing', ?, ?, ?)")
      .run(date, (options.keywordLimit ?? DEFAULT_KEYWORD_LIMIT) + (options.supplyFirstLimit ?? DEFAULT_SUPPLY_FIRST_LIMIT), state.startedAt!)
      .lastInsertRowid,
  );

  void (async () => {
    let note = "";
    let ok = 0;
    let failed = 0;
    let rows = 0;
    try {
      const result = await runDailySourcing(
        db,
        realDailyDeps(),
        {
          date,
          keywordLimit: options.keywordLimit,
          supplyFirstLimit: options.supplyFirstLimit,
          take: options.take,
          maxMinutes: options.maxMinutes,
        },
        (current) => {
          state.current = current;
        },
      );
      state.result = result;
      ok = result.runs.length;
      failed = result.skipped.length;
      rows = result.drafted;
      note = summarizeResult(result);
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      note = `${RUN_INTERRUPTED_MARK}${state.error}`;
    } finally {
      state.running = false;
      state.current = null;
      state.finishedAt = new Date().toISOString();
      try {
        db.prepare(
          "UPDATE collect_run SET seeds_ok=?, seeds_failed=?, rows_written=?, finished_at=?, error_text=? WHERE run_id=?",
        ).run(ok, failed, rows, state.finishedAt, note, runId);
      } finally {
        db.close();
      }
    }
    // 🔴 그날 만든 초안의 검수 준비 — 사진 문구 검사 · 공급사 상세 사진 읽기 · 빈 칸 채우기(대표님 2026-10-20 "빈칸만 한가득").
    //    이 서버의 일괄 자동 채우기 API 를 부른다(prepareTodaysDrafts) — 스크립트 실행(scripts/run-sourcing.mjs)에는 없다.
    await prepareTodaysDrafts(state.startedAt!).catch((error) => console.error(`[draft-prep] 실패 — ${error instanceof Error ? error.message : String(error)}`));
  })();

  return { ok: true, started: true, reason: `오늘(${date}) 소싱을 시작했습니다 (${options.trigger})` };
}
