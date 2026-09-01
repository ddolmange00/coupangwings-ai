"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import AddCandidateButton from "../AddCandidateButton";

interface TrendItem {
  keyword: string;
  traffic: string;
  newsTitle: string | null;
}

/**
 * 실시간 급상승 검색어(구글 트렌드 KR) — 이슈템·시즌템의 조기 신호.
 * 서버 30분 캐시라 열릴 때 자동으로 부른다(외부 호출 부담 없음).
 */
export default function LiveTrendPanel() {
  const [items, setItems] = useState<TrendItem[] | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [filterInfo, setFilterInfo] = useState<{ filtered: boolean; hidden: number }>({
    filtered: false,
    hidden: 0,
  });

  useEffect(() => {
    let alive = true;
    fetch("/api/google-trends")
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j.ok) {
          setItems(j.items);
          setFilterInfo({ filtered: Boolean(j.filtered), hidden: j.hidden ?? 0 });
        } else setReason(j.reason ?? "불러오지 못했습니다");
      })
      .catch((e) => alive && setReason(String(e)));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section aria-labelledby="google-live">
      <header className="border-b border-[var(--border-subtle)] px-4 py-4">
        <h3 id="google-live" className="text-lg font-semibold">구글 실시간 후보</h3>
        <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">
          이슈·시즌성 조기 신호
          {filterInfo.filtered
            ? filterInfo.hidden > 0
              ? ` · 상품성 없는 검색어 ${filterInfo.hidden}개 숨김`
              : " · 상품성 검색어만"
            : " (LLM 미가동 — 연예·뉴스 섞임)"}
        </p>
      </header>
      {reason ? (
        <p className="px-4 py-4 text-sm text-amber-800">{reason}</p>
      ) : items === null ? (
        <p className="px-4 py-4 text-sm text-[var(--text-secondary)]">불러오는 중…</p>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)]">
          {items.slice(0, 20).map((t, i) => (
            <div
              key={`${t.keyword}-${i}`}
              className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm transition hover:bg-neutral-50"
            >
              <Link
                href={`/sourcing/keywords?q=${encodeURIComponent(t.keyword)}`}
                className="flex min-w-0 flex-1 items-center gap-3"
                title={`${t.keyword} · 정확 수요와 실상품 분석 열기`}
              >
                <span className="w-7 shrink-0 text-right text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{t.keyword}</span>
                  {t.newsTitle && (
                    <span className="block truncate text-xs text-[var(--text-secondary)]" title={t.newsTitle}>{t.newsTitle}</span>
                  )}
                </span>
                {t.traffic && (
                  <span className="shrink-0 text-xs tabular-nums text-[var(--text-secondary)]">
                    {t.traffic}
                  </span>
                )}
              </Link>
              {/* 급상승어를 후보로 직행 — 시효가 짧은 트렌드가 다음 수집을 기다리지 않게(설계 B1) */}
              <AddCandidateButton keyword={t.keyword} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
