"use client";

import type { Grade } from "@/lib/grade";

/**
 * 키워드 표 — **오늘 추천 · 키워드 검색 · 카테고리가 같은 표를 쓴다**(대표님 2026-09-22: "화면통일 매우 중요").
 *
 * 세 진입로가 서로 다른 열·다른 정렬·다른 진입을 쓰면 같은 키워드를 두고 둘이 다른 화면을 보게 된다.
 * 여기 열은 **키워드 단계에서 판단에 쓰는 것만** 둔다 — 수요(월 검색)·공급 후보·근거 비율·점수·판정.
 * 🔴 마진·매입가는 넣지 않는다. 돈 계산은 SKU 가 정해진 뒤 상품 화면에서만 한다.
 */
export interface KeywordTableRow {
  keyword: string;
  /** 큐레이션 계보 — 상위(쿠팡 대분류) */
  top: string | null;
  /** 중위(쿠팡 중분류) — 추천 쿼터의 단위 */
  mid: string | null;
  /** 상위·중위를 어디서 정했나(쿠팡 판정 / 수집 계보 / 데이터랩 분야) — 칸 툴팁. 모르면 null */
  categorySource?: string | null;
  monthlyQc: number | null;
  supplyCount: number | null;
  /** 채점에 쓴 근거 비율(0~1). 모르면 null */
  coverage: number | null;
  score: number | null;
  grade: Grade | null;
  /** 통과 / 확인 대기 / 제외 — 진입로마다 말이 달라지지 않게 이 세 가지만 쓴다 */
  lane: "통과" | "확인 대기" | "제외" | null;
  /** 한 줄 사유. 없으면 빈 칸이 아니라 "—" */
  reason: string | null;
}

const LANE_TONE: Record<NonNullable<KeywordTableRow["lane"]>, string> = {
  통과: "text-[var(--status-success)]",
  "확인 대기": "text-[var(--text-secondary)]",
  제외: "text-[var(--status-error)]",
};

const n = (value: number | null | undefined) => (value == null ? "—" : value.toLocaleString("ko-KR"));

export default function KeywordTable({
  rows,
  onSelect,
  selected,
  emptyText = "결과가 없습니다.",
}: {
  rows: KeywordTableRow[];
  onSelect: (keyword: string) => void;
  selected?: string | null;
  emptyText?: string;
}) {
  if (rows.length === 0) {
    return <p className="px-2 py-8 text-center text-sm text-[var(--text-secondary)]">{emptyText}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[46rem] text-xs">
        <thead>
          <tr className="border-b border-[var(--border-subtle)] text-left text-[10px] text-[var(--text-secondary)]">
            <th scope="col" className="px-2 py-2 font-medium">키워드</th>
            <th scope="col" className="px-2 py-2 font-medium">상위 › 중위</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">월 검색</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">공급 후보</th>
            <th
              scope="col"
              className="px-2 py-2 text-right font-medium"
              title="점수에 쓴 근거의 가중치 비율 — 모르는 성분은 0점이 아니라 제외한다"
            >
              근거
            </th>
            <th scope="col" className="px-2 py-2 text-right font-medium">점수</th>
            <th scope="col" className="px-2 py-2 font-medium">판정 · 사유</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-subtle)]">
          {rows.map((row) => (
            <tr
              key={row.keyword}
              role="button"
              tabIndex={0}
              aria-label={`${row.keyword} 키워드 분석 열기`}
              aria-current={selected === row.keyword}
              onClick={() => onSelect(row.keyword)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(row.keyword);
                }
              }}
              className={`cursor-pointer outline-none hover:bg-[var(--accent-soft)] focus-visible:bg-[var(--accent-soft)] ${
                selected === row.keyword ? "bg-[var(--accent-soft)]" : ""
              }`}
            >
              <td className="px-2 py-3 font-semibold">{row.keyword}</td>
              <td
                className="max-w-56 truncate px-2 py-2.5 text-[var(--text-secondary)]"
                title={row.categorySource ? `출처: ${row.categorySource}` : undefined}
              >
                {[row.top, row.mid].filter(Boolean).join(" › ") || "—"}
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums">{n(row.monthlyQc)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{n(row.supplyCount)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums text-[var(--text-secondary)]">
                {row.coverage == null ? "—" : `${Math.round(row.coverage * 100)}%`}
              </td>
              <td className="px-2 py-2.5 text-right font-semibold tabular-nums">
                {row.score ?? "—"}
                {row.grade ? <span className="ml-1 font-normal text-[var(--text-secondary)]">{row.grade}</span> : null}
              </td>
              <td className="max-w-80 truncate px-2 py-2.5 text-[var(--text-secondary)]" title={row.reason ?? undefined}>
                {row.lane ? <span className={`mr-1 font-medium ${LANE_TONE[row.lane]}`}>{row.lane}</span> : null}
                {row.reason ?? "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
