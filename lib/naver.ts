import crypto from "node:crypto";
import { env } from "./env.ts";

const AD_BASE = "https://api.searchad.naver.com";

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; status: number | null; reason: string };

export interface KeywordRow {
  relKeyword: string;
  monthlyPcQcCnt: number | string;
  monthlyMobileQcCnt: number | string;
  plAvgDepth: number;
  compIdx: string;
  monthlyAvePcClkCnt: number;
  monthlyAveMobileClkCnt: number;
  monthlyAvePcCtr: number;
  monthlyAveMobileCtr: number;
}
/** '< 10' 처럼 문자열로 오는 경우가 있어 정규화한다. */
export function toInt(v: number | string | undefined): number {
  if (typeof v === "number") return v;
  const n = parseInt(String(v ?? "").replace(/[<,\s]/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 검색광고 키워드 도구의 hintKeywords는 공백이 든 한국어 구문을 11001로 거절한다.
 * 화면과 DB의 원문은 보존하고, 외부 API 요청값만 NFKC + 공백 제거로 정규화한다.
 */
export function normalizeHintKeywords(hintKeywords: string[]): string[] {
  return [
    ...new Set(
      hintKeywords
        .map((keyword) => keyword.normalize("NFKC").replace(/\s+/g, "").trim())
        .filter(Boolean),
    ),
  ];
}

/** 검색광고 API: message = timestamp.method.uri → HMAC-SHA256 → base64 */
export async function keywordTool(
  hintKeywords: string[],
): Promise<Result<KeywordRow[]>> {
  const e = env();
  if (!e.NAVER_AD_CUSTOMER_ID || !e.NAVER_AD_API_KEY || !e.NAVER_AD_SECRET_KEY) {
    return { ok: false, status: null, reason: "네이버 검색광고 키가 .env 에 없습니다" };
  }
  const uri = "/keywordstool";
  const normalized = normalizeHintKeywords(hintKeywords);
  if (normalized.length === 0) {
    return { ok: false, status: null, reason: "검색광고 조회용 키워드가 비어 있습니다" };
  }
  // 🔴 응답 봉투는 { keywordList: [...] } 다 — 여기서 벗겨 배열로 돌려준다.
  //    d0f540d 리팩터에서 이 언랩이 유실돼 수집기·직접검색·감시후보가 전부
  //    "lookup.data.find is not a function" 으로 죽었다(실측 2026-08-26 회귀).
  const r = await signedCall<{ keywordList?: KeywordRow[] }>(uri, {
    hintKeywords: normalized.join(","),
    showDetail: "1",
  });
  if (!r.ok) return r;
  return { ok: true, data: r.data.keywordList ?? [] };
}

/**
 * 순위별 평균 입찰가 — 검색광고 Open API Estimate(실측 2026-08-25):
 *   POST /estimate/average-position-bid/keyword
 *   body: { device:"pc"|"mobile", items:[{key,position}] }
 *   응답: { device, estimate:[{keyword,bid,position}] }
 * 🔴 서명은 쿼리 없는 경로만 대상으로 한다(쿼리를 넣으면 invalid signature).
 * 키워드 문자열만으로 조회되므로 내 계정 소재(id)가 필요 없다.
 */
export interface BidEstimateRow {
  keyword: string;
  position: number;
  /** 순위별 평균 입찰가(원). 미추정이면 null */
  bid: number | null;
}

export async function averagePositionBid(
  keywords: string[],
  positions: number[] = [1, 3],
  device: "pc" | "mobile" = "pc",
): Promise<Result<BidEstimateRow[]>> {
  const e = env();
  if (!e.NAVER_AD_CUSTOMER_ID || !e.NAVER_AD_API_KEY || !e.NAVER_AD_SECRET_KEY) {
    return { ok: false, status: null, reason: "네이버 검색광고 키가 .env 에 없습니다" };
  }
  const pathOnly = "/estimate/average-position-bid/keyword";
  const res = await signedPost(
    pathOnly,
    JSON.stringify({
      device,
      items: keywords.flatMap((key) =>
        positions.map((position) => ({ key, position })),
      ),
    }),
  );
  if (!res.ok) return res;
  const list = (res.data as Record<string, unknown>).estimate;
  if (!Array.isArray(list)) {
    return { ok: false, status: 200, reason: "입찰가 추정 응답에 estimate 배열이 없습니다" };
  }
  const out: BidEstimateRow[] = [];
  for (const item of list as Record<string, unknown>[]) {
    const keyword = typeof item.keyword === "string" ? item.keyword : "";
    const position = Number(item.position ?? 0);
    const rawBid = Number(item.bid);
    out.push({
      keyword,
      position,
      bid: Number.isFinite(rawBid) && rawBid > 0 ? Math.round(rawBid) : null,
    });
  }
  return { ok: true, data: out };
}

export interface PerformanceRow {
  device: "pc" | "mobile";
  bid: number;
  clicks: number;
  impressions: number;
  cost: number;
}

/**
 * 입찰가별 예상 성과 — 검색광고 Open API Estimate(실측 2026-08-25):
 *   POST /estimate/performance/keyword
 *   body: { device:"pc"|"mobile", keywordplus:false, key, bids:[원 단위] }
 *   응답: { device:"PC"|"MOBILE", keyword, estimate:[{bid, clicks, impressions, cost}] }
 * 입찰가가 시세보다 낮으면 clicks=0 이 온다 — 실패가 아니라 "미달" 데이터다.
 */
export async function performanceEstimate(
  keyword: string,
  bids: number[],
): Promise<Result<PerformanceRow[]>> {
  const e = env();
  if (!e.NAVER_AD_CUSTOMER_ID || !e.NAVER_AD_API_KEY || !e.NAVER_AD_SECRET_KEY) {
    return { ok: false, status: null, reason: "네이버 검색광고 키가 .env 에 없습니다" };
  }
  const pathOnly = "/estimate/performance/keyword";
  const out: PerformanceRow[] = [];
  for (const device of ["pc", "mobile"] as const) {
    const res = await signedPost(
      pathOnly,
      JSON.stringify({ device, keywordplus: false, key: keyword, bids }),
    );
    if (!res.ok) return res;
    // 공식 자바 모델은 `estiamte`(오탈자)로 적혀 있으나 실측 응답은 `estimate`다 — 둘 다 읽는다.
    const payload = res.data as Record<string, unknown>;
    const list = (payload.estimate ?? payload.estiamte) as unknown;
    if (!Array.isArray(list)) {
      return { ok: false, status: 200, reason: "성과 추정 응답에 estimate 배열이 없습니다" };
    }
    for (const item of list as Record<string, unknown>[]) {
      const bid = Number(item.bid);
      const clicks = Number(item.clicks ?? 0);
      const impressions = Number(item.impressions ?? 0);
      const cost = Number(item.cost ?? 0);
      if (!Number.isFinite(bid)) continue;
      out.push({
        device,
        bid,
        clicks: Number.isFinite(clicks) ? clicks : 0,
        impressions: Number.isFinite(impressions) ? impressions : 0,
        cost: Number.isFinite(cost) ? Math.round(cost) : 0,
      });
    }
  }
  return { ok: true, data: out };
}

function signedCall<T>(pathOnly: string, params: Record<string, string>): Promise<Result<T>> {
  const qs = new URLSearchParams(params);
  return signedRequest<T>("GET", pathOnly, `${AD_BASE}${pathOnly}?${qs}`, undefined);
}

function signedPost<T>(pathOnly: string, body: string): Promise<Result<T>> {
  return signedRequest<T>("POST", pathOnly, `${AD_BASE}${pathOnly}`, body);
}

async function signedRequest<T>(
  method: string,
  pathOnly: string,
  url: string,
  body: string | undefined,
): Promise<Result<T>> {
  const e = env();
  if (!e.NAVER_AD_CUSTOMER_ID || !e.NAVER_AD_API_KEY || !e.NAVER_AD_SECRET_KEY) {
    return { ok: false, status: null, reason: "네이버 검색광고 키가 .env 에 없습니다" };
  }
  const ts = String(Date.now());
  const signature = crypto
    .createHmac("sha256", e.NAVER_AD_SECRET_KEY)
    .update(`${ts}.${method}.${pathOnly}`)
    .digest("base64");
  try {
    const res = await fetch(url, {
      method,
      headers: {
        "X-Timestamp": ts,
        "X-API-KEY": e.NAVER_AD_API_KEY,
        "X-Customer": e.NAVER_AD_CUSTOMER_ID,
        "X-Signature": signature,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body } : {}),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, reason: text.slice(0, 300) };
    return { ok: true, data: JSON.parse(text) as T };
  } catch (err) {
    return { ok: false, status: null, reason: err instanceof Error ? err.message : String(err) };
  }
}
