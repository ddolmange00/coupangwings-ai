import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "./paths.ts";
import { ensureSourcingSchema } from "./sourcingSchema.ts";
import {
  isDatalabCid,
  parseDatalabCategoryNode,
  type DatalabCategoryContext,
  type DatalabCategoryNode,
} from "./datalabCategories.ts";
export { DATALAB_CATEGORIES } from "./datalabCategories.ts";

/**
 * 네이버 데이터랩 쇼핑인사이트 **인기검색어 랭킹** — 유행 신호의 출처.
 *
 * 오픈API 키가 사라져(2026-08-17) 데이터랩 웹사이트가 자체적으로 쓰는 XHR 엔드포인트를
 * 직접 부른다. 요청·응답 형태는 실측으로 확정했다(2026-08-17: cid=50000008 →
 * {"ranks":[{"rank":1,"keyword":"텀블러"},…]} 정상 수신).
 *
 * ⚠️ robots.txt 는 이 경로 수집을 불허한다(Disallow: /) — 차단 리스크가 0이 아니다.
 *    그래서 ①카테고리당 하루 1회 일일 캐시 ②호출 간 3초 간격 ③사유 있는 실패 표면화로
 *    호출량을 사람 1명이 웹을 보는 수준 밑으로 유지한다. 차단되면 기능이 사유와 함께
 *    죽을 뿐 앱의 다른 부분에는 영향이 없다.
 */

const ENDPOINT = "https://datalab.naver.com/shoppingInsight/getCategoryKeywordRank.naver";
const CATEGORY_ENDPOINT = "https://datalab.naver.com/shoppingInsight/getCategory.naver";
const THROTTLE_MS = 3_000;
const CATEGORY_CACHE_MS = 24 * 60 * 60 * 1000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

/**
 * 인기검색어 한 쪽의 크기와 최대 쪽수 — 네이버 화면이 한 분야에 500위까지 보여 준다.
 * 실측(2026-09-24, cid=50000008): page=25 → 481~500위 20건, page=26 → `ranks: []`(returnCode 0).
 */
export const RANK_PAGE_SIZE = 20;
export const RANK_MAX_PAGES = 25;

export interface RankRow {
  rank: number;
  keyword: string;
  /** 직전 스냅샷 순위 — 없으면 신규 진입 */
  prevRank: number | null;
}

/**
 * halt = 차단·형식 변경이 의심되는 실패(연결·HTTP 오류·JSON 아님·returnCode 가 0 이 아님·순위/키워드가 빠진 행·
 * 순위가 쪽 번호와 어긋남·목표 순위 전에 빈 쪽).
 * 분야를 순회하는 배치는 이 실패를 만나면 사유를 남기고 그 자리에서 멈춘다 — 다음 분야로 넘어가 호출을 더 쌓지 않는다.
 */
type Result<T> = { ok: true; data: T } | { ok: false; reason: string; halt?: boolean };

/**
 * 호출 간격 유지 — 랭킹 조회와 배치의 분야 조회가 같은 간격을 나눠 쓴다(버튼 연타·분야 순회가 폭주가 되지 않게).
 * 🔴 직렬 큐다: 앞 호출의 차례(대기 + 시각 기록)가 끝난 뒤에 다음 호출이 간격을 잰다. 확인과 기록 사이에 await 가 있어
 *    큐 없이 두면 동시에 들어온 두 호출이 같은 lastCallAt 을 읽고 함께 나간다.
 */
