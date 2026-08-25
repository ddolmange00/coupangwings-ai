import Link from "next/link";
import { keywordTrends, type KeywordTrendRow } from "@/lib/db";
import SourcingChrome from "../SourcingTabs";
import BuzzPanel from "./BuzzPanel";
import LiveTrendPanel from "./LiveTrendPanel";
import { cachedSync } from "@/lib/coupangCache";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");
const compact = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000) / 10}만` : won(n));

function TrendTable({
  title,
  tone,
  rows,
}: {
  title: string;
  tone: "up" | "down";
  rows: KeywordTrendRow[];
}) {
  const accent =
    tone === "up"
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-rose-600 dark:text-rose-400";
  return (
    <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="border-b border-neutral-100 px-4 py-3 text-sm font-semibold dark:border-neutral-800">
        {title} <span className="ml-1 font-normal text-neutral-400">{rows.length}개</span>
      </h2>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-neutral-500">
          해당 방향으로 변한 키워드가 없습니다.
        </p>
      ) : (
        <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {rows.map((r) => (
            <Link
              key={r.keyword}
              href={`/sourcing/${encodeURIComponent(r.keyword)}`}
              className="grid grid-cols-[minmax(0,1fr)_6rem_6rem] items-center gap-2 px-4 py-2.5 text-sm transition hover:bg-neutral-50 dark:hover:bg-neutral-800/40"
            >
              <span className="truncate font-medium">{r.keyword}</span>
              <span className={`text-right font-semibold tabular-nums ${accent}`}>
                {r.delta > 0 ? "+" : ""}
                {compact(r.delta)}
                {r.delta_pct != null && (
                  <span className="ml-1 text-[11px] font-normal">
                    ({r.delta_pct > 0 ? "+" : ""}
                    {Math.round(r.delta_pct * 100)}%)
                  </span>
                )}
              </span>
              <span className="text-right text-xs tabular-nums text-neutral-500">
                {compact(r.qc_prev)} → {compact(r.qc_now)}
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

/** 변화 추세 — 최근 두 스냅샷의 검색량 차이로 뜨는/식는 키워드를 본다. */
export default function SourcingTrends() {
  ensureSourcingDb();
  const res = cachedSync("sourcing:keywordTrends:20", () => keywordTrends(20)).data;

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="trends"
        subtitle={
          res.ok
            ? `검색량 변화 — ${res.data.prevDate} 대비 ${res.data.latestDate} 기준`
            : "검색량 변화 — 스냅샷 2일 이상 필요"
        }
      />

      <BuzzPanel />

      <LiveTrendPanel />

      {!res.ok ? (
        /* 🔴 계산 불가는 빈 화면이 아니라 사유로 말한다 — 언제 채워지는지까지 */
        <div className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
          {res.reason}
        </div>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <TrendTable title="🔥 검색량 상승" tone="up" rows={res.data.risers} />
            <TrendTable title="🧊 검색량 하락" tone="down" rows={res.data.fallers} />
          </div>

          <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="border-b border-neutral-100 px-4 py-3 text-sm font-semibold dark:border-neutral-800">
              검색량 순위 <span className="ml-1 font-normal text-neutral-400">최신 스냅샷 상위 {res.data.top.length}개</span>
            </h2>
            <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {res.data.top.map((r, i) => {
                const max = res.data.top[0]?.total_qc || 1;
                return (
                  <Link
                    key={r.keyword}
                    href={`/sourcing/${encodeURIComponent(r.keyword)}`}
                    className="flex items-center gap-3 px-4 py-2.5 text-sm transition hover:bg-neutral-50 dark:hover:bg-neutral-800/40"
                  >
                    <span className="w-6 shrink-0 text-right text-xs tabular-nums text-neutral-400">
                      {i + 1}
                    </span>
                    <span className="w-40 shrink-0 truncate font-medium sm:w-56">{r.keyword}</span>
                    {/* 데이터와 데이터 이름만 — 막대는 검색량 크기 그 자체다 */}
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
                      <span
                        className="block h-full rounded-full bg-neutral-800 dark:bg-neutral-300"
                        style={{ width: `${Math.max(2, (r.total_qc / max) * 100)}%` }}
                      />
                    </span>
                    <span className="w-16 shrink-0 text-right text-xs tabular-nums text-neutral-500">
                      {compact(r.total_qc)}
                    </span>
                  </Link>
                );
              })}
              {res.data.top.length === 0 && (
                <p className="px-4 py-8 text-center text-sm text-neutral-500">
                  최신 스냅샷에 키워드가 없습니다.
                </p>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
