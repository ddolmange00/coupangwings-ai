/** 카테고리 상세 로딩 골격 — 클릭 즉시 반응하게 한다(무반응 구간 제거). */
export default function Loading() {
  return (
    <div className="space-y-6">
      <div>
        <span className="text-xs text-neutral-500">← 소싱 탐색기</span>
        <div className="mt-1.5 h-7 w-48 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
        <p className="mt-2 flex items-center gap-2 text-sm text-neutral-500">
          <span className="size-2 animate-pulse rounded-full bg-blue-500" />
          키워드 목록 불러오는 중…
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="h-7 w-20 animate-pulse rounded-full bg-neutral-200 dark:bg-neutral-800"
          />
        ))}
      </div>

      <div className="overflow-hidden rounded-2xl border border-neutral-200 dark:border-neutral-800">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-b border-neutral-100 px-4 py-3 last:border-0 dark:border-neutral-800"
          >
            <div className="h-3 flex-1 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
            <div className="h-3 w-16 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/60" />
            <div className="h-3 w-10 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/60" />
          </div>
        ))}
      </div>
    </div>
  );
}
