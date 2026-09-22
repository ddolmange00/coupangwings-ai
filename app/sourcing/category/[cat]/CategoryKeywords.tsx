"use client";

import { useState } from "react";
import type { KeywordCandidate } from "@/lib/keywordResolve";
import type { KeywordScoreRow } from "@/lib/db";
import KeywordTable, { type KeywordTableRow } from "@/app/sourcing/KeywordTable";
import { KeywordAnalysisDrawer } from "@/app/sourcing/keywords/KeywordWorkbench";

/**
 * 카테고리 상세의 키워드 목록 — **오늘 추천·키워드 검색과 같은 표, 같은 분석 드로어**를 쓴다
 * (대표님 2026-09-22: "직접 키워드 검색했을 때 나오는 화면과 카테고리 타서 나오는 화면이 동일해야 한다").
 *
 * 카테고리 화면은 저장된 스냅샷 행(검색량·광고 깊이·게이트 판정)만 갖고 있으므로,
 * 행을 누른 뒤에 그 키워드 하나만 분석(성분·추이·상품 후보)을 불러온다 — 목록을 열 때 전부 부르지 않는다.
 */
export interface CategoryKeywordRow {
  keyword: string;
  cat1: string | null;
  cat2: string | null;
  total_qc: number;
  status: string | null;
  gate_note: string | null;
  match_n: number | null;
}

const STATUS_LANE: Record<string, KeywordTableRow["lane"]> = {
  confirmed: "통과",
  starred: "통과",
  candidate: "확인 대기",
  rejected: "제외",
  hidden: "제외",
};

export default function CategoryKeywords({
  groups,
  scores,
}: {
  groups: [string, CategoryKeywordRow[]][];
  /** 수집 때 굳힌 채점(keyword_score) — 오늘 추천·키워드 검색과 같은 값을 보여주기 위해 화면이 다시 계산하지 않는다. */
  scores: Record<string, KeywordScoreRow>;
}) {
  const [selected, setSelected] = useState<KeywordCandidate | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const open = async (keyword: string) => {
    setLoading(keyword);
    setReason("");
    try {
      const response = await fetch(`/api/keywords/resolve?mode=search&q=${encodeURIComponent(keyword)}`, {
        cache: "no-store",
      });
      const payload = (await response.json()) as { ok: boolean; reason?: string; rows?: KeywordCandidate[] };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.reason ?? `키워드 분석 조회 실패 (${response.status})`);
      }
      const row = payload.rows?.find((r) => r.keyword === keyword) ?? payload.rows?.[0] ?? null;
      if (!row) throw new Error(`"${keyword}" 분석 결과가 비어 있습니다`);
      setSelected(row);
    } catch (error) {
      setReason(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(null);
    }
  };

  return (
    <>
      {reason && <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{reason}</p>}
      {groups.map(([cat2, rows]) => (
        <section key={cat2} className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">{cat2}</h2>
            <span className="text-xs text-[var(--text-secondary)]">
              키워드 {rows.length.toLocaleString("ko-KR")}개 · 월 검색 합{" "}
              {rows.reduce((sum, row) => sum + row.total_qc, 0).toLocaleString("ko-KR")}회
              {loading ? ` · ${loading} 분석 여는 중…` : ""}
            </span>
          </div>
          <div className="border-y border-[var(--border-subtle)] bg-[var(--surface)]">
            <KeywordTable
              rows={rows.map((row) => toTableRow(row, scores[row.keyword]))}
              selected={selected?.keyword ?? null}
              onSelect={(keyword) => void open(keyword)}
              emptyText="이 중분류에 최신 스냅샷 키워드가 없습니다."
            />
          </div>
        </section>
      ))}

      {selected && <KeywordAnalysisDrawer row={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function toTableRow(row: CategoryKeywordRow, score: KeywordScoreRow | undefined): KeywordTableRow {
  // 채점 저장분이 있으면 그 값을 그대로 쓴다(다시 계산하지 않는다). 없으면 0 으로 지어내지 않고 모름(—)이다.
  const lane: KeywordTableRow["lane"] = score?.legalBlocked || score?.scopeBlocked
    ? "제외"
    : score?.verdict === "통과" || score?.verdict === "확인 대기"
      ? score.verdict
      : row.status
        ? (STATUS_LANE[row.status] ?? null)
        : null;
  // 상위·중위는 이 행을 이 구역에 넣은 소속(lib/db.ts keywordLineageSql — 쿠팡 판정 → 수집 계보) 그대로 —
  // 구역과 칸이 다른 표를 읽으면 "매트/시트/쿠션 구역의 생활용품" 같은 줄이 생긴다. 추천의 top/mid 도 같은 규칙이다.
  return {
    keyword: row.keyword,
    top: row.cat1,
    mid: row.cat2,
    monthlyQc: row.total_qc,
    supplyCount: score?.supplyCount ?? null,
    coverage: score?.coverage ?? null,
    score: score?.score ?? null,
    grade: null,
    lane,
    reason:
      score?.blockedReason ??
      score?.scopeReason ??
      score?.reason ??
      row.gate_note ??
      (row.match_n != null && row.match_n > 0 ? `동일상품 확인 SKU ${row.match_n.toLocaleString("ko-KR")}개` : null),
  };
}
