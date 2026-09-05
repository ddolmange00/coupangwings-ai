import type { DatabaseSync } from "node:sqlite";
import { keywordShape } from "./grade.ts";

/**
 * 공급-퍼스트 후보 생성 — **도매에서 잘 팔리는 물건에서 출발해 "이 물건이 팔릴 키워드"를 역추적**한다.
 *
 * 대표님 지시(2026-09-03): 키워드-퍼스트(수요에서 출발)와 공급-퍼스트(도매 신상·베스트에서 출발)를
 * **둘 다** 한다. 🔴 후보 생성기만 둘이고, 그 뒤 4관문·초안·검수·승인은 하나다(lib/dailySourcing.ts) —
 * 각자 파이프라인을 갖게 두면 이원화다.
 *
 * 방법: 활성 시드(소주제)마다 도매매 **인기순**(so=ha, 공식 문서 확인) 상위 매물의 제목을 받아
 * 토큰·인접 토큰쌍을 만들고, 그것을 **오늘 스냅샷의 실측 키워드**(keyword_daily)와 맞춘다.
 * 도매 제목의 말이 검색되는 말과 겹칠 때만 후보가 된다 — 도매가 붙인 이름을 그대로 믿지 않는다.
 */

export interface SupplyFirstCandidate {
  keyword: string;
  /** 오늘 스냅샷 월 검색량 */
  volume: number;
  /** 어느 시드의 인기 매물에서 나왔나 */
  seed: string;
  /** 그 시드의 인기 매물 몇 건의 제목에 등장했나 */
  hits: number;
  /** hits × log10(volume) — 도매에서 반복 등장하고 수요도 있는 순 */
  score: number;
}

export type PopularSearch = (
  seed: string,
) => Promise<{ ok: true; data: { items: { title: string }[] } } | { ok: false; reason: string }>;

/** 등록 상품이 잘 나오는 시드부터 — last_yield(마지막 수집 연관어 수) 내림차순. */
export function activeSeedsForSupplyFirst(db: DatabaseSync, limit = 8): string[] {
  const rows = db
    .prepare(
      `SELECT seed FROM seed_universe WHERE active=1
       ORDER BY COALESCE(last_yield, 0) DESC, tries ASC, seed LIMIT ?`,
    )
    .all(limit) as { seed: string }[];
  return rows.map((r) => r.seed);
}

const PROMO =
  /^(특가|초특가|최저가|무료배송|무배|당일발송|당일출고|국내발송|사은품|증정|이벤트|세일|할인|정품|신상|신상품|신제품|묶음|도매|대박|인기|추천|핫딜|본사|공식|한정|리뉴얼|업그레이드|택배|배송|국산|수입|중국산|1\+1|2\+1)$/;

/**
 * 제목 → 후보 토큰. 한 제목 안에서는 같은 토큰을 한 번만 센다(제목 하나가 반복해서 밀어올리지 않게).
 * 인접 토큰쌍을 붙인 것("캠핑 의자" → "캠핑의자")도 넣는다 — 검색어는 대개 붙여 쓴다.
 */
export function titleTokens(title: string): Set<string> {
  const tokens = title
    .replace(/[\[\](){}【】〈〉<>「」『』]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && t.length <= 12 && !PROMO.test(t) && !/^\d+$/.test(t));
  const out = new Set<string>();
  for (let i = 0; i < tokens.length; i += 1) {
    out.add(tokens[i]);
    if (i + 1 < tokens.length) {
      const pair = tokens[i] + tokens[i + 1];
      if (pair.length <= 14) out.add(pair);
    }
  }
  return out;
}

/** 여러 제목의 토큰 빈도 — 제목당 1회 */
export function tokenHits(titles: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const title of titles) {
    for (const token of titleTokens(title)) counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

/**
 * 토큰들을 오늘 스냅샷의 실측 키워드와 맞춘다.
 * 🔴 부적합 판정(is_product=0 · sourcing_fit=0)은 뺀다. 미판정(NULL)은 통과 — 규칙(keywordShape)이 한 번 더 거른다.
 */
export function matchTokensToKeywords(
  db: DatabaseSync,
  tokens: string[],
  range: { minVolume: number; maxVolume: number },
): { keyword: string; volume: number }[] {
  const out: { keyword: string; volume: number }[] = [];
  const unique = [...new Set(tokens)].filter((t) => keywordShape(t) === null);
  const CHUNK = 400;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const batch = unique.slice(i, i + CHUNK);
    const rows = db
      .prepare(
        `SELECT d.keyword AS keyword, d.total_qc AS volume
           FROM keyword_daily d
           LEFT JOIN keyword_category c ON c.keyword = d.keyword
          WHERE d.snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)
            AND d.keyword IN (${batch.map(() => "?").join(",")})
            AND d.total_qc BETWEEN ? AND ?
            AND NOT (COALESCE(c.is_product, 1) = 0 OR COALESCE(c.sourcing_fit, 1) = 0)`,
      )
      .all(...batch, range.minVolume, range.maxVolume) as { keyword: string; volume: number }[];
    out.push(...rows);
  }
  return out;
}

export interface SupplyFirstInput {
  seeds: string[];
  limit?: number;
  minVolume?: number;
  maxVolume?: number;
  exclude?: string[];
  /** 한 시드에서 뽑는 최대 후보 — 한 시드가 전부를 차지하지 않게 */
  perSeed?: number;
}

export async function supplyFirstKeywords(
  db: DatabaseSync,
  search: PopularSearch,
  input: SupplyFirstInput,
): Promise<{ candidates: SupplyFirstCandidate[]; failures: string[] }> {
  const limit = input.limit ?? 6;
  const perSeed = input.perSeed ?? 3;
  const range = { minVolume: input.minVolume ?? 3_000, maxVolume: input.maxVolume ?? 60_000 };
  const skip = new Set(input.exclude ?? []);
  const failures: string[] = [];
  const best = new Map<string, SupplyFirstCandidate>();

  for (const seed of input.seeds) {
    const r = await search(seed);
    if (!r.ok) {
      failures.push(`${seed}: ${r.reason}`);
      continue;
    }
    const hits = tokenHits(r.data.items.map((i) => i.title));
    if (hits.size === 0) continue;
    const matched = matchTokensToKeywords(db, [...hits.keys()], range);
    const ranked = matched
      // 시드 이름 자체는 후보가 아니다 — 그건 이미 키워드-퍼스트 쪽에서 본다.
      .filter((m) => m.keyword !== seed && !skip.has(m.keyword))
      .map((m) => {
        const count = hits.get(m.keyword) ?? 1;
        return { keyword: m.keyword, volume: m.volume, seed, hits: count, score: count * Math.log10(Math.max(10, m.volume)) };
      })
      // 한 제목에만 나온 말은 그 상품 이름이지 상품군이 아니다 — 두 건 이상에 나온 것만.
      .filter((c) => c.hits >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, perSeed);
    for (const c of ranked) {
      const prev = best.get(c.keyword);
      if (!prev || prev.score < c.score) best.set(c.keyword, c);
    }
  }

  const candidates = [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  return { candidates, failures };
}
