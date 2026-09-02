"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { GRADE_ACTION, gradeByReference, gradeKeyword, summarize } from "@/lib/grade";
import { keywordTrendState } from "@/lib/keywordTrend";

export interface KeywordOpportunityCandidate {
  keyword: string;
  totalQc: number;
  plAvgDepth: number;
  compIdx: string | null;
  mobileClk: number;
  pcClk: number;
  href: string;
}

type TrendState =
  | { status: "loading" }
  | { status: "ready"; rows: Record<string, { score: number | null; series: { period: string; ratio: number }[] }> }
  | { status: "error"; reason: string };

type BidState =
  | { status: "loading" }
  | { status: "ready"; rows: Record<string, { bid1: number | null; bid3: number | null }>; reason: string | null }
  | { status: "error"; reason: string };

const compact = (value: number) =>
  value >= 10_000 ? `${Math.round(value / 1_000) / 10}만` : Math.round(value).toLocaleString("ko-KR");
const won = (value: number | null | undefined) =>
  typeof value === "number" ? `${value.toLocaleString("ko-KR")}원` : "미확인";

export default function KeywordOpportunityList({ candidates }: { candidates: KeywordOpportunityCandidate[] }) {
  const [trend, setTrend] = useState<TrendState>({ status: "loading" });
  const [bids, setBids] = useState<BidState>({ status: "loading" });
  const keywordKey = candidates.map((row) => row.keyword).join("\u0000");

  useEffect(() => {
    const controller = new AbortController();
    const keywords = candidates.map((row) => row.keyword);
    setTrend({ status: "loading" });
    setBids({ status: "loading" });

    void fetch("/api/trend-buzz", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keywords }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json()) as {
          ok: boolean;
          rows?: { keyword: string; score: number | null; series: { period: string; ratio: number }[] }[];
          reason?: string;
        };
        if (!response.ok || !payload.ok) throw new Error(payload.reason ?? `추이 조회 실패 (${response.status})`);
        const rows: Record<string, { score: number | null; series: { period: string; ratio: number }[] }> = {};
        for (const row of payload.rows ?? []) rows[row.keyword] = { score: row.score, series: row.series };
        setTrend({ status: "ready", rows });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setTrend({ status: "error", reason: error instanceof Error ? error.message : String(error) });
      });

    void fetch("/api/keyword-bids", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keywords }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json()) as {
          ok: boolean;
          rows?: { keyword: string; bid1: number | null; bid3: number | null }[];
          reason?: string | null;
        };
        if (!response.ok || !payload.ok) throw new Error(payload.reason ?? `입찰가 조회 실패 (${response.status})`);
        const rows: Record<string, { bid1: number | null; bid3: number | null }> = {};
        for (const row of payload.rows ?? []) rows[row.keyword] = { bid1: row.bid1, bid3: row.bid3 };
        setBids({ status: "ready", rows, reason: payload.reason ?? null });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setBids({ status: "error", reason: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [keywordKey]);

  const ranked = useMemo(
    () => candidates
      .map((row) => {
        const trendRow = trend.status === "ready" ? trend.rows[row.keyword] : undefined;
        const trendRatio = trendRow?.score;
        const bid = bids.status === "ready" ? bids.rows[row.keyword] : undefined;
        return {
          ...row,
          trendRatio,
          trendState: keywordTrendState(row.totalQc, trendRatio),
          bid1: bid?.bid1 ?? null,
          bid3: bid?.bid3 ?? null,
          opportunity: gradeKeyword({
            keyword: row.keyword,
            monthlyQc: row.totalQc,
            adDepth: row.plAvgDepth,
            bid: bid?.bid3 ?? bid?.bid1 ?? null,
            monthlyClicks: row.mobileClk + row.pcClk,
            trendRatio,
          }),
        };
      })
      .sort((a, b) => b.opportunity.score - a.opportunity.score || b.totalQc - a.totalQc),
    [bids, candidates, trend],
  );

  const pending = [
    trend.status === "loading" ? "12개월 추이" : null,
    bids.status === "loading" ? "순위 입찰가" : null,
  ].filter(Boolean);

  return (
    <div className="mt-4">
      <p aria-live="polite" className="mb-2 text-sm text-[var(--text-secondary)]">
        {pending.length
          ? `${pending.join("·")}를 NAVER API HUB에서 반영하는 중…`
          : "수요·광고경쟁·클릭·12개월 방향·순위 예상입찰가를 종합한 탐색 우선도입니다."}
      </p>
      {(trend.status === "error" || bids.status === "error") && (
        <p className="mb-2 text-sm text-[var(--status-warning)]">
          일부 근거 미반영 — {trend.status === "error" ? trend.reason : ""}
          {trend.status === "error" && bids.status === "error" ? " · " : ""}
          {bids.status === "error" ? bids.reason : ""}
        </p>
      )}
      <div className="overflow-x-auto border-y border-[var(--border-subtle)]">
        <table className="w-full min-w-[48rem] border-collapse text-sm">
          <thead className="bg-neutral-50 text-left text-xs font-medium text-[var(--text-secondary)]">
            <tr>
              <th scope="col" className="w-12 px-3 py-2 text-right">순위</th>
              <th scope="col" className="px-3 py-2">키워드 · 12개월 방향</th>
              <th scope="col" className="px-3 py-2 text-center">등급</th>
              <th scope="col" className="px-3 py-2 text-right">수요</th>
              <th scope="col" className="px-3 py-2 text-right">광고 경쟁</th>
              <th scope="col" className="px-3 py-2 text-right">순위 입찰가</th>
              <th scope="col" className="px-3 py-2">판정</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {ranked.map((row, index) => (
              <tr key={row.keyword} className="group hover:bg-[var(--accent-soft)]">
                <td className="px-3 py-3 text-right tabular-nums text-[var(--text-secondary)]">{index + 1}</td>
                <th scope="row" className="max-w-72 px-3 py-3 text-left font-medium">
                  <Link href={row.href} title={summarize(row.opportunity)} className="block truncate group-hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
                    {row.keyword}
                  </Link>
                  <span className="mt-1 flex flex-wrap gap-1 text-xs font-normal">
                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[var(--accent-hover)]">{row.trendState.popularityLabel}</span>
                    <span className="rounded bg-neutral-100 px-1.5 py-0.5 tabular-nums text-[var(--text-secondary)]">
                      {row.trendState.directionLabel}{typeof row.trendRatio === "number" ? ` · ${row.trendRatio.toFixed(2)}배` : ""}
                    </span>
                  </span>
                </th>
                <td className="px-3 py-3 text-center">
                  <span className="inline-flex rounded-md border border-[var(--border-subtle)] bg-white px-2 py-1 font-semibold tabular-nums text-[var(--accent-hover)]">
                    {gradeByReference(row.opportunity.score)} · {row.opportunity.score}
                  </span>
                </td>
                <td className="px-3 py-3 text-right tabular-nums">
                  <span className="font-medium">{compact(row.totalQc)}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">클릭 {compact(row.mobileClk + row.pcClk)}</span>
                </td>
                <td className="px-3 py-3 text-right tabular-nums">
                  <span className="font-medium">깊이 {row.plAvgDepth.toFixed(1)}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">{row.compIdx || "미확인"}</span>
                </td>
                <td className="px-3 py-3 text-right tabular-nums">
                  <span className="font-medium">3위 {won(row.bid3)}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">1위 {won(row.bid1)}</span>
                </td>
                <td className="px-3 py-3">
                  <span className="font-medium">{GRADE_ACTION[gradeByReference(row.opportunity.score)]}</span>
                  <span className="mt-1 block text-xs text-[var(--text-secondary)]">근거 {row.opportunity.evidence.observed}/{row.opportunity.evidence.total}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">
        입찰가는 네이버의 순위별 예상값이며 실제 CPC·집행비가 아닙니다. 상품수 기반 경쟁강도는 아직 미수집이므로 광고 깊이를 대리 신호로 사용합니다.
      </p>
    </div>
  );
}
