/**
 * 소싱 탐색기 로딩 골격.
 *
 * 🔴 왜 필요한가: 이 화면은 38만행 집계라 콜드 스타트가 수 초~수십 초다. 그동안
 *    Next 는 **이전 화면을 그대로 붙잡고 있어** 눌러도 아무 반응이 없는 것처럼 보였다
 *    (대표님 실측: "26초간 무반응"). loading.tsx 가 있으면 클릭 즉시 이 골격으로 바뀐다.
 */
function Bar({ w }: { w: string }) {
  return (
    <div
      className="h-3 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800"
      style={{ width: w }}
    />
  );
}

function CardSkeleton() {
  return (
    <div className="rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex items-baseline justify-between gap-2">
        <Bar w="40%" />
        <Bar w="20%" />
      </div>
      <div className="mt-4">
        <div className="h-7 w-28 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800" />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-neutral-100 pt-3 dark:border-neutral-800">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col items-center gap-1.5">
            <Bar w="60%" />
            <Bar w="80%" />
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-1">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-5 w-14 animate-pulse rounded bg-neutral-100 dark:bg-neutral-800/60"
          />
        ))}
      </div>
    </div>
  );
}

export default function Loading() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">소싱 탐색기</h1>
        <p className="mt-1 flex items-center gap-2 text-sm text-neutral-500">
          <span className="size-2 animate-pulse rounded-full bg-blue-500" />
          리포트 계산 중… <span className="text-xs text-neutral-400">첫 실행만 오래 걸립니다</span>
        </p>
      </div>

      <section className="space-y-4">
        <Bar w="220px" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <CardSkeleton key={i} />
          ))}
        </div>
      </section>
    </div>
  );
}
