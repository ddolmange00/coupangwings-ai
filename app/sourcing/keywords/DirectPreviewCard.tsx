/* eslint-disable @next/next/no-img-element */
"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  SELLING_PLATFORMS,
  SOURCE_LABEL,
  type MultiSourcePayload,
  type SourceAttempt,
  type SourceAttemptPlatform,
  type SourceItem,
} from "@/lib/multiSource";
import type { ProductInterpretation } from "@/lib/productInterpretation";
import { GRADE_ACTION, gradeByReference, gradeKeyword } from "@/lib/grade";
import { keywordTrendState } from "@/lib/keywordTrend";
import { productAnalysisHref, retrievalChannelLabel } from "@/lib/sourcingLinks";

interface PreviewOut {
  ok: boolean;
  q: string;
  collectedAt?: string;
  found: boolean;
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
  preview?: {
    totalQc: number;
    pcQc: number;
    mobileQc: number;
    compIdx: string;
    depth: number;
    monthlyClicks: number;
    exact: boolean;
  } | null;
  related?: { keyword: string; totalQc: number; compIdx: string; depth: number; direct: boolean }[];
  relatedReason?: string;
  bids?: { position: number; bid: number | null }[];
  bidsReason?: string;
  performance?: { device: "pc" | "mobile"; bid: number; clicks: number; impressions: number; cost: number }[];
  performanceReason?: string;
  blocked?: boolean;
  blockReason?: string;
  reason?: string;
}

interface Context {
  cid: string;
}

type RelatedKeyword = NonNullable<PreviewOut["related"]>[number];

type Loadable<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; reason: string };

type ProductApiResult = MultiSourcePayload | { ok: false; reason: string };
type InterpretationApiResult =
  | ({ ok: true; cached: boolean } & ProductInterpretation)
  | { ok: false; reason: string };

const number = (value: number) => value.toLocaleString("ko-KR");

function price(item: SourceItem): string {
  const value = Math.round(item.priceMin);
  return item.currency === "KRW"
    ? `${value.toLocaleString("ko-KR")}원`
    : `${item.currency} ${value.toLocaleString("ko-KR")}`;
}

function sourceLabel(platform: SourceAttemptPlatform): string {
  if (platform === "naver_extended") return "네이버 추가 통계";
  if (platform === "coupang_index") return "쿠팡 검색 인덱스";
  return SOURCE_LABEL[platform];
}

function searchHref(keyword: string, context: Context): string {
  const params = new URLSearchParams();
  if (context.cid && context.cid !== "0") params.set("cid", context.cid);
  params.set("q", keyword);
  return `/sourcing/keywords?${params.toString()}`;
}

function branchHref(context: Context): string {
  const params = new URLSearchParams();
  if (context.cid && context.cid !== "0") params.set("cid", context.cid);
  return `/sourcing/keywords${params.size ? `?${params.toString()}` : ""}`;
}

function SourceStatus({ attempt }: { attempt: SourceAttempt }) {
  return (
    <div className="border-b border-[var(--border-subtle)] py-2 last:border-b-0">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="font-medium">{sourceLabel(attempt.platform)}</span>
        <span className={attempt.ok ? "text-[var(--status-success)]" : "text-[var(--status-error)]"}>
          {attempt.ok ? `${attempt.itemCount.toLocaleString("ko-KR")}건` : "조회 실패"}
        </span>
      </div>
      {!attempt.ok && (
        <details className="mt-1 text-sm text-[var(--text-secondary)]">
          <summary className="cursor-pointer select-none">실패 원인 보기</summary>
          <p className="mt-1 break-words text-red-700">{attempt.reason || "원인 미확인"}</p>
        </details>
      )}
      {attempt.ok && attempt.reason && (
        <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">{attempt.reason}</p>
      )}
    </div>
  );
}

