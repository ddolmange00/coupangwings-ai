"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { DraftStatus, ProductDraft } from "@/lib/productDraft";

type VisibleStatus = Extract<DraftStatus, "draft" | "ai_reviewed" | "approved">;
type Filter = "all" | VisibleStatus;

const STATUS: Record<VisibleStatus, { label: string; tone: string }> = {
  draft: {
    label: "검수 전",
    tone: "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300",
  },
  ai_reviewed: {
    label: "AI 검수",
    tone: "border-sky-300 text-sky-700 dark:border-sky-800 dark:text-sky-300",
  },
  approved: {
    label: "승인됨",
    tone: "border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300",
  },
};

function registrationHref(draft: ProductDraft): string {
  const query = new URLSearchParams({
    no: draft.supplyNo,
    draftId: draft.id,
    keyword: draft.keyword,
    market: draft.supplySource === "도매꾹" ? "dome" : "supply",
  });
  return `/products/new?${query.toString()}`;
}

export default function RegistrationDraftQueue({
  drafts,
  selectedId,
}: {
  drafts: ProductDraft[];
  selectedId: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  const counts = useMemo(
    () =>
      drafts.reduce<Record<string, number>>((acc, draft) => {
        acc[draft.status] = (acc[draft.status] ?? 0) + 1;
        return acc;
      }, {}),
    [drafts],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("ko");
    return drafts.filter((draft) => {
      if (filter !== "all" && draft.status !== filter) return false;
      if (!q) return true;
      return [draft.title, draft.keyword, draft.supplyNo, draft.supplySource]
        .join(" ")
        .toLocaleLowerCase("ko")
        .includes(q);
    });
  }, [drafts, filter, query]);

  const filters: Array<[Filter, string, number]> = [
    ["all", "전체", drafts.length],
    ["approved", "승인", counts.approved ?? 0],
    ["ai_reviewed", "AI 검수", counts.ai_reviewed ?? 0],
    ["draft", "검수 전", counts.draft ?? 0],
  ];

  return (
    <section className="overflow-hidden border-y border-[var(--border-subtle)] bg-[var(--surface)]">
      <header className="border-b border-[var(--border-subtle)] px-1 py-3 sm:px-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-baseline gap-2">
              <h2 className="text-sm font-semibold">자동 생성 상세페이지</h2>
              <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                {drafts.length}건
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">
              자동 소싱이 만든 초안입니다. 상태로 좁히거나 상품명·키워드·상품번호로 찾을 수 있습니다.
            </p>
          </div>
          <Link
            href="/sourcing/drafts"
            className="inline-flex min-h-10 items-center text-[11px] font-medium text-[var(--accent)] hover:underline"
          >
            검수 목록 전체 보기 →
          </Link>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-h-9 items-end gap-3 overflow-x-auto">
            {filters.map(([value, label, count]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
                className={`whitespace-nowrap border-b-2 pb-1 text-[11px] font-medium ${
                  filter === value
                    ? "border-[var(--accent)] text-[var(--accent)]"
                    : "border-transparent text-[var(--text-secondary)] hover:border-neutral-300"
                }`}
              >
                {label} <span className="tabular-nums">{count}</span>
              </button>
            ))}
          </div>
          <label className="ml-auto flex min-h-9 min-w-44 flex-1 items-center border-b border-[var(--border-subtle)] sm:max-w-72">
            <span className="sr-only">자동 생성 초안 검색</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="상품명 · 키워드 · 상품번호"
              className="w-full bg-transparent px-1 text-xs outline-none placeholder:text-[var(--text-secondary)]"
            />
          </label>
        </div>
      </header>

      {visible.length === 0 ? (
        <div className="px-2 py-8 text-center text-sm text-[var(--text-secondary)]">
          {drafts.length === 0
            ? "아직 자동 생성된 등록 초안이 없습니다."
            : "조건에 맞는 초안이 없습니다."}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)] xl:max-h-[32rem] xl:overflow-y-auto">
          {visible.map((draft) => {
            const status = STATUS[draft.status as VisibleStatus];
            const hasDetail = (draft.sections?.length ?? 0) > 0;
            const selected = draft.id === selectedId;
            return (
              <div
                key={draft.id}
                className={`grid gap-2 px-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center ${
                  selected ? "bg-[var(--accent-soft)] shadow-[inset_3px_0_0_var(--accent)]" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`border-b px-1 py-0.5 text-[10px] font-semibold ${status?.tone ?? ""}`}
                    >
                      {status?.label ?? draft.status}
                    </span>
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      {hasDetail ? "상세 있음" : "초안만"}
                    </span>
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      {draft.keyword}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold">{draft.title}</div>
                  <div className="mt-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                    {draft.supplySource} #{draft.supplyNo} · 매입{" "}
                    {draft.supplyCost.toLocaleString("ko-KR")}원 → 권장{" "}
                    {draft.price.mid.toLocaleString("ko-KR")}원
                    {draft.marginRate != null
                      ? ` · 예상마진 ${(draft.marginRate * 100).toFixed(1)}%`
                      : ""}
                  </div>
                </div>
                <Link
                  href={registrationHref(draft)}
                  className="inline-flex min-h-11 items-center justify-center border-b-2 border-[var(--accent)] px-2 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  {draft.status === "approved" ? "등록 열기" : "상세 보기"}
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
