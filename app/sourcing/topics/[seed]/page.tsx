import Link from "next/link";
import { topicKeywords, type TopicKeywordRow } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";
import SourcingChrome from "../../SourcingTabs";
import Sparkline from "../Sparkline";

export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");

const STATUS_LABEL: Record<string, string> = {
  confirmed: "키워드 통과",
  starred: "★ 키워드 확정",
  candidate: "키워드 확인 대기",
  rejected: "키워드 제외",
  excluded: "키워드 숨김",
};
const STATUS_TONE: Record<string, string> = {
  confirmed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
  starred: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  candidate: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
  rejected: "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400",
  excluded: "bg-neutral-100 text-neutral-400 dark:bg-neutral-800 dark:text-neutral-500",
};

/**
 * 주제 탐색 2단 — 주제 안의 세부 키워드 전개(설계 D11).
 * 각 행이 검색량 추이·경쟁도·광고 깊이를 말하고, 키워드명 클릭으로 심사 3단으로 간다.
 * 심사 화면(/sourcing/[keyword])이 온디맨드 조회를 담당하므로 여기서는 데이터만 보여준다.
 */
export default async function TopicPage({
  params,
}: {
  params: Promise<{ seed: string }>;
}) {
  const { seed: rawSeed } = await params;
  // 상세 라우트와 같은 안전 디코드 — 한글 카테고리명이 인코딩된 채 온다([keyword]/page.tsx 참조)
  let seed = rawSeed;
  try {
    seed = decodeURIComponent(rawSeed);
  } catch {
    /* 이미 디코딩된 경로 — 원값 사용 */
  }

  const res = cachedSync(`sourcing:topicKeywords:${seed}`, () => topicKeywords(seed)).data;
  const rows = res.ok ? res.data : [];
  const reason = res.ok ? null : res.reason;

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="keywords"
        subtitle={`'${seed}' 안의 세부 키워드 ${rows.length}개 — 키워드는 수요·경쟁을 보고, 마진은 상품 SKU를 정한 뒤 계산합니다`}
      />

      <nav aria-label="탐색 위치" className="text-xs text-neutral-400">
        <Link
          href="/sourcing/keywords"
          className="underline-offset-2 hover:text-neutral-600 hover:underline dark:hover:text-neutral-300"
        >
          주제 탐색
        </Link>
        <span className="mx-1.5">›</span>
        <span className="font-medium text-neutral-600 dark:text-neutral-300">{seed}</span>
      </nav>

      {reason ? (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-950/30">
          <p className="text-sm font-semibold text-red-800 dark:text-red-400">키워드 집계 실패</p>
          <p className="mt-1 break-words font-mono text-xs text-red-700 dark:text-red-400">{reason}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <table className="w-full min-w-[680px] text-sm">
            <thead className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="py-2.5 pl-4 pr-3 font-medium">키워드</th>
                <th className="py-2.5 pr-3 font-medium">검색량 추이</th>
                <th className="py-2.5 pr-3 text-right font-medium">월 노출수</th>
                <th className="py-2.5 pr-3 text-center font-medium" title="네이버 검색광고 경쟁도">경쟁도</th>
                <th className="py-2.5 pr-3 text-center font-medium" title="평균 광고 게재 깊이 — 낮을수록 광고 여백">광고 깊이</th>
                <th className="py-2.5 pr-4 text-right font-medium">판정</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-neutral-500">
                    이 주제에 후보가 아직 없습니다 — 트렌드나 검색에서 후보를 추가하면 채워집니다.
                  </td>
                </tr>
              ) : (
                rows.map((row) => <TopicKeywordRowView key={row.keyword} row={row} />)
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TopicKeywordRowView({ row }: { row: TopicKeywordRow }) {
  return (
    <tr className="border-b border-neutral-100 transition last:border-0 hover:bg-neutral-50 dark:border-neutral-800/60 dark:hover:bg-neutral-800/40">
      <td className="py-2.5 pl-4 pr-3">
        <Link
          href={`/sourcing/${encodeURIComponent(row.keyword)}`}
          className="font-medium underline-offset-2 transition hover:text-neutral-900 hover:underline dark:hover:text-white"
        >
          {row.keyword}
        </Link>
      </td>
      <td className="py-2.5 pr-3">
        <Sparkline series={row.series} />
      </td>
      <td className="py-2.5 pr-3 text-right tabular-nums">{won(row.baseQc)}</td>
      <td className="py-2.5 pr-3 text-center text-neutral-500">{row.compIdx || "미상"}</td>
      <td className="py-2.5 pr-3 text-center tabular-nums text-neutral-500">
        {row.depth > 0 ? row.depth : "미상"}
      </td>
      <td className="py-2.5 pr-4 text-right">
        <span
          title={row.gate_note ?? undefined}
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[row.status ?? "candidate"]}`}
        >
          {STATUS_LABEL[row.status ?? "candidate"] ?? row.status}
        </span>
      </td>
    </tr>
  );
}
