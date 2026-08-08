"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { invalidateSupply } from "../supplyClient";
import CoupangPrices from "./CoupangPrices";
import type { LiveQuote, LiveResult } from "@/app/api/market-live/route";

const won = (n: number) => n.toLocaleString("ko-KR");

export interface StoredMarket {
  source: string;
  median: number;
  p25: number;
  p75: number;
  sample_n: number;
  snapshot_date: string;
}

/**
 * 세션 캐시 — 같은 키워드를 다시 열 때 파이썬을 또 띄우지 않는다.
 * 모듈 스코프라 페이지 이동에도 살아 있고, 새로고침하면 초기화된다.
 *
 * 🔴 **성공만** 캐시한다. 실패를 캐시하면 일시적 오류(타임아웃·네트워크)가 세션 내내
 *    고착돼 다시 눌러도 영원히 실패로 보인다(적대 검수 B-12).
 */
const sessionCache = new Map<string, LiveQuote>();

const MARKET_SOURCE_LABEL: Record<string, string> = {
  danawa: "다나와 배치",
  danawa_live: "다나와 라이브 저장분",
  enuri: "에누리",
};

/**
 * 지금 이 순간의 경쟁가.
 *
 * 소싱 판단은 어제 스냅샷이 아니라 **화면을 여는 순간의 가격**으로 해야 한다.
 * 🔴 라이브가 실패하면 저장분으로 내려가되 **"저장분 · 며칠자"라고 반드시 말한다** —
 *    오래된 값을 지금 값인 척 보여주지 않는다(CLAUDE.md §3.4).
 */
