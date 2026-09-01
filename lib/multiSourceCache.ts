import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "./paths.ts";
import { ensureSourcingSchema } from "./sourcingSchema.ts";
import type { MultiSourcePayload, SourceItem } from "./multiSource.ts";

function open(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

export function sourceCacheKey(input: {
  keyword: string;
  overseasKeyword: string;
  mode: MultiSourcePayload["mode"];
}): string {
  return JSON.stringify([
    input.mode,
    input.keyword.trim().toLocaleLowerCase("ko"),
    input.overseasKeyword.trim().toLocaleLowerCase("en"),
  ]);
}

export function readSourceCache(cacheKey: string): MultiSourcePayload | null {
  const db = open();
  try {
    db.prepare("DELETE FROM source_crawl_cache WHERE expires_at <= ?").run(new Date().toISOString());
    const row = db
      .prepare(
        `SELECT payload_json FROM source_crawl_cache
         WHERE cache_key=? AND expires_at>?`,
      )
      .get(cacheKey, new Date().toISOString()) as { payload_json: string } | undefined;
    if (!row) return null;
    const payload = JSON.parse(row.payload_json) as MultiSourcePayload;
    return { ...payload, cached: true };
  } catch {
    db.prepare("DELETE FROM source_crawl_cache WHERE cache_key=?").run(cacheKey);
    return null;
  } finally {
    db.close();
  }
}

export function writeSourceCache(cacheKey: string, payload: MultiSourcePayload, ttlMs: number): void {
  const db = open();
  try {
    db.prepare(
      `INSERT INTO source_crawl_cache(
         cache_key,keyword,mode,payload_json,collected_at,expires_at
       ) VALUES(?,?,?,?,?,?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json=excluded.payload_json,
         collected_at=excluded.collected_at,
         expires_at=excluded.expires_at`,
    ).run(
      cacheKey,
      payload.keyword,
      payload.mode,
      JSON.stringify({ ...payload, cached: false }),
      payload.collectedAt,
      new Date(Date.now() + ttlMs).toISOString(),
    );
  } finally {
    db.close();
  }
}

/** 처음 본 상품을 영속 기록해 ExtendedDataCrawler의 신상품 등록 속도 지표를 재시작 후에도 계산한다. */
export function recordSourceItems(keyword: string, items: SourceItem[], seenAt: string): void {
  if (!items.length) return;
  const db = open();
  try {
    const upsert = db.prepare(
      `INSERT INTO source_product_seen(keyword,platform,item_id,title,payload_json,first_seen,last_seen)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(keyword,platform,item_id) DO UPDATE SET
         title=excluded.title,payload_json=excluded.payload_json,last_seen=excluded.last_seen`,
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of items) {
        upsert.run(keyword, item.platform, item.id, item.title, JSON.stringify(item), seenAt, seenAt);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

/** 검색 결과에서 선택한 판매 상품의 구조화 스냅샷을 내부 분석 화면에 복원한다. */
export function sourceProductSnapshot(input: {
  keyword: string;
  platform: string;
  itemId: string;
}): { item: SourceItem; firstSeen: string; lastSeen: string } | null {
  const db = open();
  try {
    const row = db
      .prepare(
        `SELECT payload_json, first_seen, last_seen
         FROM source_product_seen
         WHERE keyword=? AND platform=? AND item_id=?`,
      )
      .get(input.keyword, input.platform, input.itemId) as
      | { payload_json: string | null; first_seen: string; last_seen: string }
      | undefined;
    let payloadJson = row?.payload_json ?? null;
    // 이 열이 생기기 전에 수집된 설치본 데이터는 캐시 본문에서 한 번 더 복원한다.
    if (!payloadJson) {
      const cached = db
        .prepare(
          `SELECT payload_json FROM source_crawl_cache
           WHERE keyword=? ORDER BY collected_at DESC LIMIT 12`,
        )
        .all(input.keyword) as unknown as { payload_json: string }[];
      for (const value of cached) {
        try {
          const parsed = JSON.parse(value.payload_json) as MultiSourcePayload;
          const found = parsed.items?.find(
            (item) => item.platform === input.platform && item.id === input.itemId,
          );
          if (found) {
            payloadJson = JSON.stringify(found);
            break;
          }
        } catch {
          // 손상된 캐시 한 건은 건너뛰고 다음 스냅샷을 확인한다.
        }
      }
    }
    if (!payloadJson) return null;
    const item = JSON.parse(payloadJson) as SourceItem;
    if (!item.id || !item.title || item.platform !== input.platform) return null;
    return {
      item,
      firstSeen: row?.first_seen ?? item.collectedAt,
      lastSeen: row?.last_seen ?? item.collectedAt,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export function newProductVelocity(keyword: string, days = 7): {
  일평균_신상품: number;
  최대_신상품: number;
  트렌드: string;
  상세: Array<{ date: string; new_products: number }>;
} {
  const db = open();
  try {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const rows = db
      .prepare(
        `SELECT substr(first_seen,1,10) AS date, COUNT(*) AS new_products
         FROM source_product_seen
         WHERE keyword=? AND first_seen>=?
         GROUP BY substr(first_seen,1,10)
         ORDER BY date`,
      )
      .all(keyword, since) as unknown as Array<{ date: string; new_products: number }>;
    if (!rows.length) {
      return { 일평균_신상품: 0, 최대_신상품: 0, 트렌드: "데이터 부족", 상세: [] };
    }
    const values = rows.map((row) => Number(row.new_products));
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    let trend = "데이터 부족";
    if (values.length >= 2) {
      const recent = values.slice(-3).reduce((sum, value) => sum + value, 0) / Math.min(3, values.length);
      const earlier = values.slice(0, 3).reduce((sum, value) => sum + value, 0) / Math.min(3, values.length);
      if (recent > earlier * 1.5) trend = "급증";
      else if (recent > earlier) trend = "증가";
      else if (recent < earlier * 0.5) trend = "급감";
      else trend = "안정";
    }
    return {
      일평균_신상품: Math.round(average * 10) / 10,
      최대_신상품: Math.max(...values),
      트렌드: trend,
      상세: rows,
    };
  } finally {
    db.close();
  }
}
