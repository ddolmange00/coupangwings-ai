import { NextRequest } from "next/server";
import { coupangPrices, type CoupangPrice } from "@/lib/exa";

export const dynamic = "force-dynamic";

/**
 * 쿠팡 판매가 [참고] — Exa 인덱스 캐시 조회.
 *
 * 🔴 쿠팡에 직접 요청하지 않는다(red line). Exa 가 가진 인덱스만 읽는다.
 * 🔴 **마진 판정에 쓰지 않는다.** 수집 시점을 알 수 없어 현재가와 다를 수 있다.
 * 1일 캐시 — Exa deep 은 키워드당 $0.012 다.
 */

const TTL_MS = 24 * 60 * 60_000;

interface Entry {
  at: number;
  payload: unknown;
}

const KEY = Symbol.for("coupangwings.coupangPrices");
const g = globalThis as unknown as Record<symbol, Map<string, Entry> | undefined>;
const cache: Map<string, Entry> = (g[KEY] ??= new Map());

/** 같은 키워드가 동시에 두 번 마운트돼도 Exa 는 한 번만 부른다($0.012 중복 방지) */
const IKEY = Symbol.for("coupangwings.coupangPricesInflight");
const gi = globalThis as unknown as Record<symbol, Map<string, Promise<unknown>> | undefined>;
const inflight: Map<string, Promise<unknown>> = (gi[IKEY] ??= new Map());

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  }

  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);

  const hit = cache.get(keyword);
  if (hit) return Response.json({ ...(hit.payload as object), cached: true });

  const running = inflight.get(keyword);
  if (running) return Response.json({ ...((await running) as object), cached: true });

  const work = (async () => {
    const r = await coupangPrices(keyword);
    if (!r.ok) return { ok: false, keyword, reason: r.reason };
    const items: CoupangPrice[] = r.data;
    const payload = {
      ok: true,
      keyword,
      items,
      note: "검색 인덱스 캐시 — 수집 시점 미상, 현재가와 다를 수 있음",
      cached: false,
    };
    cache.set(keyword, { at: Date.now(), payload });
    return payload;
  })().finally(() => inflight.delete(keyword));

  inflight.set(keyword, work);
  return Response.json(await work);
}
