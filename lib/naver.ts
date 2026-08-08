import crypto from "node:crypto";
import { env } from "./env";

const AD_BASE = "https://api.searchad.naver.com";
const OPEN_BASE = "https://openapi.naver.com";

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
  const ts = String(Date.now());
  const signature = crypto
    .createHmac("sha256", e.NAVER_AD_SECRET_KEY)
    .update(`${ts}.GET.${uri}`)
    .digest("base64");
  const qs = new URLSearchParams({
    hintKeywords: hintKeywords.join(","),
    showDetail: "1",
  });
  try {
    const res = await fetch(`${AD_BASE}${uri}?${qs}`, {
      headers: {
        "X-Timestamp": ts,
        "X-API-KEY": e.NAVER_AD_API_KEY,
        "X-Customer": e.NAVER_AD_CUSTOMER_ID,
        "X-Signature": signature,
      },
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, reason: text.slice(0, 300) };
    return { ok: true, data: (JSON.parse(text).keywordList ?? []) as KeywordRow[] };
  } catch (err) {
    return { ok: false, status: null, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** 검색 API(쇼핑) — 응답의 total = 해당 키워드의 상품 수 = 공급 지표 */
export async function shopSupply(
  query: string,
): Promise<Result<{ total: number; lowestPrice: number }>> {
  const e = env();
  if (!e.NAVER_CLIENT_ID || !e.NAVER_CLIENT_SECRET) {
    return { ok: false, status: null, reason: "네이버 개발자센터 키가 .env 에 없습니다" };
  }
  const qs = new URLSearchParams({ query, display: "5" });
  try {
    const res = await fetch(`${OPEN_BASE}/v1/search/shop.json?${qs}`, {
      headers: {
        "X-Naver-Client-Id": e.NAVER_CLIENT_ID,
        "X-Naver-Client-Secret": e.NAVER_CLIENT_SECRET,
      },
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      let reason = text.slice(0, 300);
      try {
        reason = JSON.parse(text).errorMessage ?? reason;
      } catch {
        /* 원문 유지 */
      }
      return { ok: false, status: res.status, reason };
    }
    const j = JSON.parse(text);
    const prices = (j.items ?? [])
      .map((i: { lprice?: string }) => parseInt(i.lprice ?? "0", 10))
      .filter((n: number) => n > 0);
    return {
      ok: true,
      data: { total: j.total ?? 0, lowestPrice: prices.length ? Math.min(...prices) : 0 },
    };
  } catch (err) {
    return { ok: false, status: null, reason: err instanceof Error ? err.message : String(err) };
  }
}
