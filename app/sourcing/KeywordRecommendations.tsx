"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { RecommendedCandidate } from "@/lib/keywordResolve";
import { KEYWORD_POLICY } from "@/lib/sourcingPolicy";
import { KeywordAnalysisDrawer } from "./keywords/KeywordWorkbench";

type Payload = {
  ok: boolean;
  reason?: string;
  snapshotDate?: string | null;
  poolSize?: number;
  totals?: { passed: number; pending: number; legalExcluded: number; unclassified: number };
  rows?: RecommendedCandidate[];
};

const n = (value: number | null | undefined) =>
  value == null ? "—" : value.toLocaleString("ko-KR");

/**
 * 오늘 추천 = 자동 소싱과 **같은 선별 함수**(lib/sourcingRun.ts recommendKeywords)의 결과.
 * 큐레이션 카테고리(상위>중위>하위) 안에서 수집된 키워드만, 키워드 점수 순, 중위당 상한을 두고 뽑는다.
 * 순서는 판정(통과 → 확인 대기) 다음 추천 점수 — 화면 점수(추이 포함)로 다시 섞지 않는다.
 */
export default function KeywordRecommendations() {
  const [rows, setRows] = useState<RecommendedCandidate[]>([]);
  const [selected, setSelected] = useState<RecommendedCandidate | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reason, setReason] = useState("");
  const [meta, setMeta] = useState<{ snapshot: string | null; pool: number; passed: number; pending: number; legal: number; unclassified: number }>({
    snapshot: null,
    pool: 0,
    passed: 0,
    pending: 0,
    legal: 0,
    unclassified: 0,
  });

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/keywords/resolve?mode=recommend&limit=12", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json()) as Payload;
        if (!response.ok || !payload.ok) {
          throw new Error(payload.reason ?? `추천 키워드 조회 실패 (${response.status})`);
        }
        setRows(payload.rows ?? []);
        setMeta({
          snapshot: payload.snapshotDate ?? null,
          pool: payload.poolSize ?? 0,
          passed: payload.totals?.passed ?? 0,
          pending: payload.totals?.pending ?? 0,
          legal: payload.totals?.legalExcluded ?? 0,
          unclassified: payload.totals?.unclassified ?? 0,
        });
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setStatus("error");
          setReason(error instanceof Error ? error.message : String(error));
        }
      });
    return () => controller.abort();
  }, []);

  const { passed, pending } = useMemo(() => {
    const byScore = (a: RecommendedCandidate, b: RecommendedCandidate) => b.recommendScore - a.recommendScore;
    return {
      passed: rows.filter((row) => row.lane === "통과").sort(byScore),
      pending: rows.filter((row) => row.lane === "확인 대기").sort(byScore),
    };
  }, [rows]);

  return (
    <>
      <section className="border-y border-[var(--border-subtle)] bg-[var(--surface)]">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-subtle)] px-1 py-3">
          <div>
            <h2 className="text-sm font-semibold">추천 키워드</h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              큐레이션 카테고리 안에서 수요·광고 클릭단가(수익성 증거)·공급·경쟁으로 채점 · 중위 카테고리당 최대 {KEYWORD_POLICY.maxPerMidCategory}개
              {meta.snapshot ? ` · ${meta.snapshot}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-4">
            {status === "ready" && (
              <p className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                채점 {n(meta.pool)} · 통과 {n(meta.passed)} · 확인 대기 {n(meta.pending)} · 인증·인허가 제외 {n(meta.legal)}
                {meta.unclassified > 0 ? ` · 분류 대기 ${n(meta.unclassified)}` : ""}
              </p>
            )}
            <Link
              href="/sourcing/keywords"
              className="inline-flex min-h-11 items-center text-xs font-medium text-[var(--accent-hover)] hover:underline"
            >
              키워드 직접 검색 →
            </Link>
          </div>
        </header>

        {status === "loading" && (
          <p className="px-1 py-8 text-center text-sm text-[var(--text-secondary)]">
            추천 키워드를 불러오고 있습니다…
          </p>
        )}
        {status === "error" && (
          <p className="px-1 py-5 text-sm text-[var(--status-error)]">{reason}</p>
        )}
        {status === "ready" && rows.length === 0 && (
          <p className="px-1 py-8 text-center text-sm text-[var(--text-secondary)]">
            큐레이션 카테고리에서 조건을 넘은 키워드가 없습니다
            {meta.unclassified > 0
              ? ` — 상품성 분류를 아직 못 받은 키워드가 ${n(meta.unclassified)}개입니다(로컬 LLM 분류가 돌아야 풀에 들어옵니다).`
              : " — 다음 수집 뒤에 다시 채점합니다."}
          </p>
        )}
        {status === "ready" && rows.length > 0 && passed.length === 0 && (
          <p className="px-1 py-5 text-sm text-[var(--text-secondary)]">
            근거가 충분한 통과 키워드가 없습니다. 아래 확인 대기는 입찰가·공급·시세 중 빠진 근거가 있는 키워드입니다.
          </p>
        )}
        {passed.length > 0 && <RecommendTable rows={passed} onSelect={setSelected} />}
        {pending.length > 0 && (
          <details className="border-t border-[var(--border-subtle)]">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-1 text-xs font-medium">
              <span>
                확인 대기 {pending.length}개
                <span className="ml-2 font-normal text-[var(--text-secondary)]">
                  근거 비율이 낮아 자동 추출에서 빠진 키워드 — 점수는 참고용
                </span>
              </span>
              <span className="text-[var(--text-secondary)]" aria-hidden>
                ▾
              </span>
            </summary>
            <RecommendTable rows={pending} onSelect={setSelected} />
          </details>
        )}
      </section>

      {selected && (
        <KeywordAnalysisDrawer row={selected} onClose={() => setSelected(null)} />
      )}
    </>
  );
}

function RecommendTable({
  rows,
  onSelect,
}: {
  rows: RecommendedCandidate[];
  onSelect: (row: RecommendedCandidate) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-xs">
        <thead>
          <tr className="border-b border-[var(--border-subtle)] text-left text-[10px] text-[var(--text-secondary)]">
            <th className="px-2 py-2 font-medium">키워드</th>
            <th className="px-2 py-2 font-medium">상위 › 중위</th>
            <th className="px-2 py-2 text-right font-medium">월 검색</th>
            <th className="px-2 py-2 text-right font-medium">공급</th>
            <th className="px-2 py-2 text-right font-medium" title="점수에 쓴 근거의 가중치 비율 — 모르는 성분은 0점이 아니라 제외된다">
              근거
            </th>
            <th className="px-2 py-2 text-right font-medium">점수</th>
            <th className="px-2 py-2 font-medium">사유</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-subtle)]">
          {rows.map((row) => (
            <tr
              key={row.keyword}
              role="button"
              tabIndex={0}
              aria-label={`${row.keyword} 키워드 분석 열기`}
              onClick={() => onSelect(row)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(row);
                }
              }}
              className="cursor-pointer outline-none hover:bg-[var(--accent-soft)] focus-visible:bg-[var(--accent-soft)]"
            >
              <td className="px-2 py-3 font-semibold">{row.keyword}</td>
              <td className="max-w-56 truncate px-2 py-2.5 text-[var(--text-secondary)]">
                {[row.topCategory, row.midCategory].filter(Boolean).join(" › ") || "사용자 추가"}
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums">{n(row.evidence.monthlyQc)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{n(row.evidence.supplyCount)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums text-[var(--text-secondary)]">
                {Math.round(row.coverage * 100)}%
              </td>
              <td className="px-2 py-2.5 text-right font-semibold tabular-nums">{row.recommendScore}</td>
              <td className="max-w-72 truncate px-2 py-2.5 text-[var(--text-secondary)]" title={row.reason}>
                {row.reason}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
