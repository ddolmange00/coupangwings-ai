import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths.ts";
import { env } from "./env.ts";

/**
 * NAVER API HUB — 네이버 검색·데이터랩의 **단일 호출 창구**.
 *
 * 1차 문서 + 실호출 검증(2026-09-02, api.ncloud-docs.com/docs/naver-api-hub-overview):
 *  - 호스트 = naverapihub.apigw.ntruss.com
 *    ⚠️ 구 주소 openapi.naver.com 은 **사용 불가**다(공식 FAQ 3747: "기존 주소는 사용 불가").
 *       naveropenapi.* 도 구세대다. 401 이 나면 대개 주소부터 확인할 것.
 *  - 헤더 X-NCP-APIGW-API-KEY-ID / X-NCP-APIGW-API-KEY
 *  - GET  /search/v1/{blog,news,cafearticle,image,webkr,encyc,kin,local,errata,adult}
 *  - POST /search-trend/v1/search          검색어 트렌드
 *  - POST /shopping/v1/categories          쇼핑 분야별 클릭 추이
 *  - POST /shopping/v1/category/keywords   쇼핑 분야 안 키워드별 클릭 추이
 *
 * 🔴 쇼핑 **검색** API 는 API HUB 에 없다(실측 2026-09-02: /search/v1/{shop,shop.json,shopping,
 *    product,doc} 전부 404 · 공식 문서 검색 API 목록에도 부재). 따라서 **네이버 등록 상품수는
 *    이 모듈에서 얻을 수 없다** — 경쟁률 지표는 다른 출처를 써야 한다. 여기에 다시 찾지 말 것.
 *
 * 🔴 쇼핑 인사이트는 **상대 지표**만 준다(기간 내 최대 클릭 시점 = 100). 절대 클릭수가 아니다.
 *    같은 요청 안에 넣은 항목끼리만 비교가 성립하고, 요청을 나누면 각자 100 이 되어 비교가 깨진다.
 *    실측: 생활/건강 100 vs 패션의류 36~54 (한 요청) — 두 번에 나눠 부르면 둘 다 100 이 된다.
 */

const HOST = "https://naverapihub.apigw.ntruss.com";
const SEARCH_PATH = `${HOST}/search/v1`;
const TREND_ENDPOINT = `${HOST}/search-trend/v1/search`;
const SHOPPING_CATEGORIES = `${HOST}/shopping/v1/categories`;
const SHOPPING_KEYWORDS = `${HOST}/shopping/v1/category/keywords`;
const GROUPS_PER_CALL = 5;
const TIMEOUT_MS = 15_000;

type Fetcher = typeof fetch;
type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

// ─────────────────────────────────────────────────────────────────────────
// 자격 증명 — 앱이 여러 개여도 호출부는 이 함수 하나만 본다(이원화 방지)
// ─────────────────────────────────────────────────────────────────────────

/**
 * 신규 앱 키(NAVER_SEARCH_*)를 우선하고 기존 데이터랩 전용 키로 폴백한다.
 * 신규 앱은 검색·트렌드·쇼핑인사이트를 모두 포함하는 상위 집합이라 하나로 통일된다
 * (실측: 신 키로 /search-trend/v1/search 200). 구 키만 있는 설치본도 트렌드는 계속 동작한다.
 */
export function apiHubCredentials(): Result<{ id: string; secret: string }> {
  const e = env();
  const id = e.NAVER_SEARCH_CLIENT_ID?.trim() || e.NCP_APIGW_API_KEY_ID?.trim();
  const secret = e.NAVER_SEARCH_CLIENT_SECRET?.trim() || e.NCP_APIGW_API_KEY?.trim();
  if (!id || !secret) {
    return {
      ok: false,
      reason:
        "NAVER API HUB 키가 없습니다 — 네이버 클라우드 콘솔에서 발급한 Client ID/Secret 을 설정에 입력하십시오",
    };
  }
  return { ok: true, data: { id, secret } };
}

// ─────────────────────────────────────────────────────────────────────────
// 사용량 장부 — API 마다 한도가 다르므로 **버킷별로** 센다
// ─────────────────────────────────────────────────────────────────────────

export type UsageBucket = "search" | "trend" | "shopping";

