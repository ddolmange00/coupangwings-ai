import Link from "next/link";
import type { PortfolioTopic } from "@/lib/topicStats";

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * 내 확정(starred) 포트폴리오(설계 E3).
 * 별표를 누른 키워드가 주제별로 묶여 보이고, 한 주제에 몰리면 경고한다 —
 * 규모 셀러의 리스크는 "못 팔겠다"보다 "한 곳에 다 걸려 있다"다. 필터·강제 없이 신호만.
 */
export default function PortfolioCard({
  topics,
  total,
  warning,
}: {
  topics: PortfolioTopic[];
  total: number;
  warning: string | null;
}) {
  if (total === 0) return null;
  return (
    <section className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">
          내 확정 후보 <span className="tabular-nums">{won(total)}</span>개
        </h2>
        <Link href="/sourcing" className="text-[11px] text-neutral-400 underline-offset-2 hover:text-neutral-600 hover:underline dark:hover:text-neutral-300">
          추천 카드에서 관리 →
        </Link>
      </div>
      <p className="mt-1.5 text-xs text-neutral-500">
        {topics.map((t) => `${t.topic} ${t.n}`).join(" · ")}
      </p>
      {warning && (
        <p
          className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
          role="status"
        >
          ⚠︎ {warning}
        </p>
      )}
    </section>
  );
}
