import { NextRequest } from "next/server";
import { keywordDetail } from "@/lib/db";
import { judge } from "@/lib/legalGate";
import { averagePositionBid, keywordTool, toInt } from "@/lib/naver";

export const dynamic = "force-dynamic";

interface PreviewOut {
  ok: boolean;
  q: string;
  /** DB(최신 스냅샷)에 이미 수집된 키워드인가 */
  found: boolean;
  /** 수집돼 있다면 최신 수요 데이터 — 목록 행과 같은 값이다 */
  stored?: {
    totalQc: number;
    pcQc: number;
    mobileQc: number;
    compIdx: string;
    depth: number;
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
  /** 순위별 평균 입찰가(실측, 설계 Q1/D13 해소) — 광고비 가정의 근거 */
  bids?: { position: number; bid: number | null }[];
  bidsReason?: string;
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
    // 입찰가는 별도 조회 — 실패해도 수요 분석은 살린다(사유만 남긴다).
    const bids = await averagePositionBid([q], [1, 3]);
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
        seed: latest.seed ?? null,
        status: watch?.status ?? null,
      },
      ...(bids.ok
        ? { bids: bids.data.filter((row) => row.keyword === q).map(({ position, bid }) => ({ position, bid })) }
        : { bidsReason: bids.reason }),
      ...blockedField,
    };
  } else {
    const lookup = await keywordTool([q]);
    if (!lookup.ok) {
      out = {
        ok: false,
        q,
        found: false,
        reason: `네이버 검색광고 조회 실패 — ${lookup.reason}`,
        ...blockedField,
      };
    } else {
      const exact = lookup.data.find((item) => item.relKeyword === q);
      const nearest = exact ?? lookup.data[0] ?? null;
      if (!nearest) {
        out = { ok: true, q, found: false, preview: null, reason: "키워드 도구 결과가 없습니다" };
      } else {
        const pcQc = toInt(nearest.monthlyPcQcCnt);
        const mobileQc = toInt(nearest.monthlyMobileQcCnt);
        const bids = await averagePositionBid([q], [1, 3]);
        out = {
          ok: true,
          q,
          found: false,
          preview: {
            totalQc: pcQc < 0 || mobileQc < 0 ? Math.max(pcQc, mobileQc) : pcQc + mobileQc,
            pcQc,
            mobileQc,
            compIdx: nearest.compIdx ?? "",
            depth: nearest.plAvgDepth ?? 0,
            monthlyClicks:
              toInt(nearest.monthlyAvePcClkCnt) + toInt(nearest.monthlyAveMobileClkCnt),
            exact: nearest.relKeyword === q,
          },
          ...(bids.ok
            ? { bids: bids.data.filter((row) => row.keyword === q).map(({ position, bid }) => ({ position, bid })) }
            : { bidsReason: bids.reason }),
          ...(nearest.relKeyword !== q
            ? {
                reason: `'${q}'의 직접 통계가 없어 연관 키워드 '${nearest.relKeyword}' 기준으로 보여줍니다`,
              }
            : {}),
          ...blockedField,
        };
      }
    }
  }

  cache.set(q, { expiresAt: Date.now() + CACHE_TTL_MS, value: out });
  return Response.json(out);
}