export interface UsageLedger {
  month: string;
  day: string;
  monthly: Record<UsageBucket, number>;
  daily: Record<UsageBucket, number>;
}

/**
 * 자체 한도 — 네이버가 429 로 끊기 전에 우리가 먼저 멈춘다.
 * 실한도(콘솔 실측 2026-09-02): 검색 25,000/일·775,000/월 · 트렌드 50,000/월 · 쇼핑 50,000/월.
 */
const LIMITS: Record<UsageBucket, { daily: number | null; monthly: number }> = {
  search: { daily: 22_500, monthly: 700_000 },
  trend: { daily: null, monthly: 45_000 },
  shopping: { daily: null, monthly: 45_000 },
};

const BUCKETS: UsageBucket[] = ["search", "trend", "shopping"];
const USAGE_FILE = () => dataPath("datalab-usage.json");
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const zero = (): Record<UsageBucket, number> => ({ search: 0, trend: 0, shopping: 0 });

/**
 * 저장된 장부를 현재 형식으로 올린다.
 * 구 형식 `{month, count}` 은 트렌드 전용 카운터였으므로 trend 버킷으로 승계한다 —
 * 이걸 버리면 이번 달 사용량이 0 으로 되살아나 한도를 두 번 쓰게 된다.
 */
export function migrateLedger(raw: unknown, month: string, day: string): UsageLedger {
  const fresh: UsageLedger = { month, day, monthly: zero(), daily: zero() };
  if (!raw || typeof raw !== "object") return fresh;
  const row = raw as Record<string, unknown>;

  const sameMonth = row.month === month;
  const sameDay = row.day === day;

  if (typeof row.count === "number" && Number.isFinite(row.count)) {
    if (sameMonth) fresh.monthly.trend = row.count;
    return fresh;
  }

  const readInto = (target: Record<UsageBucket, number>, source: unknown, keep: boolean) => {
    if (!keep || !source || typeof source !== "object") return;
    const values = source as Record<string, unknown>;
    for (const bucket of BUCKETS) {
      const value = values[bucket];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) target[bucket] = value;
    }
  };
  readInto(fresh.monthly, row.monthly, sameMonth);
  readInto(fresh.daily, row.daily, sameMonth && sameDay);
  return fresh;
}

function readLedger(now: Date): UsageLedger {
  const month = ymd(now).slice(0, 7);
  const day = ymd(now);
  try {
    return migrateLedger(JSON.parse(fs.readFileSync(USAGE_FILE(), "utf-8")), month, day);
  } catch {
    return migrateLedger(null, month, day);
  }
}

/** 이 호출을 장부에 실어도 자체 한도 안에 남는가. 넘으면 사유를 돌려주고 호출하지 않는다. */
export function chargeable(
  ledger: UsageLedger,
  bucket: UsageBucket,
  calls: number,
): Result<UsageLedger> {
  const limit = LIMITS[bucket];
  const monthly = ledger.monthly[bucket] + calls;
  if (monthly > limit.monthly) {
    return {
      ok: false,
      reason: `${bucket} 월 자체 한도(${limit.monthly.toLocaleString()}회) 도달 — 이번 달 ${ledger.monthly[bucket].toLocaleString()}회 사용. 다음 달에 자동 회복됩니다.`,
    };
  }
  const daily = ledger.daily[bucket] + calls;
  if (limit.daily != null && daily > limit.daily) {
    return {
      ok: false,
      reason: `${bucket} 일 자체 한도(${limit.daily.toLocaleString()}회) 도달 — 오늘 ${ledger.daily[bucket].toLocaleString()}회 사용. 내일 자동 회복됩니다.`,
    };
  }
  return {
    ok: true,
    data: {
      ...ledger,
      monthly: { ...ledger.monthly, [bucket]: monthly },
      daily: { ...ledger.daily, [bucket]: daily },
    },
  };
}