export default function LiveMarket({
  keyword,
  stored,
}: {
  keyword: string;
  stored: StoredMarket | null;
}) {
  const router = useRouter();
  const [res, setRes] = useState<LiveResult | null>(() => sessionCache.get(keyword) ?? null);
  const [loading, setLoading] = useState(!sessionCache.has(keyword));
  /**
   * 🔴 라이브 조회는 market_price·market_item·market_segment 를 **적재**한다.
   *    그런데 위쪽 서버 렌더 블록(가격 급·시장가 표·집계)은 조회 **전** 상태로 멈춰 있어
   *    "가격 급 분리 대기"가 남았다(대표님 실사용 지적 2026-08-03).
   *    → 방금 적재분으로 다시 그리도록 성공 직후 서버 렌더를 1회 갱신한다.
   *    캐시 히트는 이미 반영된 상태라 갱신하지 않는다. ref 가드로 루프를 막는다.
   */
  const refreshedFor = useRef<string | null>(null);

  useEffect(() => {
    const cached = sessionCache.get(keyword);
    if (cached) {
      setRes(cached);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    fetch(`/api/market-live?keyword=${encodeURIComponent(keyword)}`)
      .then((r) => r.json() as Promise<LiveResult>)
      .catch((e) => ({ ok: false, reason: `라이브 조회 실패: ${String(e)}` }) as LiveResult)
      .then((r) => {
        // 성공만 캐시 — 실패를 굳히면 재시도해도 계속 실패로 보인다
        if (r.ok) sessionCache.set(keyword, r);
        if (!alive) return;
        setRes(r);
        setLoading(false);
        // 방금 적재된 시장가·세그먼트를 서버 블록이 집어가도록 1회만 갱신
        if (r.ok && !r.cached && refreshedFor.current !== keyword) {
          refreshedFor.current = keyword;
          // 후보 대역 라벨도 방금 적재된 시장가 기준으로 다시 잡아야 한다
          invalidateSupply(keyword);
          router.refresh();
        }
      });
    return () => {
      alive = false;
    };
  }, [keyword, router]);

  if (loading) {
    return (
      <div className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex items-center gap-2 text-sm text-neutral-500">
          <span className="size-2 animate-pulse rounded-full bg-blue-500" />
          지금 시장가 조회 중… <span className="text-xs text-neutral-400">최대 45초</span>
        </div>
        <p className="mt-1 text-xs text-neutral-400">
          가격비교 사이트를 지금 조회합니다. 저장된 스냅샷이 아니라 현재 값입니다.
        </p>
      </div>
    );
  }

  if (res?.ok) {
    return (
      <div className="rounded-xl border border-emerald-300 bg-emerald-50/60 p-4 dark:border-emerald-800/50 dark:bg-emerald-950/20">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-emerald-900 dark:text-emerald-300">
            지금 시장가
          </h3>
          {/* 🔴 캐시 히트를 "방금"이라 말하지 않는다 — 실제 조회 시각을 기준으로 말한다(B-12) */}
          <span className="text-xs text-emerald-700 dark:text-emerald-500">
            {freshness(res.fetched_at, Boolean(res.cached))} · 표본 {won(res.sample_n)}건 [실측]
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="text-3xl font-semibold tabular-nums">{won(res.median)}원</span>
          <span className="text-sm text-neutral-500">
            가운데 절반 {won(res.p25)} ~ {won(res.p75)}원
          </span>
        </div>
        <div className="mt-1 text-xs text-neutral-500">
          최저 {won(res.low)} · 최고 {won(res.high)}원
        </div>
      </div>
    );
  }

  // 라이브 실패 — 저장분으로 내려가되 무엇으로 내려갔는지 밝힌다
  const reason = res && !res.ok ? res.reason : "사유 미상";
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800/50 dark:bg-amber-950/30">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-300">
          {stored ? `저장분 (${ymdLabel(stored.snapshot_date)})` : "다나와 시장가 없음"}
        </h3>
        <span className="text-xs text-amber-700 dark:text-amber-500">다나와 조회 실패</span>
      </div>

      {stored ? (
        <>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-3xl font-semibold tabular-nums">{won(stored.median)}원</span>
            <span className="text-sm text-neutral-500">
              가운데 절반 {won(stored.p25)} ~ {won(stored.p75)}원 · 표본 {won(stored.sample_n)}건
            </span>
          </div>
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-400">
            지금 값이 아니라 {ymdLabel(stored.snapshot_date)} 수집분입니다 —{" "}
            {MARKET_SOURCE_LABEL[stored.source] ?? stored.source}
          </p>
        </>
      ) : (
        /* 🔴 진단을 정확하게 — 표본 0건은 "마크업 변경"이 아니라
              **다나와가 그 품목을 안 다루는 것**이 1순위 가설이다(성인용품 등).
              마크업 변경은 여러 키워드가 동시에 실패할 때만 성립한다. */
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-400">
          {noPriceNodes(reason)
            ? "다나와가 이 품목을 다루지 않는 것 같습니다 (성인용품 등 미취급 카테고리). 다른 키워드는 정상 조회되면 다나와 문제가 아니라 이 품목의 문제입니다."
            : "다나와에서 가격을 가져오지 못했습니다."}
        </p>
      )}

      {/* 🔴 사유만 남기고 끝내지 않는다 — 그 자리에서 쿠팡 인덱스로 대체 시도한다 */}
      <div className="mt-3 border-t border-amber-200 pt-2.5 dark:border-amber-800/50">
        <p className="mb-1.5 text-xs font-medium text-amber-900 dark:text-amber-300">
          쿠팡 판매가 [참고]
        </p>
        <CoupangPrices keyword={keyword} />
      </div>

      {/* 개발자용 원문 사유는 보조로 강등 */}
      <p className="mt-2 break-words rounded bg-amber-100/70 px-2 py-1 font-mono text-[11px] leading-snug text-amber-900 dark:bg-amber-900/30 dark:text-amber-300">
        {reason}
      </p>
    </div>
  );
}

/**
 * "가격 노드 0건" 계열 실패인가.
 * 수집기가 페이지는 받았는데 가격을 하나도 못 찾은 경우 — 미취급 카테고리의 전형이다.
 */
function noPriceNodes(reason: string): boolean {
  return /표본\s*(부족|0)|0건|가격.*(없|못|0)|no\s*price|empty/i.test(reason);
}


/**
 * "얼마나 최신인가"를 정직하게 말한다.
 * 방금 받아온 것만 "방금 실측"이고, 캐시에서 나온 것·시간이 지난 것은 조회 시각을 밝힌다.
 * 파싱이 안 되면 원문을 그대로 보여준다(지어내지 않는다).
 */
function freshness(iso: string, cached: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return `${iso} 조회`;
  const hhmm = d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  const ageMin = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (!cached && ageMin < 1) return `방금 실측 ${hhmm}`;
  if (ageMin < 60) return `${hhmm} 실측 (${Math.max(ageMin, 1)}분 전)`;
  return `${hhmm} 실측`;
}

function ymdLabel(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${Number(m[2])}월 ${Number(m[3])}일` : ymd;
}
