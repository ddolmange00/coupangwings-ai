"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { keywordTrendState } from "@/lib/keywordTrend";
import { DATALAB_CATEGORIES } from "@/lib/datalabCategories";
import AddCandidateButton from "../AddCandidateButton";

interface RankRow {
  rank: number;
  keyword: string;
  prevRank: number | null;
}

interface Buzz {
  score: number | null;
  series: { period: string; ratio: number }[];
}

/** 네이버 쇼핑 인기 순위를 발견하고, 같은 키워드의 공식 API HUB 12개월 방향을 붙인다. */
export default function BuzzPanel() {
  const requestId = useRef(0);
  const [cid, setCid] = useState<string | null>(null);
  const [data, setData] = useState<{ category: string; date: string; rows: RankRow[] } | null>(null);
  const [buzz, setBuzz] = useState<Record<string, Buzz>>({});
  const [busy, setBusy] = useState(false);
  const [buzzBusy, setBuzzBusy] = useState(false);
  const [rankReason, setRankReason] = useState<string | null>(null);
  const [trendReason, setTrendReason] = useState<string | null>(null);

  async function loadTrends(rows: RankRow[], token: number) {
    setBuzzBusy(true);
    setTrendReason(null);
    try {
      const response = await fetch("/api/trend-buzz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: rows.map((row) => row.keyword) }),
      });
      const payload = await response.json();
      if (token !== requestId.current) return;
      if (!response.ok || !payload.ok) throw new Error(payload.reason ?? "12개월 추이를 가져오지 못했습니다");
      const next: Record<string, Buzz> = {};
      for (const row of payload.rows as ({ keyword: string } & Buzz)[]) {
        next[row.keyword] = { score: row.score, series: row.series };
      }
      setBuzz(next);
    } catch (error) {
      if (token === requestId.current) setTrendReason(error instanceof Error ? error.message : String(error));
    } finally {
      if (token === requestId.current) setBuzzBusy(false);
    }
  }

  async function load(nextCid: string) {
    const token = ++requestId.current;
    setCid(nextCid);
    setBusy(true);
    setRankReason(null);
    setTrendReason(null);
    setBuzz({});
    try {
      const response = await fetch(`/api/datalab-rank?cid=${nextCid}`);
      const payload = await response.json();
      if (token !== requestId.current) return;
      if (!response.ok || !payload.ok) throw new Error(payload.reason ?? "인기검색어를 가져오지 못했습니다");
      const next = { category: payload.category, date: payload.date, rows: payload.rows as RankRow[] };
      setData(next);
      void loadTrends(next.rows, token);
    } catch (error) {
      if (token === requestId.current) {
        setData(null);
        setRankReason(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (token === requestId.current) setBusy(false);
    }
  }

  return (
    <section aria-labelledby="naver-popular">
      <header className="border-b border-[var(--border-subtle)] px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 id="naver-popular" className="text-lg font-semibold">네이버 쇼핑 인기 키워드</h3>
            <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">
              현재 TOP20은 인기도, 12개월 API HUB는 상승·하락 방향입니다.
            </p>
          </div>
          {buzzBusy && <span className="text-xs font-medium text-[var(--accent-hover)]">12개월 추이 반영 중…</span>}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {DATALAB_CATEGORIES.map((category) => (
            <button
              key={category.cid}
              type="button"
              onClick={() => void load(category.cid)}
              disabled={busy}
              className={`min-h-11 rounded-md border px-3 py-2 text-sm font-medium transition disabled:opacity-40 ${
                category.cid === cid
                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                  : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-neutral-50 hover:text-[var(--foreground)]"
              }`}
            >
              {category.name}
            </button>
          ))}
        </div>
      </header>

      {(rankReason || trendReason) && (
        <p className="border-b border-[var(--border-subtle)] bg-amber-50 px-4 py-3 text-sm leading-5 text-amber-800">
          {rankReason ?? `12개월 방향 미반영 — ${trendReason}`}
        </p>
      )}

      {busy ? (
        <p className="px-4 py-6 text-sm text-[var(--text-secondary)]">인기 순위를 불러오는 중…</p>
      ) : data === null ? (
        !rankReason && (
          <p className="px-4 py-6 text-sm text-[var(--text-secondary)]">
            시장을 선택하면 인기 순위와 12개월 방향을 함께 계산합니다.
          </p>
        )
      ) : (
        <div className="divide-y divide-[var(--border-subtle)]">
          {data.rows.map((row) => {
            const rankDelta = row.prevRank == null ? null : row.prevRank - row.rank;
            const trend = buzz[row.keyword];
            const state = keywordTrendState(null, trend?.score);
            const max = trend ? Math.max(1, ...trend.series.map((point) => point.ratio)) : 1;
            return (
              <div key={row.rank} className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm transition hover:bg-neutral-50">
                <Link href={`/sourcing/keywords?q=${encodeURIComponent(row.keyword)}`} className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="w-7 shrink-0 text-right text-xs font-semibold tabular-nums text-[var(--text-secondary)]">{row.rank}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={row.keyword}>{row.keyword}</span>
                    <span className="mt-1 flex flex-wrap gap-1 text-xs font-normal">
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[var(--accent-hover)]">인기 TOP20</span>
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 tabular-nums text-[var(--text-secondary)]">
                        12개월 {state.directionLabel}{typeof trend?.score === "number" ? ` · ${trend.score.toFixed(2)}배` : ""}
                      </span>
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 tabular-nums text-[var(--text-secondary)]">
                        {rankDelta == null ? "순위 신규" : rankDelta > 0 ? `순위 +${rankDelta}` : rankDelta < 0 ? `순위 ${rankDelta}` : "순위 유지"}
                      </span>
                    </span>
                  </span>
                  {trend?.series.length ? (
                    <span className="hidden h-8 w-28 shrink-0 items-end gap-1 sm:flex" aria-label={`${row.keyword} 12개월 추이`}>
                      {trend.series.map((point) => (
                        <span key={point.period} title={`${point.period} · ${point.ratio.toFixed(1)}`} className="min-w-1 flex-1 rounded-sm bg-teal-600/40" style={{ height: `${Math.max(8, point.ratio / max * 100)}%` }} />
                      ))}
                    </span>
                  ) : null}
                </Link>
                <AddCandidateButton keyword={row.keyword} />
              </div>
            );
          })}
        </div>
      )}
      {data && (
        <p className="border-t border-[var(--border-subtle)] px-4 py-3 text-xs leading-5 text-[var(--text-secondary)]">
          {data.category} · {data.date} 조회 · 키워드를 누르면 정확 수요·입찰가·실상품 분석으로 이동합니다.
        </p>
      )}
    </section>
  );
}