function throttle(): Promise<void> {
  const turn = state.gate.then(async () => {
    const wait = state.lastCallAt + THROTTLE_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    state.lastCallAt = Date.now();
  });
  state.gate = turn;
  return turn;
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

// 일일 캐시 + 마지막 호출 시각 — 번들 분리에도 하나만 존재하게 globalThis 에 둔다
const STATE_KEY = Symbol.for("kaibra.datalabCrawl");
interface CrawlState {
  cache: Map<string, { rank: number; keyword: string }[]>;
  categories: Map<string, { expiresAt: number; data: DatalabCategoryNode }>;
  lastCallAt: number;
  /** throttle 직렬 큐의 꼬리 — 다음 호출은 이것이 끝난 뒤 간격을 잰다 */
  gate: Promise<void>;
}
const g = globalThis as unknown as Record<symbol, CrawlState | undefined>;
const state: CrawlState = (g[STATE_KEY] ??= {
  cache: new Map(),
  categories: new Map(),
  lastCallAt: 0,
  gate: Promise.resolve(),
});
// 개발 중 hot reload로 예전 전역 객체가 남아 있어도 새 캐시 필드를 복구한다.
state.categories ??= new Map();
state.gate ??= Promise.resolve();

/**
 * 네이버 쇼핑의 실제 4단계 분야 계보. 광고 연관어로 카테고리를 추정하지 않는다.
 * paced = 분야를 연달아 부르는 배치(분야 사전 — lib/categoryDiscovery.ts)의 호출 — 호출 간격(THROTTLE_MS)을 지킨다.
 * 화면의 즉석 조회(/api/datalab-categories·/api/datalab-rank)는 간격 없이 부른다(분야당 하루 캐시) — 화면을 3초씩 붙잡지 않는다.
 */
export async function categoryNode(
  categoryCid: string,
  options: { paced?: boolean } = {},
): Promise<Result<DatalabCategoryNode>> {
  if (!isDatalabCid(categoryCid)) {
    return { ok: false, reason: `올바르지 않은 네이버 분야 cid 입니다 — ${categoryCid}` };
  }
  const hit = state.categories.get(categoryCid);
  if (hit && hit.expiresAt > Date.now()) return { ok: true, data: hit.data };

  if (options.paced) await throttle();
  let response: globalThis.Response;
  try {
    response = await fetch(`${CATEGORY_ENDPOINT}?cid=${encodeURIComponent(categoryCid)}`, {
      headers: {
        Referer: "https://datalab.naver.com/shoppingInsight/sCategory.naver",
        "User-Agent": USER_AGENT,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return {
      ok: false,
      reason: `네이버 분야 연결 실패 — ${error instanceof Error ? error.message : String(error)}`,
      halt: true,
    };
  }
  const body = await response.text();
  if (!response.ok) {
    return { ok: false, reason: `네이버 분야 응답 ${response.status} — 차단됐을 수 있습니다`, halt: true };
  }
  try {
    const data = parseDatalabCategoryNode(JSON.parse(body));
    state.categories.set(categoryCid, { expiresAt: Date.now() + CATEGORY_CACHE_MS, data });
    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      reason: `네이버 분야 응답 해석 실패 — ${error instanceof Error ? error.message : String(error)}`,
      halt: true,
    };
  }
}

/** 현재 분야의 자식, 말단이면 같은 부모의 형제를 돌려 관련 선택지만 유지한다. */
export async function categoryContext(categoryCid: string): Promise<Result<DatalabCategoryContext>> {
  const current = await categoryNode(categoryCid);
  if (!current.ok) return current;
  if (current.data.children.length > 0 || current.data.pid === "-1") {
    return {
      ok: true,
      data: { node: current.data, branches: current.data.children, branchKind: "children" },
    };
  }
  const parent = await categoryNode(current.data.pid);
  if (!parent.ok) return parent;
  return {
    ok: true,
    data: { node: current.data, branches: parent.data.children, branchKind: "siblings" },
  };
}

/** 인기검색어 한 쪽. 쪽이 비면(마지막 쪽 다음) 빈 배열 — 실패가 아니다. */
async function crawlRankPage(cid: string, page: number): Promise<Result<{ rank: number; keyword: string }[]>> {
  const today = new Date();
  const cacheKey = `${ymd(today)}:${cid}:${page}`;
  const hit = state.cache.get(cacheKey);
  if (hit) return { ok: true, data: hit };

  await throttle();

  const start = new Date(today);
  start.setDate(start.getDate() - 7);
  let response: globalThis.Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Referer: "https://datalab.naver.com/shoppingInsight/sCategory.naver",
        Origin: "https://datalab.naver.com",
        "User-Agent": USER_AGENT,
      },
      body: new URLSearchParams({
        cid,
        timeUnit: "date",
        startDate: ymd(start),
        endDate: ymd(today),
        page: String(page),
        count: String(RANK_PAGE_SIZE),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return {
      ok: false,
      reason: `데이터랩 연결 실패 — ${error instanceof Error ? error.message : String(error)}`,
      halt: true,
    };
  }
  const text = await response.text();
  if (!response.ok) {
    return { ok: false, reason: `데이터랩 응답 ${response.status} — 차단됐을 수 있습니다`, halt: true };
  }
  let json: { ranks?: unknown; returnCode?: unknown };
  try {
    json = JSON.parse(text) ?? {};
  } catch {
    // HTML 이 오면 차단/로그인 페이지다 — 실측 계약(JSON)과 다르면 그대로 말한다
    return { ok: false, reason: `데이터랩이 JSON 이 아닌 응답을 보냈습니다(차단 가능) — ${text.slice(0, 80)}`, halt: true };
  }
  // 실측 계약(2026-09-24): 정상 응답은 returnCode 0. 내용만 비운 차단(`{"returnCode":1,"ranks":[]}` 같은)을 빈 쪽으로 읽으면
  // 마지막 쪽으로 오인해 "다 받았다"가 된다 — 0 이 아니면 쪽 내용과 무관하게 멈춘다.
  if (json.returnCode !== 0) {
    return {
      ok: false,
      reason: `데이터랩 ${page}쪽 응답의 returnCode 가 0 이 아닙니다(${JSON.stringify(json.returnCode) ?? "없음"}) — 차단·형식 변경 가능`,
      halt: true,
    };
  }
  if (!Array.isArray(json.ranks)) {
    return { ok: false, reason: `데이터랩 응답에 ranks 배열이 없습니다(형식 변경 가능, returnCode 0)`, halt: true };
  }
  const raw = json.ranks as unknown[];
  const ranks = raw
    .filter((r): r is { rank: number; keyword: string } => {
      const row = r as { rank?: unknown; keyword?: unknown } | null;
      return (
        typeof row === "object" && row !== null &&
        typeof row.rank === "number" && typeof row.keyword === "string" && row.keyword.trim() !== ""
      );
    })
    .map((r) => ({ rank: r.rank, keyword: r.keyword.trim() }));
  // 순위·키워드가 빠진 행을 조용히 걸러 내면 키 이름이 바뀐 응답이 "빈 랭킹"이 되고, 한 건만 비어도 19건 쪽이 마지막 쪽으로 읽힌다.
  if (ranks.length !== raw.length) {
    return {
      ok: false,
      reason: `데이터랩 ${page}쪽 ${raw.length}건 중 ${raw.length - ranks.length}건에 순위·키워드가 없습니다(형식 변경 가능)`,
      halt: true,
    };
  }
  // 쪽 번호와 순위가 맞아야 한다(2쪽 = 21위부터). 어긋나면 쪽 넘김 계약이 바뀐 것이다.
  const firstRank = (page - 1) * RANK_PAGE_SIZE + 1;
  if (ranks.length > 0 && ranks[0].rank !== firstRank) {
    return {
      ok: false,
      reason: `데이터랩 ${page}쪽이 ${firstRank}위가 아니라 ${ranks[0].rank}위부터 옵니다(쪽 넘김 형식 변경 가능)`,
      halt: true,
    };
  }
  state.cache.set(cacheKey, ranks);
  return { ok: true, data: ranks };
}

/**
 * 1쪽부터 `pages` 쪽까지 — 한 쪽이 20건보다 적으면(마지막 쪽) 거기서 멈춘다. 1쪽이 비면 사유.
 * 🔴 2쪽 이상에서 빈 쪽이 오면 멈춘다(halt): 앞 쪽이 꽉 찼는데 목표 순위(pages × 20)에 못 미친 채 끊긴 것이라
 *    내용만 비운 차단일 수 있다. 성공으로 적으면 분야 사전 배치가 그 분야를 7일 동안 다시 받지 않는다.
 */
async function crawlRanks(cid: string, pages: number): Promise<Result<{ rank: number; keyword: string }[]>> {
  const all: { rank: number; keyword: string }[] = [];
  for (let page = 1; page <= pages; page += 1) {
    const got = await crawlRankPage(cid, page);
    if (!got.ok) return got;
    if (got.data.length === 0) {
      if (page === 1) return { ok: false, reason: "데이터랩 랭킹이 비어 있습니다" };
      return {
        ok: false,
        reason:
          `데이터랩 ${page}쪽이 비었습니다 — ${all.at(-1)?.rank ?? 0}위에서 끊겨 목표 ${pages * RANK_PAGE_SIZE}위에 못 미칩니다` +
          "(내용만 비운 차단 의심)",
        halt: true,
      };
    }
    all.push(...got.data);
    if (got.data.length < RANK_PAGE_SIZE) break;
  }
  return { ok: true, data: all };
}

/**
 * 카테고리 인기검색어 + 직전 스냅샷 대비 순위 변화.
 * 오늘 크롤 결과를 DB(datalab_rank)에 남겨 내일의 "변화" 기준이 되게 한다.
 */
export async function categoryRanks(
  cid: string,
  options: {
    /** 받을 쪽 수(쪽당 20위). 화면의 즉석 조회는 1쪽, 분야 사전 배치는 RANK_MAX_PAGES(500위) */
    pages?: number;
    /** 분야 사전 배치의 호출 — 분야 조회(categoryNode)도 호출 간격을 지킨다. 랭킹 쪽 조회는 늘 간격을 지킨다. */
    paced?: boolean;
  } = {},
): Promise<Result<{ category: string; date: string; rows: RankRow[] }>> {
  const metadata = await categoryNode(cid, { paced: options.paced });
  if (!metadata.ok) return metadata;
  if (!metadata.data.rankAvailable) {
    return { ok: false, reason: `${metadata.data.fullPath} 분야는 네이버 인기검색어를 제공하지 않습니다` };
  }
  const category = metadata.data.fullPath;

  const pages = Math.min(RANK_MAX_PAGES, Math.max(1, Math.floor(options.pages ?? 1)));
  const crawled = await crawlRanks(cid, pages);
  if (!crawled.ok) return crawled;

  const today = ymd(new Date());
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    ensureSourcingSchema(db);
    db.exec("PRAGMA busy_timeout=5000");
    const upsert = db.prepare(
      `INSERT OR REPLACE INTO datalab_rank(snapshot_date, cid, category, rank, keyword)
       VALUES(?, ?, ?, ?, ?)`,
    );
    // 500위(25쪽)면 행이 25배 — 한 트랜잭션으로 적는다.
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const r of crawled.data) upsert.run(today, cid, category, r.rank, r.keyword);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    // 직전 스냅샷(오늘 이전 가장 최근 날짜)의 순위로 변화를 계산한다
    const prevDate = db
      .prepare(
        `SELECT MAX(snapshot_date) AS d FROM datalab_rank WHERE cid=? AND snapshot_date < ?`,
      )
      .get(cid, today) as { d: string | null };
    const prev = new Map<string, number>();
    if (prevDate.d) {
      const rows = db
        .prepare(`SELECT rank, keyword FROM datalab_rank WHERE cid=? AND snapshot_date=?`)
        .all(cid, prevDate.d) as { rank: number; keyword: string }[];
      for (const r of rows) prev.set(r.keyword, r.rank);
    }
    return {
      ok: true,
      data: {
        category,
        date: today,
        rows: crawled.data.map((r) => ({
          rank: r.rank,
          keyword: r.keyword,
          prevRank: prev.get(r.keyword) ?? null,
        })),
      },
    };
  } finally {
    db.close();
  }
}
