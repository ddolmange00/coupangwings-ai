"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { RecommendedCandidate } from "@/lib/keywordResolve";
import { KEYWORD_POLICY } from "@/lib/sourcingPolicy";
import KeywordTable, { type KeywordTableRow } from "./KeywordTable";
import { lineageLabel } from "@/lib/lineageLabel";
import { KeywordAnalysisDrawer } from "./keywords/KeywordWorkbench";

type Payload = {
  ok: boolean;
  reason?: string;
  snapshotDate?: string | null;
  scoredAt?: string | null;
  poolSize?: number;
  totals?: { passed: number; pending: number; legalExcluded: number; unclassified: number; scopeExcluded?: number };
  rows?: RecommendedCandidate[];
};

const n = (value: number | null | undefined) =>
  value == null ? "—" : value.toLocaleString("ko-KR");

function Field({ label, width, children }: { label: string; width: string; children: React.ReactNode }) {
  return (
    <label className={`flex flex-col gap-0.5 ${width}`}>
      <span className="text-[10px] text-[var(--text-secondary)]">{label}</span>
      {children}
    </label>
  );
}

/** 추천 결과 → 공용 키워드 표의 행. 세 진입로가 같은 열을 보도록 여기서만 변환한다. */
const toTableRow = (row: RecommendedCandidate): KeywordTableRow => ({
  keyword: row.keyword,
  top: row.topCategory,
  mid: row.midCategory,
  categorySource: lineageLabel(row.category?.source),
  monthlyQc: row.evidence.monthlyQc,
  supplyCount: row.evidence.supplyCount,
  coverage: row.coverage,
  score: row.recommendScore,
  grade: row.grade,
  lane: row.lane,
  reason: row.reason,
});

/**
 * 오늘 추천 = 자동 소싱과 **같은 선별 함수**(lib/sourcingRun.ts recommendKeywords)의 결과.
 * 큐레이션 카테고리(상위>중위>하위) 안에서 수집된 키워드만, 키워드 점수 순, 중위당 상한을 두고 뽑는다.
 * 순서는 판정(통과 → 확인 대기) 다음 추천 점수 — 화면 점수(추이 포함)로 다시 섞지 않는다.
 */
/** 조건검색 — 값이 빈 칸이면 보내지 않는다(서버가 저장 시점 정책 기본값을 쓴다). */
interface Filters {
  q: string;
  minQc: string;
  minSupply: string;
  minCoverage: string;
  verdict: "" | "통과" | "확인 대기";
}

const EMPTY_FILTERS: Filters = { q: "", minQc: "", minSupply: "", minCoverage: "", verdict: "" };

function toQuery(filters: Filters): string {
  const params = new URLSearchParams({ mode: "recommend", limit: "12" });
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.minQc.trim()) params.set("minQc", filters.minQc.trim());
  if (filters.minSupply.trim()) params.set("minSupply", filters.minSupply.trim());
  if (filters.minCoverage.trim()) params.set("minCoverage", String(Number(filters.minCoverage) / 100));
  if (filters.verdict) params.set("verdict", filters.verdict);
  return params.toString();
}

