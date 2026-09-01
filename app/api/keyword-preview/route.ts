import { NextRequest } from "next/server";
import { keywordDetail } from "@/lib/db";
import { judge } from "@/lib/legalGate";
import {
  averagePositionBid,
  keywordTool,
  normalizeHintKeywords,
  performanceEstimate,
  toInt,
  type KeywordRow,
} from "@/lib/naver";

export const dynamic = "force-dynamic";

interface PreviewOut {
  ok: boolean;
  q: string;
  /** 이 응답이 네이버 검색광고를 마지막으로 확인한 시각(5분 캐시 포함). */
  collectedAt?: string;
  /** DB(최신 스냅샷)에 이미 수집된 키워드인가 */
  found: boolean;
  /** 수집돼 있다면 최신 수요 데이터 — 목록 행과 같은 값이다 */
  stored?: {
    totalQc: number;
    pcQc: number;
    mobileQc: number;
    compIdx: string;
    depth: number;
    monthlyClicks: number;
    seed: string | null;
    status: string | null;
  };
  /** 미수집 키워드의 실시간 조회 결과(설계 B0) */
  preview?: {
    totalQc: number;
    pcQc: number;
    mobileQc: number;
    compIdx: string;
    depth: number;
    monthlyClicks: number;
    exact: boolean;
  } | null;
  /**
   * 네이버 연관 키워드 실시간(대표님 2026-08-26) — 수집 목록에 없어도 검색어 기반
   * 관련 키워드를 검색광고 도구에서 직접 받아 보여준다. 관련성 순(토큰 포함 우선).
   */
  related?: {
    keyword: string;
    totalQc: number;
    compIdx: string;
    depth: number;
    /** false = 검색어 미포함(광고 카테고리 연관어) */
    direct: boolean;
  }[];
  relatedReason?: string;
  /** 순위별 평균 입찰가(실측, 설계 Q1/D13 해소) — 광고비 가정의 근거 */
  bids?: { position: number; bid: number | null }[];
  bidsReason?: string;
  /** 3위 예상 입찰가를 적용한 PC·모바일 성과 추정. 실제 집행 실적이 아니다. */
  performance?: { device: "pc" | "mobile"; bid: number; clicks: number; impressions: number; cost: number }[];
  performanceReason?: string;
  blocked?: boolean;
  blockReason?: string;
  reason?: string;
}

/** 같은 검색어 연타가 네이버 검색광고 API를 때리지 않게 하는 프로세스 캐시(5분). */
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { expiresAt: number; value: PreviewOut }>();

function cached(q: string): PreviewOut | undefined {
  const hit = cache.get(q);
  if (!hit) return undefined;
  if (hit.expiresAt < Date.now()) {
    cache.delete(q);
    return undefined;
  }
  return hit.value;
}

function livePreview(row: KeywordRow, lookupKey: string): NonNullable<PreviewOut["preview"]> {
  const pcQc = toInt(row.monthlyPcQcCnt);
  const mobileQc = toInt(row.monthlyMobileQcCnt);
  return {
    totalQc: pcQc < 0 || mobileQc < 0 ? Math.max(pcQc, mobileQc) : pcQc + mobileQc,
    pcQc,
    mobileQc,
    compIdx: row.compIdx ?? "",
    depth: row.plAvgDepth ?? 0,
    monthlyClicks: toInt(row.monthlyAvePcClkCnt) + toInt(row.monthlyAveMobileClkCnt),
    exact: (normalizeHintKeywords([row.relKeyword])[0] ?? row.relKeyword) === lookupKey,
  };
}

/**
 * 연관 키워드 정제 — 검색광고 도구 응답에서 "관련 있는 것"만 남긴다.
 * 🔴 도구는 검색어와 무관한 인기 키워드도 섞어 준다(대표님 실측 "관련없는 것도 뜬다").
 *    검색어 토큰을 포함하는 것을 우선하고, 그 외에는 API 관련도 순 상위만 소량 남긴다.
 */
function refineRelated(list: KeywordRow[], q: string, limit = 12) {
  const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  const nq = norm(q);
  const tokens = q.split(/\s+/).map(norm).filter((t) => t.length >= 2);
  const scored = list
    .map((row, apiRank) => {
      const nk = norm(row.relKeyword ?? "");
      const containsToken =
        nk.includes(nq) || tokens.some((t) => nk.includes(t)) || (nq.length >= 2 && nq.includes(nk));
      return { row, apiRank, containsToken };
    })
    .filter((x) => x.row.relKeyword && norm(x.row.relKeyword) !== nq);

  // 🔴 정확도 우선(대표님 2026-08-26 "정확도가 구리다") — 검색어를 실제로 품은 키워드가
  //    주인공이다. 카테고리 연관어(도구가 광고그룹 문맥으로 끼워주는 것 — '클리커'에
  //    강아지 옷이 뜨는 원인)는 직접 포함어가 4개 미만일 때만 소량 보충하고,
  //    그때는 indirect 로 표시해 화면이 출처를 정직하게 말한다.
  const direct = scored
    .filter((x) => x.containsToken)
    .sort((a, b) => a.apiRank - b.apiRank)
    .slice(0, limit);
  const fill =
    direct.length >= 4
      ? []
      : scored
          .filter((x) => !x.containsToken && x.apiRank < 10)
          .slice(0, limit - direct.length);
  return [...direct, ...fill].map(({ row, containsToken }) => {
    const pc = toInt(row.monthlyPcQcCnt);
    const mo = toInt(row.monthlyMobileQcCnt);
    return {
      keyword: row.relKeyword,
      totalQc: pc + mo,
      compIdx: row.compIdx ?? "",
      depth: row.plAvgDepth ?? 0,
      /** false = 검색어 미포함(광고 카테고리 연관어) — 화면에서 구분 표시 */
      direct: containsToken,
    };
  });
}

