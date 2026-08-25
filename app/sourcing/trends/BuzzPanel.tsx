"use client";

import { useState } from "react";
import Link from "next/link";
import AddCandidateButton from "../AddCandidateButton";

/** lib/datalabCrawl.ts DATALAB_CATEGORIES 와 동일 — 서버 모듈(sqlite)을 클라이언트로 못 끌어온다 */
const CATEGORIES = [
  { cid: "50000000", name: "패션의류" },
  { cid: "50000001", name: "패션잡화" },
  { cid: "50000002", name: "화장품/미용" },
  { cid: "50000003", name: "디지털/가전" },
  { cid: "50000004", name: "가구/인테리어" },
  { cid: "50000005", name: "출산/육아" },
  { cid: "50000006", name: "식품" },
  { cid: "50000007", name: "스포츠/레저" },
  { cid: "50000008", name: "생활/건강" },
];

interface RankRow {
  rank: number;
  keyword: string;
  prevRank: number | null;
}

interface Buzz {
  score: number | null;
  series: { period: string; ratio: number }[];
}

/**
 * 유행 신호 — 네이버 쇼핑 카테고리별 인기검색어 TOP20 + 직전 대비 순위 변화.
 * 카테고리를 고르면 그 카테고리만 크롤한다(서버 일일 캐시 — 같은 날 재클릭 공짜).
 */
