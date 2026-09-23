import { NextRequest } from "next/server";
import { searchSupply } from "@/lib/domeggook.ts";
import { toEnglish } from "@/lib/exa.ts";
import { fxTable, toKrw } from "@/lib/fx.ts";
import { crawlSources } from "@/lib/crawlerBridge.ts";
import { searchCoupangIndexFallback } from "@/lib/coupangIndexFallback.ts";
import {
  attachMatch,
  summarizeSourceItems,
  type MultiSourcePayload,
  type SourceAttempt,
  type SourceItem,
  type SourcePlatform,
} from "@/lib/multiSource.ts";
import {
  newProductVelocity,
  readSourceCache,
  recordSourceItems,
  sourceCacheKey,
  writeSourceCache,
} from "@/lib/multiSourceCache.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 420;

const QUICK_TTL_MS = 6 * 60 * 60_000;
const FULL_TTL_MS = 24 * 60 * 60_000;
const inFlight = new Map<string, Promise<MultiSourcePayload>>();

function emptyItem(input: Partial<SourceItem> & Pick<SourceItem, "id" | "platform" | "title" | "priceMin">): SourceItem {
  return {
    priceMax: null,
    currency: "KRW",
    shippingPrice: null,
    minOrderQty: 1,
    seller: "",
    rating: null,
    reviewCount: null,
    salesText: "",
    url: "",
    image: "",
    category: "",
    brand: "",
    maker: "",
    discountText: "",
    collectedAt: new Date().toISOString(),
    ...input,
  };
}

async function run(input: {
  keyword: string;
  overseasKeyword: string;
  mode: MultiSourcePayload["mode"];
}): Promise<MultiSourcePayload> {
  const sources: SourcePlatform[] =
    input.mode === "market"
      ? ["naver", "coupang"]
      : input.mode === "quick"
      ? ["naver"]
      : ["naver", "coupang", "1688", "temu", "aliexpress"];
  const [crawlerResult, domeResult, fx] = await Promise.allSettled([
    crawlSources({
      keyword: input.keyword,
      overseasKeyword: input.overseasKeyword,
      sources,
      // 전체 모드도 1페이지만: 다섯 사이트 × 수천 키워드 폭증을 막고,
      // 더 깊은 탐색은 캐시를 확인한 뒤 선택적으로 다시 실행한다.
      maxPages: 1,
      maxItems: input.mode === "quick" ? 40 : 60,
      extended: input.mode === "full",
    }),
    input.mode === "market" ? Promise.resolve(null) : searchSupply(input.keyword, "dome", 40),
    fxTable(),
  ]);

  const items: SourceItem[] = [];
  const attempts: SourceAttempt[] = [];
  let analytics: Record<string, unknown> = {};
  let collectedAt = new Date().toISOString();

  if (crawlerResult.status === "fulfilled") {
    items.push(...crawlerResult.value.items);
    attempts.push(...crawlerResult.value.attempts);
    analytics = crawlerResult.value.analytics;
    collectedAt = crawlerResult.value.collectedAt;
  } else {
    for (const platform of sources) {
      attempts.push({
        platform,
        ok: false,
        itemCount: 0,
        reason: crawlerResult.reason instanceof Error ? crawlerResult.reason.message : String(crawlerResult.reason),
        elapsedMs: 0,
      });
    }
  }

  const directCoupang = attempts.find((attempt) => attempt.platform === "coupang");
  const hasDirectCoupangItems = items.some((item) => item.platform === "coupang");
  if (sources.includes("coupang") && (!directCoupang?.ok || !hasDirectCoupangItems)) {
    const fallback = await searchCoupangIndexFallback(input.keyword);
    items.push(...fallback.items);
    attempts.push(fallback.attempt);
  }

  if (input.mode === "market") {
    // 시장 검색은 판매 채널만 조회한다. 도매 공급가를 섞으면 사용자가 선택하기 전부터
    // 키워드 평균 손익처럼 보이는 회귀가 생긴다.
  } else if (domeResult.status === "fulfilled" && domeResult.value?.ok) {
    const domeItems = domeResult.value.data.items
      .filter((item) => item.title && item.price > 0)
      .map((item) =>
        emptyItem({
          id: item.no || `dome-${item.title}-${item.price}`,
          platform: "domeggook",
          title: item.title,
          priceMin: item.price,
          currency: "KRW",
          priceKrw: item.price,
          shippingPrice: item.shippingFee,
          minOrderQty: item.unitQty,
          seller: item.seller,
          url: item.url,
          image: item.thumb,
          salesText: item.fromOversea ? "해외배송" : "",
          collectedAt,
        }),
      );
    items.push(...domeItems);
    attempts.push({
      platform: "domeggook",
      ok: domeItems.length > 0,
      itemCount: domeItems.length,
      reason: domeItems.length ? "" : "도매꾹 API 검색 결과 없음",
      elapsedMs: 0,
    });
    analytics = { ...analytics, domeggookTotalCount: domeResult.value.data.totalCount };
  } else {
    let reason: string;
    if (domeResult.status === "rejected") {
      reason = domeResult.reason instanceof Error ? domeResult.reason.message : String(domeResult.reason);
    } else if (domeResult.value && !domeResult.value.ok) {
      reason = domeResult.value.reason;
    } else {
      reason = "도매꾹 응답을 해석하지 못했습니다";
    }
    attempts.push({ platform: "domeggook", ok: false, itemCount: 0, reason, elapsedMs: 0 });
  }

  const fxData = fx.status === "fulfilled" && fx.value.ok ? fx.value.data : null;
  const matched = items.map((item) => {
    const query = ["1688", "temu", "aliexpress"].includes(item.platform)
      ? input.overseasKeyword
      : input.keyword;
    const conversion =
      item.currency === "KRW"
        ? { krw: Math.round(item.priceMin), rate: 1 }
        : fxData
          ? toKrw(item.priceMin, item.currency, fxData)
          : null;
    return attachMatch(
      { ...item, priceKrw: conversion?.krw ?? null, fxRate: conversion?.rate ?? null },
      query,
    );
  });

  recordSourceItems(
    input.keyword,
    matched.filter((item) => item.matchStatus !== "excluded"),
    collectedAt,
  );
  analytics = {
    ...analytics,
    newProductVelocity: newProductVelocity(input.keyword),
  };

  return {
    // 추가 통계(naver_extended)만 성공한 결과는 상품 수집 실패다 — 성공으로 치면 24시간 캐시된다.
    ok: attempts.some((attempt) => attempt.ok && attempt.platform !== "naver_extended"),
    keyword: input.keyword,
    overseasKeyword: input.overseasKeyword,
    mode: input.mode,
    items: matched,
    attempts,
    summaries: summarizeSourceItems(matched),
    analytics,
    collectedAt,
    cached: false,
    fx: fxData
      ? {
          updatedAt: fxData.updatedAt,
          krwPerUsd: fxData.toKrw.USD ?? null,
          krwPerCny: fxData.toKrw.CNY ?? null,
        }
      : null,
    fxReason:
      fx.status === "rejected"
        ? fx.reason instanceof Error
          ? fx.reason.message
          : String(fx.reason)
        : fx.value.ok
          ? null
          : fx.value.reason,
  };
}