function chargeUsage(bucket: UsageBucket, calls: number, now = new Date()): Result<UsageLedger> {
  const charged = chargeable(readLedger(now), bucket, calls);
  if (!charged.ok) return charged;
  const file = USAGE_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(charged.data)}\n`, "utf-8");
  return charged;
}

/** 화면이 "얼마나 남았는지"를 읽는다 — 남은 예산을 숨기지 않는다. */
export function usageSnapshot(now = new Date()): {
  bucket: UsageBucket;
  monthlyUsed: number;
  monthlyLimit: number;
  dailyUsed: number;
  dailyLimit: number | null;
}[] {
  const ledger = readLedger(now);
  return BUCKETS.map((bucket) => ({
    bucket,
    monthlyUsed: ledger.monthly[bucket],
    monthlyLimit: LIMITS[bucket].monthly,
    dailyUsed: ledger.daily[bucket],
    dailyLimit: LIMITS[bucket].daily,
  }));
}

// ─────────────────────────────────────────────────────────────────────────
// 공통 호출
// ─────────────────────────────────────────────────────────────────────────

async function call(
  url: string,
  init: { method: "GET" | "POST"; body?: string },
  fetchImpl: Fetcher,
): Promise<Result<unknown>> {
  const creds = apiHubCredentials();
  if (!creds.ok) return creds;
  let response: globalThis.Response;
  try {
    response = await fetchImpl(url, {
      method: init.method,
      headers: {
        "X-NCP-APIGW-API-KEY-ID": creds.data.id,
        "X-NCP-APIGW-API-KEY": creds.data.secret,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      reason: `API HUB 연결 실패 — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const text = await response.text();
  if (response.status === 429) {
    return { ok: false, reason: "API HUB 429 — 초당 한도(잠시 후 재시도) 또는 한도 소진입니다" };
  }
  if (response.status === 401) {
    // 401 은 키 오류와 "앱에 그 API 가 켜져 있지 않음"을 모두 뜻한다. 둘을 구분해 알려준다.
    return {
      ok: false,
      reason: `API HUB 401 — 키가 틀렸거나 이 API 가 애플리케이션에 활성화되지 않았습니다 · ${text.slice(0, 160)}`,
    };
  }
  if (!response.ok) {
    return { ok: false, reason: `API HUB 응답 ${response.status} — ${text.slice(0, 200)}` };
  }
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, reason: `API HUB 응답을 JSON 으로 읽지 못했습니다 — ${text.slice(0, 120)}` };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 검색 API
// ─────────────────────────────────────────────────────────────────────────

/** 실호출로 확인한 타입 전량(2026-09-02). `shop` 은 존재하지 않는다. */
export const SEARCH_TYPES = [
  "blog",
  "news",
  "cafearticle",
  "image",
  "webkr",
  "encyc",
  "kin",
  "local",
] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchHit {
  title: string;
  link: string;
  description: string;
}

export interface SearchResult {
  total: number;
  items: SearchHit[];
}

const stripTags = (value: unknown): string =>
  typeof value === "string" ? value.replace(/<[^>]*>/g, "").trim() : "";

/** 응답 봉투 파싱 — 네트워크와 분리해 두어야 형식 회귀를 테스트로 잡는다. */
export function parseSearchResult(raw: unknown): Result<SearchResult> {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "검색 응답이 객체가 아닙니다" };
  const row = raw as Record<string, unknown>;
  if (typeof row.total !== "number" || !Number.isFinite(row.total)) {
    return { ok: false, reason: `검색 응답에 total 이 없습니다 — ${JSON.stringify(row).slice(0, 120)}` };
  }
  const items = Array.isArray(row.items) ? row.items : [];
  return {
    ok: true,
    data: {
      total: row.total,
      items: items.map((item) => {
        const hit = (item ?? {}) as Record<string, unknown>;
        return {
          title: stripTags(hit.title),
          link: typeof hit.link === "string" ? hit.link : "",
          description: stripTags(hit.description),
        };
      }),
    },
  };
}

/** 한 채널의 검색 결과. display 는 표본 수이고, total 은 플랫폼이 보고한 전체 건수다. */
export async function searchChannel(
  type: SearchType,
  query: string,
  display = 1,
  fetchImpl: Fetcher = fetch,
): Promise<Result<SearchResult>> {
  const q = query.trim();
  if (!q) return { ok: false, reason: "검색어가 비어 있습니다" };
  const charged = chargeUsage("search", 1);
  if (!charged.ok) return charged;
  const url = `${SEARCH_PATH}/${type}?query=${encodeURIComponent(q)}&display=${Math.min(100, Math.max(1, display))}`;
  const raw = await call(url, { method: "GET" }, fetchImpl);
  if (!raw.ok) return raw;
  return parseSearchResult(raw.data);
}

