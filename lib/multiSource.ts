export const SOURCE_PLATFORMS = [
  "naver",
  "coupang",
  "domeggook",
  "1688",
  "temu",
  "aliexpress",
] as const;

export type SourcePlatform = (typeof SOURCE_PLATFORMS)[number];
export type SourceAttemptPlatform = SourcePlatform | "naver_extended" | "coupang_index";
export type Currency = "KRW" | "CNY" | "USD" | string;
export type MatchStatus = "matched" | "weak" | "excluded";

export const SOURCE_LABEL: Record<SourcePlatform, string> = {
  naver: "네이버쇼핑",
  coupang: "쿠팡",
  domeggook: "도매꾹",
  "1688": "1688",
  temu: "Temu",
  aliexpress: "AliExpress",
};

export const SELLING_PLATFORMS: readonly SourcePlatform[] = ["naver", "coupang"];
export const DOMESTIC_SUPPLY_PLATFORMS: readonly SourcePlatform[] = ["domeggook"];
export const OVERSEAS_DISCOVERY_PLATFORMS: readonly SourcePlatform[] = [
  "1688",
  "temu",
  "aliexpress",
];
export const SUPPLY_PLATFORMS: readonly SourcePlatform[] = [
  ...DOMESTIC_SUPPLY_PLATFORMS,
  ...OVERSEAS_DISCOVERY_PLATFORMS,
];

export function isOverseasDiscoveryPlatform(platform: SourcePlatform): boolean {
  return OVERSEAS_DISCOVERY_PLATFORMS.includes(platform);
}

export interface SourceItem {
  id: string;
  platform: SourcePlatform;
  title: string;
  priceMin: number;
  priceMax: number | null;
  currency: Currency;
  /** 해외 상품은 환율표가 있을 때만 제공되는 참고 환산가다. */
  priceKrw?: number | null;
  fxRate?: number | null;
  shippingPrice: number | null;
  minOrderQty: number | null;
  seller: string;
  rating: number | null;
  reviewCount: number | null;
  salesText: string;
  url: string;
  image: string;
  category: string;
  brand: string;
  maker: string;
  discountText: string;
  collectedAt: string;
  /** 실제 상품을 어떤 보조 경로에서 읽었는지. 없으면 플랫폼 직접 조회다. */
  retrievalLabel?: string;
  /** 검색 인덱스처럼 원문 시점을 보증하지 못할 때 화면에 그대로 공개한다. */
  freshnessNote?: string;
  matchStatus?: MatchStatus;
  matchScore?: number;
  matchReason?: string;
}

export interface SourceAttempt {
  platform: SourceAttemptPlatform;
  ok: boolean;
  itemCount: number;
  reason: string;
  elapsedMs: number;
}

export interface SourceSummary {
  platform: SourcePlatform;
  label: string;
  currency: Currency;
  count: number;
  excludedCount: number;
  min: number;
  max: number;
  median: number;
}

export interface MultiSourcePayload {
  ok: boolean;
  keyword: string;
  overseasKeyword: string;
  mode: "market" | "quick" | "full";
  items: SourceItem[];
  attempts: SourceAttempt[];
  summaries: SourceSummary[];
  analytics: Record<string, unknown>;
  collectedAt: string;
  cached: boolean;
  fx: { updatedAt: string | null; krwPerUsd: number | null; krwPerCny: number | null } | null;
  fxReason: string | null;
}

const ACCESSORY_WORDS = [
  "케이스",
  "커버",
  "거치대",
  "리필",
  "필터",
  "부품",
  "이어팁",
  "충전기",
  "충전케이블",
  "파우치",
  "보호필름",
  "replacement",
  "case",
  "cover",
  "holder",
  "refill",
  "filter",
  "parts",
  "charger",
  "cable",
] as const;

function normalized(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("ko")
    .replace(/[^0-9a-z가-힣\u3400-\u9fff]+/g, " ")
    .trim();
}

function tokens(value: string): string[] {
  return [...new Set(normalized(value).split(/\s+/).filter((token) => token.length >= 2))];
}

/**
 * 검색어와 다른 액세서리·소모품이 최저가 통계를 망치지 않도록 분리한다.
 * 원본 행은 버리지 않고 excluded 상태로 남겨 사용자가 직접 확인할 수 있다.
 */
