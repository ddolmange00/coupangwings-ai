import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";
import { env } from "./env";

/**
 * NAVER API HUB(네이버 클라우드) 데이터랩 검색어트렌드 — 키워드별 추이의 공식 출처.
 *
 * 1차 문서 검증(2026-08-18, api.ncloud-docs.com/docs/naver-api-hub-search-trend):
 *  - 호스트 = naverapihub.apigw.ntruss.com  (⚠️ 블로그의 naveropenapi.* 는 구세대 — 쓰지 말 것)
 *  - POST /search-trend/v1/search
 *  - 헤더 X-NCP-APIGW-API-KEY-ID / X-NCP-APIGW-API-KEY
 *  - keywordGroups 최대 5개 · 그룹당 keywords 최대 20개
 *  - 한도 = 월 50,000회, 문서상 "호출 건수" 단위(그룹 수 곱산 언급 없음 — 요청 1건 = 1회로
 *    해석, 첫 실호출 후 콘솔 사용량으로 실측 확정 권장) · 현재 무료, 초과 시 과금 아닌 429 차단
 *  - 429 = 초당 50 RPS 초과(1초 후 회복) 또는 월 한도 소진(월 리셋까지)
 *
 * 역할 분담: 카테고리 TOP20 "발견"은 공식 API 에 없어 크롤(lib/datalabCrawl.ts)이 담당하고,
 * 이 모듈은 이미 아는 키워드의 12개월 추이(유행 점수)만 담당한다.
 */

const ENDPOINT = "https://naverapihub.apigw.ntruss.com/search-trend/v1/search";
const GROUPS_PER_CALL = 5;
/** 월 50,000 한도에 여유를 두고 자체 차단 — 네이버가 끊기 전에 우리가 먼저 멈춘다 */
const MONTHLY_BUDGET = 45_000;
const USAGE_FILE = () => dataPath("datalab-usage.json");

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

type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

// 일일 캐시 — 같은 키워드를 하루 안에 다시 묻지 않는다(한도 절약 + 즉답)
const STATE_KEY = Symbol.for("kaibra.naverApiHub");
const g = globalThis as unknown as Record<symbol, Map<string, TrendSeries> | undefined>;
const cache = (): Map<string, TrendSeries> => (g[STATE_KEY] ??= new Map());
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** 월 사용량 장부 — 파일 영속이라 재시작해도 이어진다(BrightData 예산 패턴과 동일). */
function chargeUsage(calls: number): Result<{ used: number }> {
  const month = ymd(new Date()).slice(0, 7);
  let used = 0;
  try {
    const j = JSON.parse(fs.readFileSync(USAGE_FILE(), "utf-8")) as { month?: string; count?: number };
    if (j.month === month && Number.isFinite(j.count)) used = Number(j.count);
  } catch {
    // 파일 없음/손상 = 이번 달 첫 사용으로 센다
  }
  if (used + calls > MONTHLY_BUDGET) {
    return {
      ok: false,
      reason: `데이터랩 월 자체 한도(${MONTHLY_BUDGET.toLocaleString()}회) 도달 — 이번 달 ${used.toLocaleString()}회 사용. 다음 달에 자동 회복됩니다.`,
    };
  }
  const file = USAGE_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ month, count: used + calls })}\n`, "utf-8");
  return { ok: true, data: { used: used + calls } };
}

/**
 * 키워드들의 최근 12개월 월간 추이. 캐시에 없는 것만 5개씩 묶어 호출한다
 * (요청 1건 = 키워드 5개 — 문서상 그룹 5개 상한).
 */
export async function fetchSearchTrends(keywords: string[]): Promise<Result<TrendSeries[]>> {
  const e = env();
  if (!e.NCP_APIGW_API_KEY_ID || !e.NCP_APIGW_API_KEY) {
    return {
      ok: false,
      reason:
        "NCP_APIGW_API_KEY_ID / NCP_APIGW_API_KEY 가 없습니다 — 네이버 클라우드(API HUB)에서 발급한 키를 설정에 입력하십시오",
    };
  }
  const today = new Date();
  const start = new Date(today);
  start.setMonth(start.getMonth() - 12);
  const tag = ymd(today);

  const unique = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))];
  const out: TrendSeries[] = [];
  const missing: string[] = [];
  for (const k of unique) {
    const hit = cache().get(`${tag} ${k}`);
    if (hit) out.push(hit);
    else missing.push(k);
  }
  if (missing.length > 0) {
    const calls = Math.ceil(missing.length / GROUPS_PER_CALL);
    const budget = chargeUsage(calls);
    if (!budget.ok) return budget;
  }

  for (let i = 0; i < missing.length; i += GROUPS_PER_CALL) {
    const chunk = missing.slice(i, i + GROUPS_PER_CALL);
    let response: globalThis.Response;
    try {
      response = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "X-NCP-APIGW-API-KEY-ID": e.NCP_APIGW_API_KEY_ID,
          "X-NCP-APIGW-API-KEY": e.NCP_APIGW_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          startDate: ymd(start),
          endDate: ymd(today),
          timeUnit: "month",
          keywordGroups: chunk.map((k) => ({ groupName: k, keywords: [k] })),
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
    if (response.status === 429) {
      return { ok: false, reason: "데이터랩 429 — 초당 한도(잠시 후 재시도) 또는 월 한도 소진입니다" };
    }
    if (!response.ok) {
      return { ok: false, reason: `데이터랩 응답 ${response.status} — ${text.slice(0, 200)}` };
    }
    let json: { results?: { title?: string; data?: { period?: string; ratio?: number }[] }[] };
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: `데이터랩 응답을 JSON 으로 읽지 못했습니다 — ${text.slice(0, 120)}` };
    }
    for (const r of json.results ?? []) {
      if (!r.title) continue;
      const series: TrendSeries = {
        keyword: r.title,
        data: (r.data ?? [])
          .filter((d): d is { period: string; ratio: number } =>
            Boolean(d.period && typeof d.ratio === "number"),
          )
          .map((d) => ({ period: d.period.slice(0, 10), ratio: d.ratio })),
      };
      cache().set(`${tag} ${series.keyword}`, series);
      out.push(series);
    }
  }
  return { ok: true, data: out };
}

/** 유행 점수 — 최근 2개월 평균 ÷ 이전 6개월 평균. 표본 8개월 미만이면 점수를 만들지 않는다. */
export function buzzOf(series: TrendSeries): BuzzRow {
  const pts = series.data;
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
