import crypto from "node:crypto";
import { env } from "./env.ts";

const BASE = "https://api-gateway.coupang.com";

/** message = signed-date + method + path + query (query는 '?' 제외, body 미포함) */
function authorization(method: string, path: string, query: string) {
  const e = env();
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const signedDate =
    `${String(d.getUTCFullYear()).slice(2)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  const signature = crypto
    .createHmac("sha256", e.COUPANG_SECRET_KEY)
    .update(signedDate + method + path + query)
    .digest("hex");
  return `CEA algorithm=HmacSHA256, access-key=${e.COUPANG_ACCESS_KEY}, signed-date=${signedDate}, signature=${signature}`;
}

export type CoupangResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number | null; reason: string };

/**
 * 쿠팡 Open API 호출. **조회(GET) 전용** — 쓰기 메서드는 호출 지점에서 차단한다.
 * 실패를 빈 값으로 삼키지 않는다(CLAUDE.md §2.6).
 */
export async function coupangGet<T>(
  path: string,
  query = "",
): Promise<CoupangResult<T>> {
  const e = env();
  if (!e.COUPANG_ACCESS_KEY || !e.COUPANG_SECRET_KEY) {
    return { ok: false, status: null, reason: "쿠팡 API 키가 .env 에 없습니다" };
  }
  const url = BASE + path + (query ? `?${query}` : "");
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: authorization("GET", path, query),
        "Content-Type": "application/json;charset=UTF-8",
      },
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      let reason = text.slice(0, 300);
      try {
        const j = JSON.parse(text);
        reason = j.message ?? reason;
      } catch {
        /* 원문 유지 */
      }
      // 403 Not allowed IP 는 설정 문제 — 재시도 대상이 아니다
      return { ok: false, status: res.status, reason };
    }
    return { ok: true, data: JSON.parse(text) as T };
  } catch (err) {
    return {
      ok: false,
      status: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 쓰기 호출 (POST/PUT/DELETE).
 * 🔴 되돌리기 어려운 작업이므로 호출부에서 반드시 셀러 승인을 거친다(CLAUDE.md §2.2).
 */
export async function coupangWrite<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  /** 쿼리스트링('?' 제외). 🔴 서명(message)에 그대로 들어가므로 URL 과 같은 문자열을 써야 한다(가격 변경의 forceSalePriceUpdate 등). */
  query = "",
): Promise<CoupangResult<T>> {
  const e = env();
  if (!e.COUPANG_ACCESS_KEY || !e.COUPANG_SECRET_KEY) {
    return { ok: false, status: null, reason: "쿠팡 API 키가 .env 에 없습니다" };
  }
  try {
    const res = await fetch(BASE + path + (query ? `?${query}` : ""), {
      method,
      headers: {
        Authorization: authorization(method, path, query),
        "Content-Type": "application/json;charset=UTF-8",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    // 쿠팡은 HTTP 200 으로 code:"ERROR" 를 돌려준다 — 조용히 성공 처리하지 않는다
    if (!res.ok || json.code === "ERROR" || json.code === 400) {
      return {
        ok: false,
        status: res.status,
        reason: String(json.message ?? text).slice(0, 800),
      };
    }
    return { ok: true, data: json as T };
  } catch (err) {
    return {
      ok: false,
      status: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export const PATHS = {
  brands: "/v2/providers/seller_api/apis/api/v1/marketplace/brands/enrolled",
  categories:
    "/v2/providers/seller_api/apis/api/v1/marketplace/meta/display-categories",
} as const;
