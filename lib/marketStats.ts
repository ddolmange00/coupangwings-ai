import type { DatabaseSync } from "node:sqlite";
import { NAVER_REVIEW_SOURCES } from "./marketSources.ts";
import { regularOfferIssue } from "./marketOffer.ts";

/**
 * 키워드별 **시장 통계 요약** — 등급 산식의 판매 흔적·가격대 축이 읽는 자리.
 *
 * 두 소비자(lib/keywordResolve.ts 화면 채점 · lib/sourcingRun.ts 자동 키워드 선택)가 같은 값을 봐야
 * "화면이 A 라 한 것"과 "자동화가 고른 것"이 어긋나지 않는다 — 그래서 SQL 은 여기 한 벌이다.
 *
 * 값의 뜻:
 *   medianPrice  = market_price 최신 스냅샷의 중앙값(네이버 공급자·다나와 우선, smartstore 분리표는 제외)
 *   reviewMedian = market_item 최신 스냅샷 중 리뷰 수가 **있는** 상품들의 리뷰 중앙값.
 *                  다나와와 네이버의 리뷰 척도를 혼합하지 않고 네이버 공급자의 관측만 사용한다.
 *                  null 은 "모름"이지 "경쟁 없음"이 아니다 — 산식이 분모에서 뺀다.
 */
export interface MarketStats {
  medianPrice: number | null;
  reviewMedian: number | null;
  /** 리뷰 중앙값을 낸 표본 수 */
  reviewSamples: number;
  asOf: string | null;
  priceNote?: string;
  reviewNote?: string;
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

export function readMarketStats(db: DatabaseSync, keywords: string[], asOf?: string): Map<string, MarketStats> {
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
    const quoteKeys: { keyword: string; source: string; date: string }[] = [];
    if (prices) {
      const rows = db
        .prepare(
          `SELECT keyword, median, source, snapshot_date
             FROM market_price mp
            WHERE keyword IN (${marks})
              AND source <> 'smartstore'
               AND snapshot_date = (SELECT MAX(snapshot_date) FROM market_price p2 WHERE p2.keyword = mp.keyword AND p2.source <> 'smartstore' AND p2.snapshot_date <= ?)
            ORDER BY CASE WHEN source LIKE '%naver%' THEN 0 ELSE 1 END`,
        )
        .all(...batch, asOf ?? "9999-12-31") as { keyword: string; median: number; source: string; snapshot_date: string }[];
      for (const row of rows) {
        if (out.has(row.keyword)) continue; // 네이버 공급자 행이 먼저 온다 — 첫 행이 우선
        out.set(row.keyword, { medianPrice: row.median > 0 ? row.median : null, reviewMedian: null, reviewSamples: 0, asOf: row.snapshot_date });
        quoteKeys.push({ keyword: row.keyword, source: row.source, date: row.snapshot_date });
      }
    }
    if (items) {
      // 이전 집계에 렌탈/중고가 섞였는지 같은 출처·날짜 원본으로 확인한다. 운영 집계 행은 쓰지 않는다.
      if (quoteKeys.length) {
        const quoted = db.prepare(`SELECT keyword,name,price FROM market_item
          WHERE (keyword,source,snapshot_date) IN (VALUES ${quoteKeys.map(() => "(?,?,?)").join(",")})`)
          .all(...quoteKeys.flatMap((key) => [key.keyword, key.source, key.date])) as { keyword: string; name: string; price: number }[];
        const byKeyword = new Map<string, { regular: number[]; excluded: number }>();
        for (const row of quoted) {
          const group = byKeyword.get(row.keyword) ?? { regular: [], excluded: 0 };
          if (regularOfferIssue(row.name)) group.excluded++;
          else if (Number.isFinite(row.price) && row.price > 0) group.regular.push(row.price);
          byKeyword.set(row.keyword, group);
        }
        for (const [keyword, group] of byKeyword) {
          if (!group.excluded) continue;
          group.regular.sort((a, b) => a - b);
          out.get(keyword)!.medianPrice = group.regular.length >= 3 ? group.regular[Math.floor((group.regular.length - 1) * 0.5)] : null;
          out.get(keyword)!.priceNote = `판매 조건이 다른 ${group.excluded}건 제외 · 일반 구매가 표본 ${group.regular.length}건${group.regular.length < 3 ? " — 최소 3건 미달" : "으로 재계산"}`;
        }
      }
      const rows = db
        .prepare(
          `SELECT keyword, name, product_id, review_count
             FROM market_item mi
            WHERE keyword IN (${marks})
              AND review_count IS NOT NULL
               AND source IN (${NAVER_REVIEW_SOURCES.map((s) => `'${s}'`).join(",")})
               AND snapshot_date = (SELECT MAX(snapshot_date) FROM market_item m2 WHERE m2.keyword = mi.keyword AND m2.review_count IS NOT NULL
                 AND m2.source IN (${NAVER_REVIEW_SOURCES.map((s) => `'${s}'`).join(",")}) AND m2.snapshot_date <= ?)`,
        )
        .all(...batch, asOf ?? "9999-12-31") as { keyword: string; name: string; product_id: string | null; review_count: number }[];
      const grouped = new Map<string, Map<string, number>>();
      const reviewExcluded = new Map<string, number>();
      for (const [index, row] of rows.entries()) {
        const counts = grouped.get(row.keyword) ?? new Map<string, number>();
        grouped.set(row.keyword, counts);
        if (regularOfferIssue(row.name)) {
          reviewExcluded.set(row.keyword, (reviewExcluded.get(row.keyword) ?? 0) + 1);
          continue;
        }
        // 같은 nvMid가 제목만 달라 여러 줄이어도 한 상품이다(판매 속도·과열과 같은 규칙).
        const id = row.product_id ? `id:${row.product_id}` : `anonymous:${index}`;
        counts.set(id, Math.max(counts.get(id) ?? 0, row.review_count));
        grouped.set(row.keyword, counts);
      }
      for (const [keyword, byProduct] of grouped) {
        const counts = [...byProduct.values()];
        const prev = out.get(keyword) ?? { medianPrice: null, reviewMedian: null, reviewSamples: 0, asOf: null };
        out.set(keyword, { ...prev, reviewMedian: median(counts), reviewSamples: counts.length,
          ...(reviewExcluded.has(keyword) ? { reviewNote: `리뷰 근거에서 판매 조건이 다른 ${reviewExcluded.get(keyword)}건 제외` } : {}),
        });
      }
    }
  }
  return out;
}