export function assessItemMatch(title: string, query: string): {
  status: MatchStatus;
  score: number;
  reason: string;
} {
  const cleanTitle = normalized(title);
  const cleanQuery = normalized(query);
  if (!cleanTitle || !cleanQuery) {
    return { status: "weak", score: 0, reason: "검색어 또는 상품명이 비어 있음" };
  }

  const accessory = ACCESSORY_WORDS.find(
    (word) => cleanTitle.includes(normalized(word)) && !cleanQuery.includes(normalized(word)),
  );
  if (accessory) {
    return { status: "excluded", score: 0, reason: `검색어에 없는 액세서리 '${accessory}'` };
  }

  const compactTitle = cleanTitle.replace(/\s/g, "");
  const compactQuery = cleanQuery.replace(/\s/g, "");
  if (compactTitle.includes(compactQuery)) {
    return { status: "matched", score: 1, reason: "검색어 문구 포함" };
  }

  const queryTokens = tokens(cleanQuery);
  if (queryTokens.length === 0) {
    return { status: "weak", score: 0, reason: "비교 가능한 검색어 토큰 없음" };
  }
  const hit = queryTokens.filter((token) => cleanTitle.includes(token)).length;
  const score = Math.round((hit / queryTokens.length) * 100) / 100;
  if (score >= 0.67) return { status: "matched", score, reason: "핵심 단어 다수 포함" };
  if (score > 0) return { status: "weak", score, reason: "일부 단어만 일치" };
  if (/^[가-힣]{4,}$/.test(compactQuery)) {
    const bigrams = [...compactQuery.slice(0, -1)].map((_, index) => compactQuery.slice(index, index + 2));
    const bigramHit = bigrams.filter((gram) => compactTitle.includes(gram)).length;
    const bigramScore = Math.round((bigramHit / bigrams.length) * 100) / 100;
    if (bigramScore >= 0.67) {
      return { status: "matched", score: bigramScore, reason: "붙여 쓴 검색어의 핵심 어절 일치" };
    }
    if (bigramScore >= 0.5) {
      return { status: "weak", score: bigramScore, reason: "붙여 쓴 검색어 일부 일치" };
    }
  }
  const titleHasCjk = /[가-힣一-龥]/.test(cleanTitle);
  const queryHasCjk = /[가-힣一-龥]/.test(cleanQuery);
  if (titleHasCjk !== queryHasCjk) {
    return { status: "weak", score: 0, reason: "표기 언어가 달라 자동 대조 보류" };
  }
  return { status: "excluded", score: 0, reason: "검색어와 공통 단어 없음" };
}

export function attachMatch(item: SourceItem, query: string): SourceItem {
  const result = assessItemMatch(item.title, query);
  return {
    ...item,
    matchStatus: result.status,
    matchScore: result.score,
    matchReason: result.reason,
  };
}

function median(sorted: number[]): number {
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** 통화가 다른 가격은 절대 같은 평균·중위값으로 합치지 않는다. */
export function summarizeSourceItems(items: SourceItem[]): SourceSummary[] {
  const groups = new Map<string, SourceItem[]>();
  for (const item of items) {
    const key = `${item.platform}\0${item.currency}`;
    const rows = groups.get(key) ?? [];
    rows.push(item);
    groups.set(key, rows);
  }
  return [...groups.values()]
    .map((rows) => {
      const accepted = rows.filter((item) => item.matchStatus !== "excluded");
      const prices = accepted
        .map((item) => item.priceMin)
        .filter((price) => Number.isFinite(price) && price > 0)
        .sort((a, b) => a - b);
      if (!prices.length) return null;
      const first = rows[0];
      return {
        platform: first.platform,
        label: SOURCE_LABEL[first.platform],
        currency: first.currency,
        count: prices.length,
        excludedCount: rows.length - accepted.length,
        min: prices[0],
        max: prices.at(-1) ?? prices[0],
        median: median(prices),
      } satisfies SourceSummary;
    })
    .filter((row): row is SourceSummary => row !== null)
    .sort(
      (a, b) =>
        SOURCE_PLATFORMS.indexOf(a.platform) - SOURCE_PLATFORMS.indexOf(b.platform),
    );
}

export function isSourcePlatform(value: unknown): value is SourcePlatform {
  return typeof value === "string" && (SOURCE_PLATFORMS as readonly string[]).includes(value);
}