export default function KeywordRecommendations() {
  const [rows, setRows] = useState<RecommendedCandidate[]>([]);
  const [selected, setSelected] = useState<RecommendedCandidate | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reason, setReason] = useState("");
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [meta, setMeta] = useState<{ snapshot: string | null; scoredAt: string | null; pool: number; passed: number; pending: number; legal: number; scope: number; unclassified: number }>({
    snapshot: null,
    scoredAt: null,
    pool: 0,
    passed: 0,
    pending: 0,
    legal: 0,
    scope: 0,
    unclassified: 0,
  });

  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    void fetch(`/api/keywords/resolve?${toQuery(applied)}`, {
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
          scoredAt: payload.scoredAt ?? null,
          pool: payload.poolSize ?? 0,
          passed: payload.totals?.passed ?? 0,
          pending: payload.totals?.pending ?? 0,
          legal: payload.totals?.legalExcluded ?? 0,
          scope: payload.totals?.scopeExcluded ?? 0,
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
  }, [applied]);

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
              {meta.scoredAt ? ` 채점 ${meta.scoredAt.replace("T", " ").slice(0, 16)}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-4">
            {status === "ready" && (
              <p className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                채점 {n(meta.pool)} · 통과 {n(meta.passed)} · 확인 대기 {n(meta.pending)} · 인증·인허가 제외 {n(meta.legal)}
                {meta.scope > 0 ? ` · 실제 카테고리 범위 밖 ${n(meta.scope)}` : ""}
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

        {/* 조건검색 — 저장된 채점 결과를 읽기만 하므로 즉답이다(실측 1.6ms). 빈 칸은 보내지 않는다. */}
        <form
          className="flex flex-wrap items-end gap-2 border-b border-[var(--border-subtle)] px-1 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            setApplied(filters);
          }}
        >
          <Field label="키워드" width="w-36">
            <input
              type="search"
              value={filters.q}
              onChange={(event) => setFilters((f) => ({ ...f, q: event.target.value }))}
              placeholder="부분 일치"
              className="min-h-9 w-full border-b border-[var(--border-subtle)] bg-transparent px-1 text-xs outline-none focus:border-[var(--accent)]"
            />
          </Field>
          <Field label="월 검색 ≥" width="w-24">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              value={filters.minQc}
              onChange={(event) => setFilters((f) => ({ ...f, minQc: event.target.value }))}
              className="min-h-9 w-full border-b border-[var(--border-subtle)] bg-transparent px-1 text-right text-xs tabular-nums outline-none focus:border-[var(--accent)]"
            />
          </Field>
          <Field label="공급 후보 ≥" width="w-24">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              value={filters.minSupply}
              onChange={(event) => setFilters((f) => ({ ...f, minSupply: event.target.value }))}
              className="min-h-9 w-full border-b border-[var(--border-subtle)] bg-transparent px-1 text-right text-xs tabular-nums outline-none focus:border-[var(--accent)]"
            />
          </Field>
          <Field label="근거 ≥ %" width="w-20">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              value={filters.minCoverage}
              onChange={(event) => setFilters((f) => ({ ...f, minCoverage: event.target.value }))}
              className="min-h-9 w-full border-b border-[var(--border-subtle)] bg-transparent px-1 text-right text-xs tabular-nums outline-none focus:border-[var(--accent)]"
            />
          </Field>
          <Field label="판정" width="w-28">
            <select
              value={filters.verdict}
              onChange={(event) => setFilters((f) => ({ ...f, verdict: event.target.value as Filters["verdict"] }))}
              className="min-h-9 w-full border-b border-[var(--border-subtle)] bg-transparent px-1 text-xs outline-none focus:border-[var(--accent)]"
            >
              <option value="">전체</option>
              <option value="통과">통과</option>
              <option value="확인 대기">확인 대기</option>
            </select>
          </Field>
          <button
            type="submit"
            className="min-h-9 border-b border-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-hover)] hover:bg-[var(--accent-soft)]"
          >
            조건 적용
          </button>
          {(applied.q || applied.minQc || applied.minSupply || applied.minCoverage || applied.verdict) && (
            <button
              type="button"
              onClick={() => {
                setFilters(EMPTY_FILTERS);
                setApplied(EMPTY_FILTERS);
              }}
              className="min-h-9 px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            >
              조건 지우기
            </button>
          )}
        </form>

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
        {passed.length > 0 && (
          <KeywordTable rows={passed.map(toTableRow)} selected={selected?.keyword ?? null} onSelect={(keyword) => setSelected(rows.find((row) => row.keyword === keyword) ?? null)} />
        )}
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
            <KeywordTable rows={pending.map(toTableRow)} selected={selected?.keyword ?? null} onSelect={(keyword) => setSelected(rows.find((row) => row.keyword === keyword) ?? null)} />
          </details>
        )}
      </section>

      {selected && (
        <KeywordAnalysisDrawer row={selected} onClose={() => setSelected(null)} />
      )}
    </>
  );
}