/** 성인 검색어 판별 — 소싱 후보에서 걸러야 할 검색어인지 네이버가 직접 판정한다. */
export async function isAdultKeyword(
  query: string,
  fetchImpl: Fetcher = fetch,
): Promise<Result<boolean>> {
  const charged = chargeUsage("search", 1);
  if (!charged.ok) return charged;
  const raw = await call(
    `${SEARCH_PATH}/adult?query=${encodeURIComponent(query.trim())}`,
    { method: "GET" },
    fetchImpl,
  );
  if (!raw.ok) return raw;
  const value = (raw.data as Record<string, unknown>)?.adult;
  if (value !== "0" && value !== "1" && value !== 0 && value !== 1) {
    return { ok: false, reason: `성인 판별 응답 형식이 다릅니다 — ${JSON.stringify(raw.data).slice(0, 120)}` };
  }
  return { ok: true, data: String(value) === "1" };
}

/** 한/영 오타 변환. 빈 문자열이면 오타가 아니라는 뜻이다. */
export async function fixTypo(query: string, fetchImpl: Fetcher = fetch): Promise<Result<string>> {
  const charged = chargeUsage("search", 1);
  if (!charged.ok) return charged;
  const raw = await call(
    `${SEARCH_PATH}/errata?query=${encodeURIComponent(query.trim())}`,
    { method: "GET" },
    fetchImpl,
  );
  if (!raw.ok) return raw;
  const value = (raw.data as Record<string, unknown>)?.errata;
  return { ok: true, data: typeof value === "string" ? value : "" };
}

// ─────────────────────────────────────────────────────────────────────────
// 검색 지문 — 키워드가 상품어인지 이슈어인지 채널 분포로 본다
// ─────────────────────────────────────────────────────────────────────────

const FINGERPRINT_CHANNELS = ["blog", "cafearticle", "news", "image"] as const;

export interface KeywordFingerprint {
  keyword: string;
  totals: Record<(typeof FINGERPRINT_CHANNELS)[number], number>;
  /** 네 채널 합에서 뉴스가 차지하는 비율. 이슈성 검색어일수록 커진다. */
  newsShare: number;
  /** 실패한 채널이 있으면 사유를 남긴다 — 빠진 채널을 0 으로 세지 않는다. */
  missing: { channel: string; reason: string }[];
}

/**
 * 뉴스 비중으로 이슈성 검색어를 가른다.
 * 표본 8건 실측(2026-09-02): 소싱 적합 0.0~0.9% · 부적합 1.5~11.8%.
 * ⚠️ 표본이 작아 임계는 **잠정**이고, 모델명(아반떼 1.5%)은 이 신호로 걸러지지 않는다 —
 *    상품어/이슈어 축만 담당하고 기존 분류를 대체하지 않는다.
 */
export function newsShareOf(totals: Record<string, number>): number {
  const sum = FINGERPRINT_CHANNELS.reduce((acc, channel) => acc + (totals[channel] ?? 0), 0);
  return sum > 0 ? (totals.news ?? 0) / sum : 0;
}