export async function POST(req: NextRequest) {
  let body: { keyword?: unknown; overseasKeyword?: unknown; mode?: unknown; refresh?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, reason: "JSON 요청 본문이 필요합니다" }, { status: 400 });
  }
  const keyword = typeof body.keyword === "string" ? body.keyword.trim().slice(0, 100) : "";
  const mode: MultiSourcePayload["mode"] =
    body.mode === "full" ? "full" : body.mode === "market" ? "market" : "quick";
  if (!keyword) return Response.json({ ok: false, reason: "keyword가 필요합니다" }, { status: 400 });

  let overseasKeyword =
    typeof body.overseasKeyword === "string" ? body.overseasKeyword.trim().slice(0, 100) : "";
  let translateNote: string | null = null;
  if (mode === "full" && !overseasKeyword) {
    const translated = await toEnglish(keyword);
    overseasKeyword = translated.query;
    translateNote = translated.note;
  }
  overseasKeyword ||= keyword;

  const key = sourceCacheKey({ keyword, overseasKeyword, mode });
  if (body.refresh !== true) {
    const cached = readSourceCache(key);
    if (cached) return Response.json(cached);
  }

  const existing = inFlight.get(key);
  if (existing) return Response.json(await existing);

  const promise = run({ keyword, overseasKeyword, mode })
    .then((payload) => {
      const next = translateNote
        ? { ...payload, analytics: { ...payload.analytics, translateNote } }
        : payload;
      if (next.ok) writeSourceCache(key, next, mode === "full" ? FULL_TTL_MS : QUICK_TTL_MS);
      return next;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, promise);

  try {
    return Response.json(await promise);
  } catch (error) {
    return Response.json(
      { ok: false, reason: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
