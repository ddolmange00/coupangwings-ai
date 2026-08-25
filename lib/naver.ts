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

/** 검색광고 API: message = timestamp.method.uri → HMAC-SHA256 → base64 */
export async function keywordTool(
  hintKeywords: string[],
): Promise<Result<KeywordRow[]>> {
  const e = env();
  if (!e.NAVER_AD_CUSTOMER_ID || !e.NAVER_AD_API_KEY || !e.NAVER_AD_SECRET_KEY) {
    return { ok: false, status: null, reason: "네이버 검색광고 키가 .env 에 없습니다" };
  }
  const uri = "/keywordstool";
  return signedCall(uri, {
    hintKeywords: hintKeywords.join(","),
    showDetail: "1",
  });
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