export async function keywordFingerprint(
  keyword: string,
  fetchImpl: Fetcher = fetch,
): Promise<Result<KeywordFingerprint>> {
  const q = keyword.trim();
  if (!q) return { ok: false, reason: "검색어가 비어 있습니다" };
  const totals: Record<string, number> = {};
  const missing: { channel: string; reason: string }[] = [];
  for (const channel of FINGERPRINT_CHANNELS) {
    const result = await searchChannel(channel, q, 1, fetchImpl);
    if (result.ok) totals[channel] = result.data.total;
    else missing.push({ channel, reason: result.reason });
  }
  if (missing.length === FINGERPRINT_CHANNELS.length) {
    return { ok: false, reason: `검색 지문을 만들지 못했습니다 — ${missing[0].reason}` };
  }
  return {
    ok: true,
    data: {
      keyword: q,
      totals: totals as KeywordFingerprint["totals"],
      newsShare: newsShareOf(totals),
      missing,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 검색어 트렌드 (lib/keywordResolve.ts 가 소비한다)
// ─────────────────────────────────────────────────────────────────────────

export interface TrendSeries {
  keyword: string;
  data: { period: string; ratio: number }[];
}

export interface BuzzRow {
  keyword: string;
  /** 최근 2개월 평균 ÷ 이전 6개월 평균 — 1.0 = 변화 없음. 표본 부족이면 null */
  score: number | null;
  series: { period: string; ratio: number }[];
}

// 일일 캐시 — 같은 키워드를 하루 안에 다시 묻지 않는다(한도 절약 + 즉답)
const STATE_KEY = Symbol.for("kaibra.naverApiHub");
const g = globalThis as unknown as Record<symbol, Map<string, TrendSeries> | undefined>;
const cache = (): Map<string, TrendSeries> => (g[STATE_KEY] ??= new Map());

function parseTrendSeries(raw: unknown): TrendSeries[] {
  const json = (raw ?? {}) as {
    results?: { title?: string; data?: { period?: string; ratio?: number }[] }[];
  };
  const out: TrendSeries[] = [];
  for (const result of json.results ?? []) {
    if (!result.title) continue;
    out.push({
      keyword: result.title,
      data: (result.data ?? [])
        .filter((d): d is { period: string; ratio: number } =>
          Boolean(d.period && typeof d.ratio === "number"),
        )
        .map((d) => ({ period: d.period.slice(0, 10), ratio: d.ratio })),
    });
  }
  return out;
}

/**
 * 키워드들의 최근 `months` 개월 월간 추이. 캐시에 없는 것만 5개씩 묶어 호출한다
 * (요청 1건 = 키워드 5개 — 문서상 그룹 5개 상한).
 *
 * 기간: 시작일은 **months 개월 전 달의 1일**이다 — 달 중간에서 시작하면 첫 달이 며칠치만 집계돼(마지막 달과 같은 함정 —
 * dropPartialPeriod) 24개월 계절성 비교의 첫 해가 깎인다. 끝은 오늘(진행 중인 달은 호출부가 dropPartialPeriod 로 자른다).
 * 조회 가능 기간: 공식 문서 "startDate … 2016년 1월 1일부터 조회할 수 있습니다"
 * (developers.naver.com/docs/serviceapi/datalab/search/search.md, 2026-09-26 확인 — API HUB 는 같은 요청 본문을 받는다는 것이 이 모듈의 실호출 확인 범위,
 * 24개월 요청 자체의 실호출은 미확인). 그래서 24개월(lib/keywordSignals.ts TREND_MONTHS)은 문서상 범위 안이다.
 * 🔴 상대지표 — 한 요청의 모든 그룹·기간 중 최대 = 100. 키워드 1개씩 부르면 그 키워드 자신의 최대 달 = 100 이 되어
 *    같은 키워드의 달끼리 비교(계절성)가 정밀해진다(여러 키워드를 묶으면 작은 키워드가 0.1 단위로 뭉개진다).
 */
export async function fetchSearchTrends(
  keywords: string[],
  fetchImpl: Fetcher = fetch,
  months = 12,
): Promise<Result<TrendSeries[]>> {
  const today = new Date();
  // 달력 계산만 Date 로 하고 문자열은 직접 만든다 — ymd(toISOString)는 UTC 라 한국 시각 1일 0시가 전날(말일)로 찍힌다.
  const startMonth = new Date(today.getFullYear(), today.getMonth() - months, 1);
  const startDate = `${startMonth.getFullYear()}-${String(startMonth.getMonth() + 1).padStart(2, "0")}-01`;
  const tag = `${ymd(today)} ${months}`;

  const unique = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))];
  const out: TrendSeries[] = [];
  const missing: string[] = [];
  for (const k of unique) {
    const hit = cache().get(`${tag} ${k}`);
    if (hit) out.push(hit);
    else missing.push(k);
  }
  if (missing.length > 0) {
    const charged = chargeUsage("trend", Math.ceil(missing.length / GROUPS_PER_CALL));
    if (!charged.ok) return charged;
  }

  for (let i = 0; i < missing.length; i += GROUPS_PER_CALL) {
    const chunk = missing.slice(i, i + GROUPS_PER_CALL);
    const raw = await call(
      TREND_ENDPOINT,
      {
        method: "POST",
        body: JSON.stringify({
          startDate,
          endDate: ymd(today),
          timeUnit: "month",
          keywordGroups: chunk.map((k) => ({ groupName: k, keywords: [k] })),
        }),
      },
      fetchImpl,
    );
    if (!raw.ok) return raw;
    for (const series of parseTrendSeries(raw.data)) {
      cache().set(`${tag} ${series.keyword}`, series);
      out.push(series);
    }
  }
  return { ok: true, data: out };
}

