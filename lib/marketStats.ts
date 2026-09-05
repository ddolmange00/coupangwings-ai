import type { DatabaseSync } from "node:sqlite";

/**
 * 키워드별 **시장 통계 요약** — 등급 산식의 진입 장벽·가격대 축이 읽는 자리.
 *
 * 두 소비자(lib/keywordResolve.ts 화면 채점 · lib/sourcingRun.ts 자동 키워드 선택)가 같은 값을 봐야
 * "화면이 A 라 한 것"과 "자동화가 고른 것"이 어긋나지 않는다 — 그래서 SQL 은 여기 한 벌이다.
 *
 * 값의 뜻:
 *   medianPrice  = market_price 최신 스냅샷의 중앙값(네이버 공급자·다나와 우선, smartstore 분리표는 제외)
 *   reviewMedian = market_item 최신 스냅샷 중 리뷰 수가 **있는** 상품들의 리뷰 중앙값.
 *                  🔴 다나와는 리뷰를 안 주므로(실측 352,843행 전부 NULL) 네이버 공급자로 수집된 키워드에만 값이 있다.
 *                  null 은 "모름"이지 "경쟁 없음"이 아니다 — 산식이 분모에서 뺀다.
 */
export interface MarketStats {
  medianPrice: number | null;
  reviewMedian: number | null;
  /** 리뷰 중앙값을 낸 표본 수 */
  reviewSamples: number;
  asOf: string | null;
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export function readMarketStats(db: DatabaseSync, keywords: string[]): Map<string, MarketStats> {
  const out = new Map<string, MarketStats>();
  const unique = [...new Set(keywords.filter(Boolean))];
  if (unique.length === 0) return out;
  const prices = hasTable(db, "market_price");
  const items = hasTable(db, "market_item");
  if (!prices && !items) return out;
  const CHUNK = 400;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const batch = unique.slice(i, i + CHUNK);
    const marks = batch.map(() => "?").join(",");
    if (prices) {
      const rows = db
        .prepare(
          `SELECT keyword, median, source, snapshot_date
             FROM market_price mp
            WHERE keyword IN (${marks})
              AND source <> 'smartstore'
              AND snapshot_date = (SELECT MAX(snapshot_date) FROM market_price p2 WHERE p2.keyword = mp.keyword AND p2.source <> 'smartstore')
            ORDER BY CASE WHEN source LIKE '%naver%' THEN 0 ELSE 1 END`,
        )
        .all(...batch) as { keyword: string; median: number; source: string; snapshot_date: string }[];
      for (const row of rows) {
        if (out.has(row.keyword)) continue; // 네이버 공급자 행이 먼저 온다 — 첫 행이 우선
        out.set(row.keyword, { medianPrice: row.median > 0 ? row.median : null, reviewMedian: null, reviewSamples: 0, asOf: row.snapshot_date });
      }
    }
    if (items) {
      const rows = db
        .prepare(
          `SELECT keyword, review_count
             FROM market_item mi
            WHERE keyword IN (${marks})
              AND review_count IS NOT NULL
              AND snapshot_date = (SELECT MAX(snapshot_date) FROM market_item m2 WHERE m2.keyword = mi.keyword AND m2.review_count IS NOT NULL)`,
        )
        .all(...batch) as { keyword: string; review_count: number }[];
      const grouped = new Map<string, number[]>();
      for (const row of rows) grouped.set(row.keyword, [...(grouped.get(row.keyword) ?? []), row.review_count]);
      for (const [keyword, counts] of grouped) {
        const prev = out.get(keyword) ?? { medianPrice: null, reviewMedian: null, reviewSamples: 0, asOf: null };
        out.set(keyword, { ...prev, reviewMedian: median(counts), reviewSamples: counts.length });
      }
    }
  }
  return out;
}
