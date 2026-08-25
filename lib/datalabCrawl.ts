import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "./paths";
import { ensureSourcingSchema } from "./sourcingSchema";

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
const THROTTLE_MS = 3_000;

/** 네이버 쇼핑 대분류 cid — 실측 확인: 50000008 응답이 생활/건강 키워드였다 */
export const DATALAB_CATEGORIES = [
  { cid: "50000000", name: "패션의류" },
  { cid: "50000001", name: "패션잡화" },
  { cid: "50000002", name: "화장품/미용" },
  { cid: "50000003", name: "디지털/가전" },
  { cid: "50000004", name: "가구/인테리어" },
  { cid: "50000005", name: "출산/육아" },
  { cid: "50000006", name: "식품" },
  { cid: "50000007", name: "스포츠/레저" },
  { cid: "50000008", name: "생활/건강" },
] as const;

export interface RankRow {
  rank: number;
  keyword: string;
  /** 직전 스냅샷 순위 — 없으면 신규 진입 */
  prevRank: number | null;
}

type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

const ymd = (d: Date) => d.toISOString().slice(0, 10);

// 일일 캐시 + 마지막 호출 시각 — 번들 분리에도 하나만 존재하게 globalThis 에 둔다
const STATE_KEY = Symbol.for("kaibra.datalabCrawl");
interface CrawlState {
  cache: Map<string, { rank: number; keyword: string }[]>;
  lastCallAt: number;
}
const g = globalThis as unknown as Record<symbol, CrawlState | undefined>;
const state: CrawlState = (g[STATE_KEY] ??= { cache: new Map(), lastCallAt: 0 });

async function crawlRanks(cid: string): Promise<Result<{ rank: number; keyword: string }[]>> {
  const today = new Date();
  const cacheKey = `${ymd(today)}:${cid}`;
  const hit = state.cache.get(cacheKey);
  if (hit) return { ok: true, data: hit };

  // 호출 간격 유지 — 버튼 연타·카테고리 순회가 폭주가 되지 않게
  const wait = state.lastCallAt + THROTTLE_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  state.lastCallAt = Date.now();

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
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      },
      body: new URLSearchParams({
        cid,
        timeUnit: "date",
        startDate: ymd(start),
        endDate: ymd(today),
        page: "1",
        count: "20",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return {
      ok: false,
      reason: `데이터랩 연결 실패 — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const text = await response.text();
  if (!response.ok) {
    return { ok: false, reason: `데이터랩 응답 ${response.status} — 차단됐을 수 있습니다` };
  }
  let json: { ranks?: { rank?: number; keyword?: string }[]; returnCode?: number };
  try {
    json = JSON.parse(text);
  } catch {
    // HTML 이 오면 차단/로그인 페이지다 — 실측 계약(JSON)과 다르면 그대로 말한다
    return { ok: false, reason: `데이터랩이 JSON 이 아닌 응답을 보냈습니다(차단 가능) — ${text.slice(0, 80)}` };
  }
  const ranks = (json.ranks ?? [])
    .filter((r): r is { rank: number; keyword: string } =>
      Boolean(typeof r.rank === "number" && r.keyword),
    )
    .map((r) => ({ rank: r.rank, keyword: r.keyword.trim() }));
  if (ranks.length === 0) {
    return { ok: false, reason: `데이터랩 랭킹이 비어 있습니다(returnCode ${json.returnCode ?? "?"})` };
  }
  state.cache.set(cacheKey, ranks);
  return { ok: true, data: ranks };
}

/**
 * 카테고리 인기검색어 + 직전 스냅샷 대비 순위 변화.
 * 오늘 크롤 결과를 DB(datalab_rank)에 남겨 내일의 "변화" 기준이 되게 한다.
 */
export async function categoryRanks(cid: string): Promise<
  Result<{ category: string; date: string; rows: RankRow[] }>
> {
  const category = DATALAB_CATEGORIES.find((c) => c.cid === cid)?.name;
  if (!category) return { ok: false, reason: `모르는 카테고리 cid 입니다 — ${cid}` };

  const crawled = await crawlRanks(cid);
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
    for (const r of crawled.data) upsert.run(today, cid, category, r.rank, r.keyword);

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
