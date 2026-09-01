"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { keywordTrendState } from "@/lib/keywordTrend";
import AddCandidateButton from "../AddCandidateButton";

interface CategorySummary {
  cid: string;
  pid: string;
  name: string;
  fullPath: string;
  level: number;
  leaf: boolean;
  rankAvailable: boolean;
}

interface CategoryNode extends CategorySummary {
  parents: { cid: string; name: string }[];
  children: CategorySummary[];
}

interface CategoryContext {
  node: CategoryNode;
  branches: CategorySummary[];
  branchKind: "children" | "siblings";
}

interface RankRow {
  rank: number;
  keyword: string;
  prevRank: number | null;
}

interface RankData {
  category: string;
  date: string;
  rows: RankRow[];
}

interface Buzz {
  score: number | null;
  series: { period: string; ratio: number }[];
}

const categoryHref = (cid: string) => `/sourcing/keywords?cid=${encodeURIComponent(cid)}`;

function keywordHref(cid: string, keyword: string) {
  const params = new URLSearchParams({ cid, q: keyword });
  return `/sourcing/keywords?${params.toString()}`;
}

function LoadingRows() {
  return (
    <div aria-label="카테고리 인기검색어를 불러오는 중" className="divide-y divide-[var(--border-subtle)]">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex min-h-14 items-center gap-3 px-4 py-3">
          <span className="h-3 w-6 animate-pulse rounded bg-neutral-200 motion-reduce:animate-none" />
          <span className="h-4 flex-1 animate-pulse rounded bg-neutral-100 motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  );
}

function Breadcrumb({ node }: { node: CategoryNode }) {
  const crumbs = [...node.parents, { cid: node.cid, name: node.name }];
  return (
    <nav aria-label="카테고리 위치" className="overflow-x-auto">
      <ol className="flex min-w-max items-center gap-2 text-sm text-[var(--text-secondary)]">
        {crumbs.map((crumb, index) => {
          const current = index === crumbs.length - 1;
          return (
            <li key={`${crumb.cid}:${index}`} className="flex items-center gap-2">
              {index > 0 && <span aria-hidden="true">/</span>}
              {current ? (
                <span aria-current="page" className="font-semibold text-[var(--foreground)]">{crumb.name}</span>
              ) : (
                <Link href={categoryHref(crumb.cid)} className="min-h-11 content-center hover:text-[var(--accent-hover)]">
                  {crumb.name}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function RootCategories({ rows }: { rows: CategorySummary[] }) {
  return (
    <section aria-labelledby="naver-category-root" className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]">
      <header className="border-b border-[var(--border-subtle)] px-4 py-4">
        <h2 id="naver-category-root" className="text-lg font-semibold">네이버 쇼핑 전체 분야</h2>
        <p className="mt-1 max-w-[70ch] text-sm leading-5 text-[var(--text-secondary)]">
          분야를 선택하면 네이버의 실제 하위 카테고리와 그 분야에서 클릭된 인기 검색어만 표시합니다.
        </p>
      </header>
      <ol className="grid sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((row) => (
          <li key={row.cid} className="border-b border-[var(--border-subtle)] sm:border-r">
            <Link
              href={categoryHref(row.cid)}
              className="group flex min-h-14 items-center justify-between gap-3 px-4 py-3 transition hover:bg-neutral-50"
            >
              <span className="font-medium group-hover:text-[var(--accent-hover)]">{row.name}</span>
              <span className="text-sm text-[var(--text-secondary)]" aria-hidden="true">→</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

function BranchList({ context }: { context: CategoryContext }) {
  const { node, branches, branchKind } = context;
  return (
    <section className="border-b border-[var(--border-subtle)] lg:border-b-0 lg:border-r">
      <header className="px-4 py-4">
        <h2 className="text-lg font-semibold">{branchKind === "children" ? "하위 카테고리" : "같은 단계 카테고리"}</h2>
        <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">
          {branchKind === "children" ? "더 좁히면 인기 순위의 상품 의미가 정확해집니다." : "현재 분야와 직접 관련된 선택지만 남겼습니다."}
        </p>
      </header>
      {branches.length === 0 ? (
        <p className="border-t border-[var(--border-subtle)] px-4 py-5 text-sm text-[var(--text-secondary)]">
          더 세분화된 카테고리가 없습니다.
        </p>
      ) : (
        <ul className="border-t border-[var(--border-subtle)]">
          {branches.map((branch) => {
            const current = branch.cid === node.cid;
            return (
              <li key={branch.cid}>
                <Link
                  href={categoryHref(branch.cid)}
                  aria-current={current ? "page" : undefined}
                  className={`flex min-h-11 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3 text-sm transition last:border-b-0 ${
                    current
                      ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-hover)]"
                      : "text-[var(--text-secondary)] hover:bg-neutral-50 hover:text-[var(--foreground)]"
                  }`}
                >
                  <span className="truncate" title={branch.fullPath}>{branch.name}</span>
                  <span className="text-xs" aria-hidden="true">{branch.leaf ? "말단" : "→"}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function PopularKeywords({
  cid,
  node,
  data,
  busy,
  reason,
  trendReason,
  buzz,
}: {
  cid: string;
  node: CategoryNode;
  data: RankData | null;
  busy: boolean;
  reason: string | null;
  trendReason: string | null;
  buzz: Record<string, Buzz>;
}) {
  return (
    <section className="min-w-0" aria-labelledby="category-popular-keywords">
      <header className="border-b border-[var(--border-subtle)] px-4 py-4">
        <p className="text-sm font-medium text-[var(--accent-hover)]">네이버 쇼핑 분야 인기검색어</p>
        <h2 id="category-popular-keywords" className="mt-1 text-lg font-semibold">{node.fullPath}</h2>
        <p className="mt-1 max-w-[70ch] text-sm leading-5 text-[var(--text-secondary)]">
          광고 연관어가 아니라 이 카테고리에서 실제 클릭된 TOP20입니다. 검색어를 누르면 정확 검색량·입찰가·실상품을 분석합니다.
        </p>
      </header>

      {reason && (
        <p role="status" className="border-b border-[var(--border-subtle)] bg-red-50 px-4 py-3 text-sm leading-5 text-red-800">
          인기 순위 조회 실패 — {reason}
        </p>
      )}
      {!reason && trendReason && (
        <p role="status" className="border-b border-[var(--border-subtle)] bg-amber-50 px-4 py-3 text-sm leading-5 text-amber-800">
          인기 순위는 정상이며 12개월 방향만 미반영됐습니다 — {trendReason}
        </p>
      )}

      {busy ? (
        <LoadingRows />
      ) : data?.rows.length ? (
        <ol className="divide-y divide-[var(--border-subtle)]">
          {data.rows.map((row) => {
            const rankDelta = row.prevRank == null ? null : row.prevRank - row.rank;
            const trend = buzz[row.keyword];
            const trendState = keywordTrendState(null, trend?.score);
            const max = trend ? Math.max(1, ...trend.series.map((point) => point.ratio)) : 1;
            return (
              <li key={row.rank} className="flex min-h-14 items-center gap-3 px-4 py-2 transition hover:bg-neutral-50">
                <Link href={keywordHref(cid, row.keyword)} className="flex min-w-0 flex-1 items-center gap-3 py-1">
                  <span className="w-7 shrink-0 text-right text-xs font-semibold tabular-nums text-[var(--text-secondary)]">{row.rank}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium" title={row.keyword}>{row.keyword}</span>
                    <span className="mt-1 flex flex-wrap gap-1 text-xs font-normal">
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[var(--accent-hover)]">분야 TOP20</span>
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 tabular-nums text-[var(--text-secondary)]">
                        12개월 {trendState.directionLabel}{typeof trend?.score === "number" ? ` · ${trend.score.toFixed(2)}배` : ""}
                      </span>
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 tabular-nums text-[var(--text-secondary)]">
                        {rankDelta == null ? "순위 신규" : rankDelta > 0 ? `순위 +${rankDelta}` : rankDelta < 0 ? `순위 ${rankDelta}` : "순위 유지"}
                      </span>
                    </span>
                  </span>
                  {trend?.series.length ? (
                    <span className="hidden h-8 w-24 shrink-0 items-end gap-1 xl:flex" aria-label={`${row.keyword} 12개월 추이`}>
                      {trend.series.map((point) => (
                        <span
                          key={point.period}
                          title={`${point.period} · ${point.ratio.toFixed(1)}`}
                          className="min-w-1 flex-1 rounded-sm bg-teal-600/40"
                          style={{ height: `${Math.max(8, point.ratio / max * 100)}%` }}
                        />
                      ))}
                    </span>
                  ) : null}
                </Link>
                <AddCandidateButton keyword={row.keyword} />
              </li>
            );
          })}
        </ol>
      ) : !reason ? (
        <p className="px-4 py-8 text-center text-sm text-[var(--text-secondary)]">이 분야의 인기검색어가 아직 없습니다.</p>
      ) : null}

      {data && (
        <p className="border-t border-[var(--border-subtle)] px-4 py-3 text-xs leading-5 text-[var(--text-secondary)]">
          {data.category} · {data.date} 수집 · 출처: 네이버 데이터랩 쇼핑인사이트
        </p>
      )}
    </section>
  );
}

export default function NaverCategoryExplorer({ initialCid }: { initialCid: string }) {
  const requestId = useRef(0);
  const [context, setContext] = useState<CategoryContext | null>(null);
  const [rank, setRank] = useState<RankData | null>(null);
  const [buzz, setBuzz] = useState<Record<string, Buzz>>({});
  const [busy, setBusy] = useState(true);
  const [reason, setReason] = useState<string | null>(null);
  const [rankReason, setRankReason] = useState<string | null>(null);
  const [trendReason, setTrendReason] = useState<string | null>(null);

  useEffect(() => {
    const token = ++requestId.current;
    const controller = new AbortController();
    setBusy(true);
    setReason(null);
    setRankReason(null);
    setTrendReason(null);
    setRank(null);
    setBuzz({});

    async function load() {
      try {
        const categoryResponse = await fetch(`/api/datalab-categories?cid=${encodeURIComponent(initialCid)}`, {
          signal: controller.signal,
        });
        const categoryPayload = await categoryResponse.json();
        if (!categoryResponse.ok || !categoryPayload.ok) {
          throw new Error(categoryPayload.reason ?? "네이버 카테고리를 가져오지 못했습니다");
        }
        if (token !== requestId.current) return;
        const nextContext = categoryPayload as CategoryContext & { ok: true };
        setContext(nextContext);
        if (initialCid === "0") return;

        const rankResponse = await fetch(`/api/datalab-rank?cid=${encodeURIComponent(initialCid)}`, {
          signal: controller.signal,
        });
        const rankPayload = await rankResponse.json();
        if (!rankResponse.ok || !rankPayload.ok) {
          if (token === requestId.current) setRankReason(rankPayload.reason ?? "인기검색어를 가져오지 못했습니다");
          return;
        }
        if (token !== requestId.current) return;
        const nextRank = { category: rankPayload.category, date: rankPayload.date, rows: rankPayload.rows as RankRow[] };
        setRank(nextRank);
        setBusy(false);

        try {
          const trendResponse = await fetch("/api/trend-buzz", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keywords: nextRank.rows.map((row) => row.keyword) }),
            signal: controller.signal,
          });
          const trendPayload = await trendResponse.json();
          if (!trendResponse.ok || !trendPayload.ok) {
            throw new Error(trendPayload.reason ?? "12개월 방향을 가져오지 못했습니다");
          }
          if (token !== requestId.current) return;
          const nextBuzz: Record<string, Buzz> = {};
          for (const row of trendPayload.rows as ({ keyword: string } & Buzz)[]) {
            nextBuzz[row.keyword] = { score: row.score, series: row.series };
          }
          setBuzz(nextBuzz);
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return;
          if (token === requestId.current) setTrendReason(error instanceof Error ? error.message : String(error));
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (token === requestId.current) {
          setContext(null);
          setReason(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (token === requestId.current) setBusy(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [initialCid]);

  if (reason) {
    return (
      <section role="status" className="rounded-lg border border-red-200 bg-red-50 px-4 py-4 text-sm leading-5 text-red-800">
        카테고리 탐색 실패 — {reason}
      </section>
    );
  }
  if (!context) {
    return (
      <section aria-live="polite" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]">
        <LoadingRows />
      </section>
    );
  }
  if (initialCid === "0") return <RootCategories rows={context.branches} />;

  return (
    <div className="space-y-4">
      <Breadcrumb node={context.node} />
      <div className="grid overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] lg:grid-cols-[17rem_minmax(0,1fr)]">
        <BranchList context={context} />
        <PopularKeywords
          cid={initialCid}
          node={context.node}
          data={rank}
          busy={busy}
          reason={rankReason}
          trendReason={trendReason}
          buzz={buzz}
        />
      </div>
    </div>
  );
}