/**
 * 키워드 즉석 분석 — 수집 목록에 없어도 검색한 그 순간 답한다.
 * ①DB 최신 스냅샷 → ②없으면 검색광고 도구 실시간 조회. 실패는 사유로 말한다(빈값 치환 금지).
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (!q) {
    return Response.json(
      { ok: false, q, found: false, reason: "검색어가 필요합니다" } satisfies PreviewOut,
      { status: 400 },
    );
  }

  const hit = cached(q);
  if (hit) return Response.json(hit);
  const lookupKey = normalizeHintKeywords([q])[0] ?? q;

  let out: PreviewOut;

  // 합법성 게이트 — 차단 키워드는 분석과 함께 근거를 말한다.
  const verdict = judge({ keyword: q });
  const block = verdict.hits.find((h) => h.level === "BLOCK");
  const blockedField = block
    ? { blocked: true, blockReason: `${block.label} — ${block.action}` }
    : {};

  const stored = keywordDetail(q);
  if (stored.ok && stored.data) {
    const { latest, watch } = stored.data;
    // 입찰가·연관 키워드는 별도 조회 — 실패해도 수요 분석은 살린다(사유만 남긴다).
    const [bids, lookup] = await Promise.all([
      averagePositionBid([lookupKey], [1, 3]),
      keywordTool([lookupKey]),
    ]);
    const exact = lookup.ok
      ? lookup.data.find(
          (item) => (normalizeHintKeywords([item.relKeyword])[0] ?? item.relKeyword) === lookupKey,
        )
      : undefined;
    const bid3 = bids.ok
      ? bids.data.find((row) => row.keyword === lookupKey && row.position === 3)?.bid ?? null
      : null;
    const performance = bid3 ? await performanceEstimate(lookupKey, [bid3]) : null;
    out = {
      ok: true,
      q,
      found: true,
      stored: {
        totalQc: latest.total_qc,
        pcQc: latest.pc_qc,
        mobileQc: latest.mobile_qc,
        compIdx: latest.comp_idx ?? "",
        depth: latest.pl_avg_depth ?? 0,
        monthlyClicks: (latest.mobile_clk ?? 0) + (latest.pc_clk ?? 0),
        seed: latest.seed ?? null,
        status: watch?.status ?? null,
      },
      ...(exact ? { preview: livePreview(exact, lookupKey) } : {}),
      ...(bids.ok
        ? { bids: bids.data.filter((row) => row.keyword === lookupKey).map(({ position, bid }) => ({ position, bid })) }
        : { bidsReason: bids.reason }),
      ...(performance?.ok
        ? { performance: performance.data }
        : bid3
          ? { performanceReason: performance?.reason ?? "성과 추정 결과가 없습니다" }
          : { performanceReason: "3위 예상 입찰가가 없어 성과를 추정하지 않았습니다" }),
      ...(lookup.ok
        ? { related: refineRelated(lookup.data, q) }
        : { relatedReason: lookup.reason }),
      ...blockedField,
    };
  } else {
    const lookup = await keywordTool([lookupKey]);
    if (!lookup.ok) {
      out = {
        ok: false,
        q,
        found: false,
        reason: `네이버 검색광고 조회 실패 — ${lookup.reason}`,
        ...blockedField,
      };
    } else {
      const exact = lookup.data.find(
        (item) => (normalizeHintKeywords([item.relKeyword])[0] ?? item.relKeyword) === lookupKey,
      );
      const nearest = exact ?? lookup.data[0] ?? null;
      if (!nearest) {
        out = { ok: true, q, found: false, preview: null, reason: "키워드 도구 결과가 없습니다" };
      } else {
        const bids = await averagePositionBid([lookupKey], [1, 3]);
        const bid3 = bids.ok
          ? bids.data.find((row) => row.keyword === lookupKey && row.position === 3)?.bid ?? null
          : null;
        const performance = bid3 ? await performanceEstimate(lookupKey, [bid3]) : null;
        out = {
          ok: true,
          q,
          found: false,
          preview: livePreview(nearest, lookupKey),
          ...(bids.ok
            ? { bids: bids.data.filter((row) => row.keyword === lookupKey).map(({ position, bid }) => ({ position, bid })) }
            : { bidsReason: bids.reason }),
          ...(performance?.ok
            ? { performance: performance.data }
            : bid3
              ? { performanceReason: performance?.reason ?? "성과 추정 결과가 없습니다" }
              : { performanceReason: "3위 예상 입찰가가 없어 성과를 추정하지 않았습니다" }),
          related: refineRelated(lookup.data, q),
          ...((normalizeHintKeywords([nearest.relKeyword])[0] ?? nearest.relKeyword) !== lookupKey
            ? {
                reason: `'${q}'의 직접 통계가 없어 연관 키워드 '${nearest.relKeyword}' 기준으로 보여줍니다`,
              }
            : {}),
          ...blockedField,
        };
      }
    }
  }

  out.collectedAt = new Date().toISOString();
  cache.set(q, { expiresAt: Date.now() + CACHE_TTL_MS, value: out });
  return Response.json(out);
}