/**
 * 🔴 진행 중인 달을 잘라낸다.
 *
 * 데이터랩은 요청 마지막 달을 **그 시점까지만** 집계해 돌려준다. 9월 2일에 12개월을 부르면
 * 마지막 포인트가 이틀치라 실측에서 이렇게 나왔다:
 *   베개 [100,87,…,53,52, 2] · 전동드릴 [13,12,…,12,12, 0] · 무선송풍기 [4,5,…,3,4, 0]
 * 그 값을 최근 2개월 평균에 넣으면 **모든 키워드가 하락으로 판정**된다(유행 점수가 전부
 * 0.5 근처로 뭉쳤다). 계절성이 있으면 반대로 부풀기도 한다(추석 3.35).
 * 완결된 달만 쓴다.
 */
export function dropPartialPeriod(
  points: { period: string; ratio: number }[],
  now = new Date(),
): { period: string; ratio: number }[] {
  const last = points.at(-1);
  if (!last) return points;
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return last.period.slice(0, 7) === month ? points.slice(0, -1) : points;
}

/** 유행 점수 — 최근 2개월 평균 ÷ 이전 6개월 평균. 표본 8개월 미만이면 점수를 만들지 않는다. */
export function buzzOf(series: TrendSeries, now = new Date()): BuzzRow {
  const pts = dropPartialPeriod(series.data, now);
  const recent = pts.slice(-2);
  const base = pts.slice(-8, -2);
  const avg = (xs: { ratio: number }[]) =>
    xs.length ? xs.reduce((s, x) => s + x.ratio, 0) / xs.length : 0;
  const baseAvg = avg(base);
  const enough = recent.length === 2 && base.length === 6 && baseAvg > 0;
  return {
    keyword: series.keyword,
    score: enough ? avg(recent) / baseAvg : null,
    series: pts.slice(-12),
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 쇼핑 인사이트 — 통합검색이 아니라 **네이버쇼핑 클릭** 추이
// ─────────────────────────────────────────────────────────────────────────

export interface ShoppingSeries {
  title: string;
  data: { period: string; ratio: number }[];
}

export interface ShoppingWindow {
  startDate: string;
  endDate: string;
  timeUnit?: "date" | "week" | "month";
}

function defaultWindow(months = 6, now = new Date()): Required<ShoppingWindow> {
  const end = new Date(now);
  const start = new Date(now);
  start.setMonth(start.getMonth() - months);
  return { startDate: ymd(start), endDate: ymd(end), timeUnit: "month" };
}

/**
 * 분야별 클릭 추이. 🔴 비교하려는 분야는 **한 번의 호출에 함께** 넣어야 한다 —
 * 나눠 부르면 각 응답이 자기 안에서 100 으로 정규화돼 서로 비교할 수 없게 된다.
 */
export async function shoppingCategoryTrends(
  categories: { name: string; cid: string }[],
  window: ShoppingWindow = defaultWindow(),
  fetchImpl: Fetcher = fetch,
): Promise<Result<ShoppingSeries[]>> {
  const rows = categories.filter((c) => c.name.trim() && c.cid.trim()).slice(0, 3);
  if (!rows.length) return { ok: false, reason: "조회할 분야가 없습니다" };
  const charged = chargeUsage("shopping", 1);
  if (!charged.ok) return charged;
  const raw = await call(
    SHOPPING_CATEGORIES,
    {
      method: "POST",
      body: JSON.stringify({
        timeUnit: "month",
        ...window,
        category: rows.map((c) => ({ name: c.name, param: [c.cid] })),
      }),
    },
    fetchImpl,
  );
  if (!raw.ok) return raw;
  return { ok: true, data: parseShoppingSeries(raw.data) };
}

/** 한 분야 안에서 키워드들의 클릭 추이. 분야가 맞지 않는 키워드는 0 에 수렴한다. */
export async function shoppingKeywordTrends(
  cid: string,
  keywords: string[],
  window: ShoppingWindow = defaultWindow(),
  fetchImpl: Fetcher = fetch,
): Promise<Result<ShoppingSeries[]>> {
  const rows = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].slice(0, 5);
  if (!cid.trim() || !rows.length) return { ok: false, reason: "분야 cid 와 키워드가 필요합니다" };
  const charged = chargeUsage("shopping", 1);
  if (!charged.ok) return charged;
  const raw = await call(
    SHOPPING_KEYWORDS,
    {
      method: "POST",
      body: JSON.stringify({
        timeUnit: "month",
        ...window,
        category: cid,
        keyword: rows.map((k) => ({ name: k, param: [k] })),
      }),
    },
    fetchImpl,
  );
  if (!raw.ok) return raw;
  return { ok: true, data: parseShoppingSeries(raw.data) };
}

export function parseShoppingSeries(raw: unknown): ShoppingSeries[] {
  const json = (raw ?? {}) as {
    results?: { title?: string; data?: { period?: string; ratio?: number }[] }[];
  };
  const out: ShoppingSeries[] = [];
  for (const result of json.results ?? []) {
    if (!result.title) continue;
    out.push({
      title: result.title,
      data: (result.data ?? [])
        .filter((d): d is { period: string; ratio: number } =>
          Boolean(d.period && typeof d.ratio === "number"),
        )
        .map((d) => ({ period: d.period.slice(0, 10), ratio: d.ratio })),
    });
  }
  return out;
}

export interface CategoryFit {
  cid: string;
  name: string;
  /** 해당 분야 안에서 이 키워드가 받은 클릭 비중의 평균 */
  strength: number;
}

/**
 * 여러 분야에 같은 키워드를 던져 **가장 강하게 반응한 분야**를 고른다.
 *
 * 근거(실측 2026-09-02): 생활/건강 분야에서 커피드리퍼 100 vs 발매트 0.1~0.26 이 나왔다.
 * 발매트의 실제 검색량이 두 배 이상 큰데도 값이 낮은 이유는 그 분야 소속이 아니기 때문이다.
 * 즉 낮은 값은 "인기 없음"이 아니라 "이 분야가 아님"을 뜻하고, 그걸 뒤집으면 소속 판별기가 된다.
 *
 * ⚠️ 분야마다 호출을 나누므로 응답 간 절대 비교는 성립하지 않는다. 여기서는 각 응답 안에서
 *    그 키워드가 차지한 비중만 쓰고, 분야끼리는 그 비중의 크기 순서로만 비교한다.
 */
export function pickCategory(
  candidates: { cid: string; name: string; series: ShoppingSeries | null }[],
): CategoryFit | null {
  let best: CategoryFit | null = null;
  for (const candidate of candidates) {
    const points = candidate.series?.data ?? [];
    if (!points.length) continue;
    const strength = points.reduce((sum, point) => sum + point.ratio, 0) / points.length;
    if (!best || strength > best.strength) {
      best = { cid: candidate.cid, name: candidate.name, strength };
    }
  }
  return best;
}

/** 키워드가 어느 쇼핑 분야에 속하는지 실데이터로 판정한다(분야당 호출 1회). */
export async function detectKeywordCategory(
  keyword: string,
  candidates: { cid: string; name: string }[],
  window: ShoppingWindow = defaultWindow(),
  fetchImpl: Fetcher = fetch,
): Promise<Result<CategoryFit | null>> {
  const rows: { cid: string; name: string; series: ShoppingSeries | null }[] = [];
  const failures: string[] = [];
  for (const candidate of candidates) {
    const result = await shoppingKeywordTrends(candidate.cid, [keyword], window, fetchImpl);
    if (!result.ok) {
      failures.push(`${candidate.name}: ${result.reason}`);
      continue;
    }
    rows.push({ ...candidate, series: result.data[0] ?? null });
  }
  if (!rows.length) {
    return { ok: false, reason: `분야 판정 실패 — ${failures.join(" | ") || "조회한 분야가 없습니다"}` };
  }
  return { ok: true, data: pickCategory(rows) };
}
