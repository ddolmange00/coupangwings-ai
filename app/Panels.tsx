import type { ReactNode } from "react";

/** 화면 공통 헤더 */
export function PageHead({
  title,
  tagline,
  right,
}: {
  title: string;
  tagline: string;
  right?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-neutral-500">{tagline}</p>
      </div>
      {right}
    </div>
  );
}

/** 숫자 카드 */
export function Stat({
  label,
  value,
  sub,
  tone = "plain",
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone?: "plain" | "warn" | "danger" | "good";
}) {
  const toneStyle = {
    plain: "",
    good: "text-emerald-600 dark:text-emerald-400",
    warn: "text-amber-600 dark:text-amber-400",
    danger: "text-red-600 dark:text-red-400",
  }[tone];
  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">
        {label}
      </div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${toneStyle}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-neutral-500">{sub}</div>}
    </div>
  );
}

/**
 * 조회 실패를 조용히 넘기지 않는다(CLAUDE.md §2.6).
 * 빈 결과와 실패는 다른 것이므로 다르게 보여준다.
 */
export function LoadState({
  error,
  empty,
  emptyHint,
}: {
  error?: string;
  empty: boolean;
  emptyHint: string;
}) {
  if (error) {
    return (
      <div className="rounded-xl border border-red-300 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-950/30">
        <p className="text-sm font-semibold text-red-800 dark:text-red-400">조회 실패</p>
        <p className="mt-1 break-words font-mono text-xs text-red-700 dark:text-red-400">
          {error}
        </p>
      </div>
    );
  }
  if (empty) {
    return (
      <div className="rounded-xl border border-dashed border-neutral-300 p-8 text-center dark:border-neutral-700">
        <p className="text-sm text-neutral-500">{emptyHint}</p>
      </div>
    );
  }
  return null;
}

export function Card({
  title,
  right,
  children,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex items-baseline justify-between border-b border-neutral-200 px-4 py-2.5 dark:border-neutral-800">
        <h2 className="text-sm font-semibold">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Table({
  head,
  children,
}: {
  head: string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="border-b border-neutral-200 bg-neutral-50 text-left text-xs uppercase tracking-wide text-neutral-500 dark:border-neutral-800 dark:bg-neutral-800/50">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-4 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">{children}</tbody>
      </table>
    </div>
  );
}

/** 실측으로 확인된 주의사항을 화면에 남긴다 */
export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-neutral-200 bg-neutral-100 p-3 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400">
      {children}
    </p>
  );
}
