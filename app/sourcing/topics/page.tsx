import Link from "next/link";
import { topicStats, starredPortfolio, dbStatus } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";
import SourcingChrome from "../SourcingTabs";
import PortfolioCard from "./PortfolioCard";
import {
  TOPIC_MIN_CANDIDATES,
  portfolioVerdict,
  type TopicStat,
} from "@/lib/topicStats";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * 주제 탐색 1단 — 핫한 주제 TOP(설계 D11).
 * 🔴 한 화면 한 질문: 여기서는 "어느 주제로 들어갈까"만 답한다. 세부 키워드는 2단,
 *    심사는 3단(/sourcing/[keyword]) — 링크가 단계를 잇는다.
 */
export default function TopicsPage() {
  ensureSourcingDb();
  const db = cachedSync("sourcing:dbStatus", () => dbStatus()).data;
  const res = cachedSync("sourcing:topicStats", () => topicStats()).data;
  const stats = (res.ok ? res.data : []).filter(
    (t) => t.candidates >= TOPIC_MIN_CANDIDATES,
  );
  const reason = res.ok ? null : res.reason;
  const pfRes = cachedSync("sourcing:starredPortfolio", () => starredPortfolio()).data;
  const verdict = portfolioVerdict(pfRes.ok ? pfRes.data : []);

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="topics"
        subtitle={
          db.exists
            ? `핫한 주제 ${stats.length}개 — 주제를 누르면 그 안의 키워드가 펼쳐집니다`
            : (db.reason ?? "적재된 데이터가 없습니다")
        }
      />

      {/* 내 확정 포트폴리오 — 별표가 모인 곳(설계 E3) */}
      <PortfolioCard topics={verdict.topics} total={verdict.total} warning={verdict.warning} />

      {reason ? (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-950/30">
          <p className="text-sm font-semibold text-red-800 dark:text-red-400">주제 집계 실패</p>
          <p className="mt-1 break-words font-mono text-xs text-red-700 dark:text-red-400">{reason}</p>
        </div>
      ) : stats.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
          아직 후보가 3개 이상인 주제가 없습니다 — [최신 수집]을 돌리거나 트렌드에서 후보를 추가하면 채워집니다.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {stats.map((t) => (
            <TopicCard key={t.seed} stat={t} />
          ))}
        </div>
      )}
    </div>
  );
}

function TopicCard({ stat }: { stat: TopicStat }) {
  const trend =
    stat.trendPct == null ? null : Math.round(stat.trendPct);
  return (
    <Link
      href={`/sourcing/topics/${encodeURIComponent(stat.seed)}`}
      className="block rounded-2xl border border-neutral-200 bg-white p-4 transition hover:border-neutral-400 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-neutral-600"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-semibold">{stat.seed}</span>
        {trend != null && (
          <span
            className={`shrink-0 text-[11px] font-semibold tabular-nums ${
              trend > 5
                ? "text-emerald-600 dark:text-emerald-400"
                : trend < -5
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-neutral-400"
            }`}
            title="직전 스냅샷 대비 후보 검색량 변화"
          >
            {trend > 0 ? "+" : ""}
            {trend}%
          </span>
        )}
      </div>
      <p className="mt-2 text-xs text-neutral-500">
        후보 <strong className="font-semibold text-neutral-900 dark:text-white">{won(stat.candidates)}</strong>개
        {" · "}월 노출 합{" "}
        <strong className="font-semibold text-neutral-900 dark:text-white">{won(stat.totalQc)}</strong>회
      </p>
      <p className="mt-2 text-[11px] text-neutral-400">키워드 펼치기 →</p>
    </Link>
  );
}
