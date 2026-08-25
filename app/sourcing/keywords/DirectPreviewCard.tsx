"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import AddCandidateButton from "../AddCandidateButton";

interface PreviewOut {
  ok: boolean;
  q: string;
  found: boolean;
  stored?: {
    totalQc: number;
    pcQc: number;
    mobileQc: number;
    compIdx: string;
    depth: number;
    seed: string | null;
    status: string | null;
  };
  preview?: {
    totalQc: number;
    pcQc: number;
    mobileQc: number;
    compIdx: string;
    depth: number;
    monthlyClicks: number;
    exact: boolean;
  } | null;
  bids?: { position: number; bid: number | null }[];
  bidsReason?: string;
  related?: { keyword: string; totalQc: number; compIdx: string; depth: number; direct: boolean }[];
  relatedReason?: string;
  blocked?: boolean;
  blockReason?: string;
  reason?: string;
}

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * 직접 검색 즉석 분석(설계 B0) — 수집 목록에 없는 키워드도 검색한 순간 답한다.
 * 🔴 심사 자체는 이 카드가 하지 않는다. 수요 개관과 실측 입찰가만 보여주고
 *    "심사하러 가기"로 심사 화면의 온디맨드 조회 체계에 넘긴다 — 로직 이원화 금지(D9).
 */
export default function DirectPreviewCard({ q }: { q: string }) {
  const [data, setData] = useState<PreviewOut | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    setFailed(null);
    fetch(`/api/keyword-preview?q=${encodeURIComponent(q)}`)
      .then((r) => r.json() as Promise<PreviewOut>)
      .then((j) => alive && setData(j))
      .catch((e) => alive && setFailed(String(e)));
    return () => {
      alive = false;
    };
  }, [q]);

  // 🔴 실패를 카드 통째 숨김으로 처리하지 않는다 — "검색했는데 아무것도 안 뜸"의 원인이었다
  if (failed) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
        ‘{q}’ 실시간 분석 실패 — {failed}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      {data === null ? (
        <p className="flex items-center gap-2 text-xs text-neutral-500">
          <span className="size-2 animate-pulse rounded-full bg-blue-500" />
          ‘{q}’ 실시간 분석 중…
        </p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">‘{q}’ 직접 분석</h2>
            <div className="flex items-center gap-2">
              {data.blocked && (
                <span
                  className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/40 dark:text-rose-400"
                  title={data.blockReason}
                >
                  취급 불가
                </span>
              )}
              {/* 팝업이 아니라 심사 화면 진입 + 그곳에서의 자동조회가 정답이다(설계 D9) */}
              <Link
                href={`/sourcing/${encodeURIComponent(q)}`}
                className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-neutral-700 active:scale-[0.98] dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
              >
                심사하러 가기 →
              </Link>
              {!data.found && !data.blocked && <AddCandidateButton keyword={q} size="md" />}
            </div>
          </div>

          {data.reason && (
            <p className="text-xs text-amber-700 dark:text-amber-400">{data.reason}</p>
          )}

          {/* 순위별 평균 입찰가(실측) — "광고 10% 통설"의 시세 근거(설계 Q1) */}
          {data.bids && data.bids.length > 0 && (
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-neutral-500">
              {data.bids
                .filter((b) => b.bid != null)
                .sort((a, b) => a.position - b.position)
                .map((b) => (
                  <span key={b.position}>
                    {b.position}위 평균 입찰가{" "}
                    <strong className="font-semibold tabular-nums text-neutral-700 dark:text-neutral-300">
                      {won(b.bid ?? 0)}원
                    </strong>
                  </span>
                ))}
              <span className="text-neutral-400">네이버 검색광고 Estimate</span>
            </p>
          )}
          {!data.bids && data.bidsReason && (
            <p className="text-[11px] text-neutral-400">입찰가 미확인 — {data.bidsReason}</p>
          )}

          {data.stored ? (
            /* 이미 수집된 키워드 — DB 값 그대로, 외부 호출 없음 */
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
              {[
                ["월 노출수", won(data.stored.totalQc)],
                ["PC/모바일", `${won(data.stored.pcQc)} / ${won(data.stored.mobileQc)}`],
                ["광고경쟁", data.stored.compIdx || "미상"],
                ["평균 광고 깊이", data.stored.depth > 0 ? String(data.stored.depth) : "미상"],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-neutral-400">{label}</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          ) : data.preview ? (
            /* 미수집 키워드 — 검색광고 도구 실시간 응답 */
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
              {[
                ["월 노출수(추정)", won(data.preview.totalQc)],
                ["월 평균 클릭", won(data.preview.monthlyClicks)],
                ["광고경쟁", data.preview.compIdx || "미상"],
                ["평균 광고 깊이", data.preview.depth > 0 ? String(data.preview.depth) : "미상"],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-neutral-400">{label}</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
              {data.preview.totalQc > 0 && data.preview.totalQc < 3000 && (
                <p className="w-full rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                  수요 낮음 — 후보 기준(월 3,000회+)에 못 미칩니다.
                </p>
              )}
            </dl>
          ) : (
            <p className="text-xs text-neutral-500">
              지금은 보여줄 통계가 없습니다. 심사 화면에서 시장가·매입처를 직접 조회할 수 있습니다.
            </p>
          )}

          {/* 네이버 연관 키워드 실시간 — 수집 목록에 없어도 검색한 순간 관련 키워드가 나온다 */}
          {data.related && data.related.length > 0 && (
            <div className="border-t border-neutral-100 pt-3 dark:border-neutral-800">
              <p className="mb-2 text-xs font-medium text-neutral-500">
                연관 키워드{" "}
                <span className="font-normal text-neutral-400">
                  — 네이버 검색광고 실시간
                  {data.related.some((r) => !r.direct) &&
                    " · 직접 포함 연관어가 적어 카테고리 연관어(회색)를 보충했습니다"}
                </span>
              </p>
              <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                {data.related.map((r) => (
                  <li key={r.keyword} className="flex items-center gap-2 text-xs">
                    <Link
                      href={`/sourcing/keywords?q=${encodeURIComponent(r.keyword)}`}
                      title={r.direct ? undefined : "검색어를 포함하지 않는 광고 카테고리 연관어입니다"}
                      className={`min-w-0 flex-1 truncate font-medium underline-offset-2 hover:underline ${
                        r.direct
                          ? "text-neutral-700 dark:text-neutral-300"
                          : "text-neutral-400 dark:text-neutral-500"
                      }`}
                    >
                      {r.keyword}
                    </Link>
                    <span className="shrink-0 tabular-nums text-neutral-400">
                      월 {won(r.totalQc)}
                    </span>
                    {r.compIdx && (
                      <span
                        className={`shrink-0 rounded px-1 py-px text-[10px] ${
                          r.compIdx === "높음"
                            ? "bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400"
                            : r.compIdx === "중간"
                              ? "bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400"
                              : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400"
                        }`}
                      >
                        {r.compIdx}
                      </span>
                    )}
                    <AddCandidateButton keyword={r.keyword} size="sm" />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!data.related && data.relatedReason && (
            <p className="text-[11px] text-neutral-400">연관 키워드 미확인 — {data.relatedReason}</p>
          )}
        </div>
      )}
    </div>
  );
}