function RelatedKeywordRows({
  rows,
  context,
  muted = false,
}: {
  rows: RelatedKeyword[];
  context: Context;
  muted?: boolean;
}) {
  return (
    <ul className="divide-y divide-[var(--border-subtle)]">
      {rows.map((row) => (
        <li key={row.keyword}>
          <Link
            href={searchHref(row.keyword, context)}
            className={`flex min-h-11 items-center justify-between gap-3 py-2 text-sm transition hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] ${
              muted ? "text-[var(--text-secondary)]" : ""
            }`}
          >
            <span className={muted ? "truncate" : "truncate font-medium"}>{row.keyword}</span>
            <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">{number(row.totalQc)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ProductRow({ item, keyword }: { item: SourceItem; keyword: string }) {
  const analysisHref = productAnalysisHref(item, keyword);
  const retrieval = retrievalChannelLabel(item);
  const content = (
    <>
      <div className="flex size-[4.5rem] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-neutral-100">
        {item.image ? (
          <img
            src={item.image}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="size-full object-cover"
          />
        ) : (
          <span className="text-sm text-[var(--text-secondary)]">이미지 없음</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--accent-hover)]">
            {retrieval}
          </span>
          {item.matchStatus === "weak" && (
            <span className="text-xs text-[var(--status-warning)]">부분 일치</span>
          )}
        </div>
        <h3 className="mt-1.5 line-clamp-2 text-base font-medium leading-6">{item.title}</h3>
        <p className="mt-1 truncate text-sm text-[var(--text-secondary)]">
          판매처 {item.seller || "미표기"}
          {[item.category, item.brand].filter(Boolean).length ? ` · ${[item.category, item.brand].filter(Boolean).join(" · ")}` : ""}
        </p>
        <span className="mt-1 block text-xs font-medium text-[var(--accent-hover)]">매입가·마진 분석 →</span>
        {item.freshnessNote && (
          <p className="mt-1 text-sm text-[var(--status-warning)]">{item.freshnessNote}</p>
        )}
      </div>
      <div className="w-full shrink-0 text-left sm:w-36 sm:text-right">
        <strong className="block text-base font-semibold tabular-nums">{price(item)}</strong>
        <span className="mt-1 block text-sm text-[var(--text-secondary)]">
          배송비 {item.shippingPrice == null ? "미표기" : `${number(item.shippingPrice)}원`}
        </span>
      </div>
    </>
  );
  return (
    <article className="group flex flex-col gap-2 py-4 sm:flex-row sm:items-center">
      <Link
        href={analysisHref}
        className="flex min-w-0 flex-1 flex-wrap items-start gap-3 rounded-md transition hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:flex-nowrap"
      >
        {content}
        <span className="sr-only">상품 매입가와 마진 분석 열기</span>
      </Link>
      {item.url && (
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-11 shrink-0 self-end rounded-md border border-[var(--border-subtle)] px-3 py-2 text-sm font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:self-center"
        >
          판매처 원문 ↗
        </a>
      )}
    </article>
  );
}

export default function DirectPreviewCard({ q, context }: { q: string; context: Context }) {
  const [demand, setDemand] = useState<Loadable<PreviewOut>>({ status: "loading" });
  const [products, setProducts] = useState<Loadable<MultiSourcePayload>>({ status: "loading" });
  const [interpretation, setInterpretation] = useState<Loadable<ProductInterpretation> | null>(null);
  const [trend, setTrend] = useState<{
    score: number | null;
    series: { period: string; ratio: number }[];
  } | null | undefined>(undefined);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setDemand({ status: "loading" });
    setProducts({ status: "loading" });
    setInterpretation(null);
    setTrend(undefined);
    setActiveGroup(null);

    void fetch(`/api/keyword-preview?q=${encodeURIComponent(q)}`, { signal: controller.signal })
      .then((response) => response.json() as Promise<PreviewOut>)
      .then((data) => setDemand({ status: "ready", data }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setDemand({ status: "error", reason: error instanceof Error ? error.message : String(error) });
        }
      });

    void fetch("/api/trend-buzz", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keywords: [q] }),
      signal: controller.signal,
    })
      .then((response) => response.json() as Promise<{
        ok: boolean;
        rows?: { keyword: string; score: number | null; series: { period: string; ratio: number }[] }[];
      }>)
      .then((payload) => setTrend(payload.ok ? (payload.rows?.[0] ?? null) : null))
      .catch(() => {
        if (!controller.signal.aborted) setTrend(null);
      });

    void (async () => {
      let productsLoaded = false;
      try {
        const response = await fetch("/api/multi-source", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keyword: q, mode: "market" }),
          signal: controller.signal,
        });
        const payload = (await response.json()) as ProductApiResult;
        if (!response.ok || !("items" in payload)) {
          throw new Error("reason" in payload ? payload.reason : `실상품 조회 실패 (${response.status})`);
        }
        setProducts({ status: "ready", data: payload });
        productsLoaded = true;
        const visible = payload.items.filter(
          (item) => SELLING_PLATFORMS.includes(item.platform) && item.matchStatus !== "excluded",
        );
        if (!visible.length) return;

        setInterpretation({ status: "loading" });
        const interpretationResponse = await fetch("/api/product-interpret", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: q,
            items: visible.slice(0, 30).map((item) => ({
              id: `${item.platform}:${item.id}`,
              platform: item.platform,
              title: item.title,
            })),
          }),
          signal: controller.signal,
        });
        const grouped = (await interpretationResponse.json()) as InterpretationApiResult;
        if (!grouped.ok) throw new Error(grouped.reason);
        setInterpretation({ status: "ready", data: grouped });
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason = error instanceof Error ? error.message : String(error);
        if (!productsLoaded) setProducts({ status: "error", reason });
        else setInterpretation({ status: "error", reason });
      }
    })();

    return () => controller.abort();
  }, [q]);

  const marketplaceItems = useMemo(
    () =>
      products.status === "ready"
        ? products.data.items.filter(
            (item) => SELLING_PLATFORMS.includes(item.platform) && item.matchStatus !== "excluded",
          )
        : [],
    [products],
  );
  const selected =
    interpretation?.status === "ready"
      ? interpretation.data.groups.find((group) => group.label === activeGroup)
      : undefined;
  const selectedIds = selected ? new Set(selected.itemIds) : null;
  const shownItems = selectedIds
    ? marketplaceItems.filter((item) => selectedIds.has(`${item.platform}:${item.id}`))
    : marketplaceItems;
  const excludedCount =
    products.status === "ready"
      ? products.data.items.filter(
          (item) => SELLING_PLATFORMS.includes(item.platform) && item.matchStatus === "excluded",
        ).length
      : 0;
  const related = demand.status === "ready" ? (demand.data.related ?? []).slice(0, 12) : [];
  const directRelated = related.filter((row) => row.direct);
  const supplementalRelated = related.filter((row) => !row.direct);
  const demandData = demand.status === "ready" ? demand.data : null;
  // 저장 스냅샷보다 이 검색에서 방금 받은 정확 일치값을 우선한다.
  const stats = demandData?.preview ?? demandData?.stored ?? null;
  const trendRatio = trend?.score;
  const trendState = keywordTrendState(stats?.totalQc, trendRatio);
  const bid1 = demandData?.bids?.find((row) => row.position === 1)?.bid ?? null;
  const bid3 = demandData?.bids?.find((row) => row.position === 3)?.bid ?? null;
  const opportunity = stats
    ? gradeKeyword({
        keyword: q,
        monthlyQc: stats.totalQc,
        adDepth: stats.depth,
        bid: bid3 ?? bid1,
        monthlyClicks: "monthlyClicks" in stats ? stats.monthlyClicks : 0,
        trendRatio,
      })
    : null;
  const performance = demandData?.performance ?? [];
  const performanceTotal = performance.reduce(
    (sum, row) => ({
      impressions: sum.impressions + row.impressions,
      clicks: sum.clicks + row.clicks,
      cost: sum.cost + row.cost,
    }),
    { impressions: 0, clicks: 0, cost: 0 },
  );

  return (
    <div className="space-y-4">
      <nav aria-label="검색 위치" className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]">
        <Link href={branchHref(context)} className="hover:text-[var(--accent-hover)]">카테고리 인기 순위로 돌아가기</Link>
        <span aria-hidden="true" className="text-neutral-300">/</span>
        <span className="font-semibold text-[var(--foreground)]">{q}</span>
      </nav>

      <div className="grid overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] lg:grid-cols-[14rem_minmax(0,1fr)]">
        <aside className="border-b border-[var(--border-subtle)] lg:border-b-0 lg:border-r">
          <header className="px-4 py-4">
            <p className="text-sm font-medium text-[var(--accent-hover)]">검색 결과 해석</p>
            <h2 className="mt-1 text-lg font-semibold">관련 상품 유형</h2>
            <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">
              LLM은 상품명만 묶으며 가격 필드는 읽거나 수정하지 않습니다.
            </p>
          </header>

          <div className="border-y border-[var(--border-subtle)] py-2">
            <button
              type="button"
              onClick={() => setActiveGroup(null)}
              aria-pressed={activeGroup === null}
              className={`flex min-h-11 w-full items-center justify-between px-4 py-2 text-left text-sm transition ${
                activeGroup === null
                  ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-hover)]"
                  : "text-[var(--text-secondary)] hover:bg-neutral-50"
              }`}
            >
              <span>전체 검색결과</span>
              <span className="tabular-nums">{marketplaceItems.length}</span>
            </button>
            {interpretation?.status === "loading" && (
              <p className="px-4 py-2 text-sm text-[var(--text-secondary)]">상품 유형을 묶는 중…</p>
            )}
            {interpretation?.status === "ready" && interpretation.data.groups.map((group) => (
              <button
                key={group.label}
                type="button"
                onClick={() => setActiveGroup(group.label)}
                aria-pressed={activeGroup === group.label}
                className={`flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm transition ${
                  activeGroup === group.label
                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-hover)]"
                    : "text-[var(--text-secondary)] hover:bg-neutral-50"
                }`}
              >
                <span className="truncate">{group.label}</span>
                <span className="shrink-0 tabular-nums">{group.itemIds.length}</span>
              </button>
            ))}
            {interpretation?.status === "error" && (
              <p className="px-4 py-2 text-sm text-[var(--text-secondary)]">
                상품명 자동 묶음 생략 — {interpretation.reason}
              </p>
            )}
          </div>

          <section className="px-4 py-4">
            <h2 className="text-lg font-semibold">네이버 연관 키워드</h2>
            {demand.status === "loading" && (
              <p className="mt-2 text-sm text-[var(--text-secondary)]">수요 신호를 불러오는 중…</p>
            )}
            {demand.status === "error" && (
              <p className="mt-2 text-sm text-red-700">연관 키워드 조회 실패 — {demand.reason}</p>
            )}
            {demand.status === "ready" && (
              <>
                {stats && opportunity && (
                  <div className="mt-3 border-y border-[var(--border-subtle)] py-3 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <span className="text-[var(--text-secondary)]">키워드 탐색 우선도</span>
                        <strong className="mt-1 block text-base">{GRADE_ACTION[gradeByReference(opportunity.score)]}</strong>
                      </div>
                      <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--accent-soft)] px-2.5 py-1.5 font-semibold tabular-nums text-[var(--accent-hover)]">
                        {gradeByReference(opportunity.score)} · {opportunity.score}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2 text-xs font-medium">
                      <span className="rounded-md bg-[var(--accent-soft)] px-2 py-1 text-[var(--accent-hover)]">{trendState.popularityLabel}</span>
                      <span className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[var(--text-secondary)]">12개월 {trendState.directionLabel}</span>
                    </div>
                    {trend?.series.length ? (
                      <div className="mt-3 flex h-12 items-end gap-1" aria-label="네이버 데이터랩 최근 12개월 검색 비율">
                        {trend.series.map((point) => {
                          const max = Math.max(1, ...trend.series.map((item) => item.ratio));
                          return <span key={point.period} title={`${point.period} · ${point.ratio.toFixed(1)}`} className="min-w-1 flex-1 rounded-sm bg-[var(--accent)]/45" style={{ height: `${Math.max(8, point.ratio / max * 100)}%` }} />;
                        })}
                      </div>
                    ) : null}
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
                      <div><dt className="text-[var(--text-secondary)]">월 검색</dt><dd className="font-semibold tabular-nums">{number(stats.totalQc)}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">월 광고 클릭</dt><dd className="font-semibold tabular-nums">{number(stats.monthlyClicks)}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">광고 깊이</dt><dd className="font-semibold tabular-nums">{stats.depth.toFixed(1)} · {stats.compIdx || "미확인"}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">12개월 방향</dt><dd className="font-semibold tabular-nums">{typeof trendRatio === "number" ? `${trendState.directionLabel} · ${trendRatio.toFixed(2)}배` : trendState.directionLabel}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">3위 예상 입찰가</dt><dd className="font-semibold tabular-nums">{bid3 == null ? "미확인" : `${number(bid3)}원`}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">1위 예상 입찰가</dt><dd className="font-semibold tabular-nums">{bid1 == null ? "미확인" : `${number(bid1)}원`}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">3위 입찰 예상 노출</dt><dd className="font-semibold tabular-nums">{performance.length ? number(performanceTotal.impressions) : "미확인"}</dd></div>
                      <div><dt className="text-[var(--text-secondary)]">예상 광고비</dt><dd className="font-semibold tabular-nums">{performance.length ? `${number(performanceTotal.cost)}원` : "미확인"}</dd></div>
                    </dl>
                    <p className="mt-3 text-xs leading-5 text-[var(--text-secondary)]">
                      근거 {opportunity.evidence.observed}/{opportunity.evidence.total} · {demandData?.collectedAt ? `${new Date(demandData.collectedAt).toLocaleString("ko-KR")} 확인 · ` : ""}입찰가·노출·광고비는 검색광고 API 예상값이며 실제 집행 실적이 아닙니다.
                    </p>
                  </div>
                )}
                {related.length ? (
                  <div className="mt-3">
                    <div className="flex items-center justify-between gap-3 pb-1 text-sm">
                      <h3 className="font-medium">직접 연관</h3>
                      <span className="tabular-nums text-[var(--text-secondary)]">{directRelated.length}개</span>
                    </div>
                    {directRelated.length ? (
                      <RelatedKeywordRows rows={directRelated} context={context} />
                    ) : (
                      <p className="py-3 text-sm text-[var(--text-secondary)]">검색어를 직접 포함한 연관어가 없습니다.</p>
                    )}
                    {supplementalRelated.length > 0 && (
                      <details
                        open={directRelated.length === 0}
                        className="border-t border-[var(--border-subtle)] text-sm"
                      >
                        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2 text-[var(--text-secondary)] marker:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]">
                          <span className="font-medium">보충 탐색어</span>
                          <span className="tabular-nums">네이버 분류 기준 {supplementalRelated.length}개</span>
                        </summary>
                        <p className="pb-2 leading-5 text-[var(--text-secondary)]">
                          검색어 문구를 직접 포함하지 않은 카테고리 보조 제안입니다.
                        </p>
                        <RelatedKeywordRows rows={supplementalRelated} context={context} muted />
                      </details>
                    )}
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-[var(--text-secondary)]">
                    연관 키워드 미확인{demand.data.relatedReason ? ` — ${demand.data.relatedReason}` : ""}
                  </p>
                )}
              </>
            )}
          </section>
        </aside>

        <section className="min-w-0 px-5 py-5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-[var(--accent-hover)]">최종 단계 · 등록 실상품</p>
              <h2 className="mt-1 text-lg font-semibold">{selected?.label ?? `“${q}” 검색결과`}</h2>
              {selected?.modifiers.length ? (
                <p className="mt-1 text-sm text-[var(--text-secondary)]">규격·특징: {selected.modifiers.join(" · ")}</p>
              ) : null}
            </div>
            {products.status === "ready" && (
              <p className="text-sm text-[var(--text-secondary)]">
                일치 {shownItems.length.toLocaleString("ko-KR")}건
                {excludedCount ? ` · 다른 상품 ${excludedCount.toLocaleString("ko-KR")}건 제외` : ""}
              </p>
            )}
          </div>

          {products.status === "loading" && (
            <div className="mt-5 space-y-4" aria-live="polite">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex animate-pulse gap-3 border-b border-[var(--border-subtle)] pb-4">
                  <div className="size-[4.5rem] rounded-lg bg-neutral-100" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-4 w-24 rounded bg-neutral-100" />
                    <div className="h-5 w-4/5 rounded bg-neutral-100" />
                    <div className="h-4 w-2/5 rounded bg-neutral-100" />
                  </div>
                </div>
              ))}
              <p className="text-sm text-[var(--text-secondary)]">네이버·쿠팡의 실제 등록 상품을 조회하고 있습니다.</p>
            </div>
          )}
          {products.status === "error" && (
            <p className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              실상품 검색 실패 — {products.reason}
            </p>
          )}
          {products.status === "ready" && (
            <>
              <div className="mt-4 border-y border-[var(--border-subtle)]">
                {products.data.attempts
                  .filter((attempt) =>
                    attempt.platform === "naver" ||
                    attempt.platform === "coupang" ||
                    attempt.platform === "coupang_index"
                  )
                  .map((attempt, index) => (
                    <SourceStatus key={`${attempt.platform}-${index}`} attempt={attempt} />
                  ))}
              </div>
              {shownItems.length ? (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {shownItems.map((item) => (
                    <ProductRow key={`${item.platform}-${item.id}`} item={item} keyword={q} />
                  ))}
                </div>
              ) : (
                <p className="border-b border-[var(--border-subtle)] py-10 text-center text-sm text-[var(--text-secondary)]">
                  일치하는 등록 상품이 없습니다. 위 공급자 상태와 실패 원인을 확인하십시오.
                </p>
              )}
              <p className="pt-3 text-sm text-[var(--text-secondary)]">
                {new Date(products.data.collectedAt).toLocaleString("ko-KR")} 조회 · {products.data.cached ? "저장 결과" : "새 결과"} · 표시 가격은 각 상품 원문 필드입니다.
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