export default function BuzzPanel() {
  const [cid, setCid] = useState<string | null>(null);
  const [data, setData] = useState<{ category: string; date: string; rows: RankRow[] } | null>(null);
  const [buzz, setBuzz] = useState<Record<string, Buzz>>({});
  const [busy, setBusy] = useState(false);
  const [buzzBusy, setBuzzBusy] = useState(false);
  const [reason, setReason] = useState<string | null>(null);

  async function load(nextCid: string) {
    setCid(nextCid);
    setBusy(true);
    setReason(null);
    setBuzz({});
    try {
      const r = await fetch(`/api/datalab-rank?cid=${nextCid}`);
      const j = await r.json();
      if (j.ok) setData({ category: j.category, date: j.date, rows: j.rows });
      else {
        setData(null);
        setReason(j.reason ?? "인기검색어를 가져오지 못했습니다");
      }
    } catch (e) {
      setData(null);
      setReason(String(e));
    } finally {
      setBusy(false);
    }
  }

  // 공식 데이터랩(NCP API HUB)으로 TOP20 의 12개월 추이를 받는다 — API 4회, 일일 캐시
  async function loadBuzz() {
    if (!data) return;
    setBuzzBusy(true);
    setReason(null);
    try {
      const r = await fetch("/api/trend-buzz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: data.rows.map((row) => row.keyword) }),
      });
      const j = await r.json();
      if (j.ok) {
        const map: Record<string, Buzz> = {};
        for (const row of j.rows as ({ keyword: string } & Buzz)[]) {
          map[row.keyword] = { score: row.score, series: row.series };
        }
        setBuzz(map);
      } else setReason(j.reason ?? "추이를 가져오지 못했습니다");
    } catch (e) {
      setReason(String(e));
    } finally {
      setBuzzBusy(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <div className="border-b border-neutral-100 px-4 py-3 dark:border-neutral-800">
        <h2 className="text-sm font-semibold">
          지금 뜨는 검색어{" "}
          <span className="ml-1 font-normal text-neutral-400">
            네이버 쇼핑 인기검색어 TOP20 · 직전 조회 대비 순위 변화
          </span>
        </h2>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c.cid}
              onClick={() => load(c.cid)}
              disabled={busy}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition disabled:opacity-40 ${
                c.cid === cid
                  ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                  : "border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
              }`}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>

      {reason && (
        <p className="border-b border-neutral-100 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 dark:border-neutral-800 dark:bg-amber-950/30 dark:text-amber-300">
          {reason}
        </p>
      )}

      {busy ? (
        <p className="px-4 py-6 text-sm text-neutral-500">불러오는 중…</p>
      ) : data === null ? (
        !reason && (
          <p className="px-4 py-6 text-sm text-neutral-500">
            카테고리를 고르면 요즘 그 시장에서 뜨는 검색어를 보여줍니다. 첫 조회가 내일의
            &ldquo;순위 변화&rdquo; 기준이 됩니다.
          </p>
        )
      ) : (
        <div className="grid sm:grid-cols-2">
          {data.rows.map((r) => {
            const delta = r.prevRank != null ? r.prevRank - r.rank : null;
            const b = buzz[r.keyword];
            const max = b ? Math.max(1, ...b.series.map((p) => p.ratio)) : 1;
            const pct = b?.score != null ? Math.round((b.score - 1) * 100) : null;
            return (
              <div
                key={r.rank}
                className="flex items-center gap-2.5 border-b border-neutral-50 px-4 py-2 text-sm transition hover:bg-neutral-50 dark:border-neutral-800/60 dark:hover:bg-neutral-800/40"
              >
                <Link
                  href={`/sourcing/keywords?q=${encodeURIComponent(r.keyword)}`}
                  className="flex min-w-0 flex-1 items-center gap-2.5"
                >
                  <span className="w-6 shrink-0 text-right text-xs font-semibold tabular-nums text-neutral-400">
                    {r.rank}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{r.keyword}</span>
                  {/* 공식 데이터랩 12개월 추이 — [추이 확인] 후에만 채워진다 */}
                  {b && (
                    <>
                      <span className="hidden h-5 w-20 items-end gap-px sm:flex" aria-hidden>
                        {b.series.map((p) => (
                          <span
                            key={p.period}
                            title={`${p.period} · ${p.ratio.toFixed(1)}`}
                            className="flex-1 rounded-sm bg-neutral-300 dark:bg-neutral-600"
                            style={{ height: `${Math.max(10, (p.ratio / max) * 100)}%` }}
                          />
                        ))}
                      </span>
                      <span
                        className={`shrink-0 text-[11px] font-semibold tabular-nums ${
                          pct == null
                            ? "text-neutral-400"
                            : pct >= 20
                              ? "text-emerald-600 dark:text-emerald-400"
                              : pct <= -20
                                ? "text-rose-600 dark:text-rose-400"
                                : "text-neutral-500"
                        }`}
                      >
                        {pct == null ? "표본↓" : `${pct > 0 ? "+" : ""}${pct}%`}
                      </span>
                    </>
                  )}
                  <span
                    className={`shrink-0 text-[11px] font-medium tabular-nums ${
                      delta == null
                        ? "text-blue-600 dark:text-blue-400"
                        : delta > 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : delta < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-neutral-400"
                    }`}
                  >
                    {delta == null ? "NEW" : delta > 0 ? `▲${delta}` : delta < 0 ? `▼${-delta}` : "—"}
                  </span>
                </Link>
                <AddCandidateButton keyword={r.keyword} />
              </div>
            );
          })}
        </div>
      )}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
          <p className="text-[11px] text-neutral-400">
            {data.category} · {data.date} 조회 · 키워드를 누르면 내 수집 데이터에서 검색합니다
          </p>
          <button
            onClick={loadBuzz}
            disabled={buzzBusy || Object.keys(buzz).length > 0}
            className="rounded-lg border border-neutral-300 px-3 py-1 text-[11px] font-medium disabled:opacity-40 dark:border-neutral-700"
            title="NAVER API HUB 공식 데이터랩 — 12개월 추이로 '최근 2개월 vs 이전 6개월' 상승률을 계산합니다 (API 4회, 같은 날 재클릭 무료)"
          >
            {buzzBusy ? "추이 확인 중…" : Object.keys(buzz).length > 0 ? "추이 반영됨" : "📈 12개월 추이 확인"}
          </button>
        </div>
      )}
    </section>
  );
}
