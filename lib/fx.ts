/**
 * 환율 — open.er-api.com (무키·무료).
 *
 * 실측 2026-08-03: `GET https://open.er-api.com/v6/latest/USD` → result:"success",
 * rates.KRW 1440.525713 · CNY 6.759763 · EUR 0.866698 · JPY 158.015481, 일 1회 갱신.
 *
 * 🔴 환산은 **참고값**이다. 관세·부가세·배송비는 여기에 없다(lib/importCost.ts 담당).
 *    화면은 반드시 "관·부가세·배송비 별도"를 함께 적는다.
 */

const ENDPOINT = "https://open.er-api.com/v6/latest/USD";
const TTL_MS = 24 * 60 * 60_000;

export interface FxTable {
  /** 통화코드 → KRW 환율. 예: USD → 1440.53 */
  toKrw: Record<string, number>;
  fetchedAt: number;
  /** 제공자가 밝힌 갱신 시각 */
  updatedAt: string | null;
}

export type FxResult = { ok: true; data: FxTable } | { ok: false; reason: string };

// route handler 와 페이지 번들이 갈리므로 globalThis 에 매단다(coupangCache 와 같은 이유)
const KEY = Symbol.for("coupangwings.fx");
const g = globalThis as unknown as Record<symbol, { at: number; table: FxTable } | undefined>;

interface ErApi {
  result?: string;
  time_last_update_utc?: string;
  rates?: Record<string, number>;
  "error-type"?: string;
}

export async function fxTable(): Promise<FxResult> {
  const cached = g[KEY];
  if (cached && Date.now() - cached.at < TTL_MS) return { ok: true, data: cached.table };

  try {
    const res = await fetch(ENDPOINT, { cache: "no-store" });
    const text = await res.text();
    if (!res.ok) return { ok: false, reason: `환율 조회 실패 (${res.status}) — ${text.slice(0, 200)}` };
    const j = JSON.parse(text) as ErApi;
    if (j.result !== "success" || !j.rates?.KRW) {
      return { ok: false, reason: `환율 응답 이상 — ${j["error-type"] ?? j.result ?? "형식 불명"}` };
    }

    // USD 기준표를 "통화 → KRW" 로 뒤집는다. KRW/USD ÷ CUR/USD = KRW/CUR
    const krwPerUsd = j.rates.KRW;
    const toKrw: Record<string, number> = { KRW: 1, USD: krwPerUsd };
    for (const [cur, perUsd] of Object.entries(j.rates)) {
      if (!perUsd || perUsd <= 0) continue;
      toKrw[cur] = krwPerUsd / perUsd;
    }

    const table: FxTable = {
      toKrw,
      fetchedAt: Date.now(),
      updatedAt: j.time_last_update_utc ?? null,
    };
    g[KEY] = { at: Date.now(), table };
    return { ok: true, data: table };
  } catch (e) {
    return { ok: false, reason: `환율 호출 실패 — ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 이미 받아 둔 환율표(24시간 안) — 네트워크를 부르지 않는다. 읽기 전용 화면(GET)이 쓴다. 없으면 null */
export function cachedFxTable(): FxTable | null {
  const cached = g[KEY];
  return cached && Date.now() - cached.at < TTL_MS ? cached.table : null;
}

/** 통화 문자열 정규화 — "US$"·"$"·"위안" 같은 표기를 ISO 코드로. 모르면 null. */
export function normalizeCurrency(raw: string | null | undefined): string | null {
  const c = (raw ?? "").trim().toUpperCase();
  if (!c) return null;
  if (/^[A-Z]{3}$/.test(c)) return c;
  if (c.includes("US$") || c === "$") return "USD";
  if (c === "€" || c.includes("EUR")) return "EUR";
  if (c === "£") return "GBP";
  if (c === "¥" || c.includes("RMB") || c.includes("CNY")) return "CNY";
  if (c === "₩") return "KRW";
  return null;
}

export function toKrw(
  value: number,
  currency: string,
  table: FxTable,
): { krw: number; rate: number } | null {
  const rate = table.toKrw[currency.toUpperCase()];
  if (!rate || !Number.isFinite(value)) return null;
  return { krw: Math.round(value * rate), rate };
}
