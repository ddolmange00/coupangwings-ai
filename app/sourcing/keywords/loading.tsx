function Line({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-neutral-100 ${className}`} />;
}

export default function KeywordSearchLoading() {
  return (
    <div className="space-y-6" aria-label="키워드 화면 불러오는 중">
      <div className="space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <Line className="h-7 w-36" />
            <Line className="h-5 w-80 max-w-full" />
          </div>
          <Line className="h-9 w-24" />
        </div>
        <div className="flex gap-3 border-b border-[var(--border-subtle)] pb-2">
          {["w-20", "w-24", "w-20", "w-24"].map((width, index) => (
            <Line key={index} className={`h-5 ${width}`} />
          ))}
        </div>
      </div>

      <Line className="h-11 w-full max-w-2xl" />
      <div className="grid overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-white lg:grid-cols-[13rem_minmax(0,1fr)]">
        <div className="border-b border-[var(--border-subtle)] px-4 py-5 lg:border-b-0 lg:border-r">
          <Line className="h-4 w-32" />
          <Line className="mt-2 h-6 w-44" />
          <div className="mt-5 space-y-4 border-t border-[var(--border-subtle)] pt-4">
            {[0, 1, 2, 3, 4].map((index) => (
              <div key={index} className="flex items-center justify-between gap-4">
                <Line className="h-5 w-36" />
                <Line className="h-4 w-12" />
              </div>
            ))}
          </div>
        </div>
        <div className="px-5 py-5">
          <Line className="h-4 w-28" />
          <Line className="mt-2 h-7 w-52" />
          <div className="mt-5 space-y-4 border-t border-[var(--border-subtle)] pt-4">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="flex items-center gap-3 border-b border-[var(--border-subtle)] pb-4">
                <Line className="size-16 shrink-0" />
                <div className="flex-1 space-y-2">
                  <Line className="h-5 w-4/5" />
                  <Line className="h-4 w-2/5" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
