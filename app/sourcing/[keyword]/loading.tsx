/** 키워드 상세 로딩 골격 — 라이브 시세 조회가 붙어 있어 특히 체감이 크다. */
export default function Loading() {
  return (
    <div className="space-y-6">
      <div>
        <span className="text-xs text-neutral-500">← 소싱 탐색기</span>
        <div className="mt-1.5 h-7 w-40 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
        <p className="mt-2 flex items-center gap-2 text-sm text-neutral-500">
          <span className="size-2 animate-pulse rounded-full bg-blue-500" />
          키워드 지형 불러오는 중…
        </p>
      </div>

      <section className="rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="h-9 w-56 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
        <div className="mt-3 h-3 w-full max-w-md animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/60" />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {[0, 1].map((i) => (
          <div
            key={i}
            className="space-y-2.5 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div className="h-3 w-20 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
            {[0, 1, 2, 3].map((j) => (
              <div key={j} className="flex justify-between gap-3">
                <div className="h-3 w-20 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/60" />
                <div className="h-3 w-16 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/60" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
