import Link from "next/link";
import { categoryReport, REPORT_SCOPE_LABEL } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";

const won = (n: number) => n.toLocaleString("ko-KR");

/** 10만개 키워드를 그대로 보여주면 아무도 못 읽는다 — 만/억 단위로 접는다. */
export function compact(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}억`;
  if (n >= 10_000) return `${Math.round(n / 1000) / 10}만`;
  return won(n);
}

/**
 * 🔴 등급은 **구성요소가 보이는 컷오프**다. 가중합 점수 같은 검증 안 된 합성지표를
 *    화면에 띄우지 않는다(CLAUDE.md §6). 컷오프는 툴팁에 그대로 적는다.
 */
const GRADE_TOOLTIP =
  "유력 후보(confirmed·상품 키워드) 수와 매칭 기회(matched·마진+) 건수로 나눈 3단계입니다. " +
  "기회 많음 = 유력 10개 이상 또는 매칭 기회 1건 이상 · 보통 = 유력 3개 이상 · " +
  "그 미만은 아직 빈약. 전부 [계산]이며 판매 성과와 대조한 적은 없습니다.";

const GRADE_STYLE: Record<string, string> = {
  strong: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
  mid: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300",
  weak: "bg-neutral-100 text-neutral-400 dark:bg-neutral-800 dark:text-neutral-500",
};

function gradeOf(g: { strong: number; matched: number | null }): {
  tier: string;
  label: string;
} {
  if (g.strong >= 10 || (g.matched ?? 0) >= 1) return { tier: "strong", label: "기회 많음" };
  if (g.strong >= 3) return { tier: "mid", label: "보통" };
  return { tier: "weak", label: "아직 빈약" };
}

/**
 * 대분류 카테고리 카드 그리드 — 소싱 화면의 첫 층.
 *
 * 설계 원칙: 키워드 10만개는 목록이 아니라 **리포트**로 읽어야 한다.
 * 카드 하나 = "이 카테고리에 얼마나 큰 수요가 있고, 그중 몇 개가 실제 기회인가".
 * 숫자는 전부 실측 집계이고 점수·지수 같은 미검증 파생값은 만들지 않았다(CLAUDE.md §6).
 */
export default function CategoryReport() {
  // 프로세스 수명 캐시 — 수집이 끝나거나 "최신 수집"을 누르면 무효화된다(scope='sourcing')
  const res = cachedSync("sourcing:categoryReport", () => categoryReport()).data;

  if (!res.ok) {
    return (
      <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-800/50 dark:bg-amber-950/30">
        <h2 className="text-base font-semibold text-amber-900 dark:text-amber-300">
          카테고리 리포트를 만들 수 없습니다
        </h2>
        <p className="mt-1 text-sm text-amber-800 dark:text-amber-400">{res.reason}</p>
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-500">
          분류가 붙기 전까지는 아래 &ldquo;추적 대상 선별&rdquo;과 키워드 표로 판단합니다.
        </p>
      </section>
    );
  }

  const r = res.data;
  const pct = r.totalKeywords > 0 ? (r.classified / r.totalKeywords) * 100 : 0;
  const totalMatched = r.matchReason
    ? null
    : r.groups.reduce((n, g) => n + (g.matched ?? 0), 0);
  const scopeNote = `대상 ${won(r.inScope)}개 — ${REPORT_SCOPE_LABEL}`;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">카테고리별 소싱 리포트</h2>
          {/* 🔴 범위를 숨기지 않는다 — 이 숫자가 무엇을 세고 무엇을 뺐는지 먼저 말한다 */}
          <p className="mt-1 text-sm text-neutral-500">{scopeNote}</p>
          <p className="mt-0.5 text-xs text-neutral-400">
            분류 {won(r.classified)}개 / 스냅샷 {won(r.totalKeywords)}개 ({pct.toFixed(1)}% 분류됨)
            {r.snapshotDate ? ` · ${r.snapshotDate}` : ""}
            {Object.keys(r.bySource).length > 0 && (
              <>
                {" · 분류 출처 "}
                {Object.entries(r.bySource)
                  .map(([s, n]) => `${s} ${won(n)}`)
                  .join(" · ")}
              </>
            )}
          </p>
        </div>
        {totalMatched != null && (
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
            매칭 기회 {won(totalMatched)}건 (마진 &gt; 0)
          </span>
        )}
      </div>

      {/* 🔴 매칭 수치를 못 넣었으면 그 사실을 말한다 — 0으로 보이게 두지 않는다 */}
      {r.matchReason && (
        <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
          상품매칭 기회 수는 비어 있습니다 — {r.matchReason}
        </p>
      )}

      {r.groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
          분류 테이블은 있으나 최신 스냅샷({r.snapshotDate ?? "없음"})과 겹치는 키워드가 0건입니다.
          <br />
          분류 대상과 수집 스냅샷의 키워드가 어긋났을 수 있습니다.
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {r.groups.map((g) => {
            const grade = gradeOf(g);
            const roomPct = g.keywords > 0 ? Math.round((g.room / g.keywords) * 100) : null;
            return (
            <Link
              key={g.name}
              href={`/sourcing/category/${encodeURIComponent(g.name)}`}
              className="group block rounded-2xl border border-neutral-200 bg-white p-4 transition hover:border-neutral-400 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-neutral-600"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-semibold">{g.name}</span>
                <span className="shrink-0 text-xs text-neutral-400">
                  {won(g.cat2.length)}개 중분류
                </span>
              </div>

              {/* 🔴 히어로는 규모가 아니라 **기회 강도**다(대표님 2026-08-03).
                     검색량이 크다고 팔 수 있는 게 아니다 — 유력 후보가 몇 개냐가 판단이다. */}
              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold tabular-nums">{won(g.strong)}</span>
                <span className="text-sm text-neutral-500">유력 후보</span>
                <span
                  className={`ml-auto rounded-full px-2 py-0.5 text-[11px] font-medium ${GRADE_STYLE[grade.tier]}`}
                  title={GRADE_TOOLTIP}
                >
                  {grade.label}
                </span>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 border-t border-neutral-100 pt-3 text-center dark:border-neutral-800">
                <div>
                  <div
                    className={`text-sm font-semibold tabular-nums ${
                      g.matched ? "text-emerald-600 dark:text-emerald-400" : "text-neutral-400"
                    }`}
                  >
                    {g.matched == null ? "—" : won(g.matched)}
                  </div>
                  <div className="text-[11px] text-neutral-500">매칭 기회</div>
                </div>
                <div>
                  <div className="text-sm font-semibold tabular-nums">
                    {roomPct == null ? "—" : `${roomPct}%`}
                  </div>
                  <div className="text-[11px] text-neutral-500" title="광고 깊이 5~7 = 포화 전">
                    경쟁 여유
                  </div>
                </div>
                <div>
                  <div className="text-sm font-semibold tabular-nums text-neutral-500">
                    {won(g.confirmed)}
                  </div>
                  <div className="text-[11px] text-neutral-500">확정</div>
                </div>
              </div>

              {/* 규모는 보조 줄로 강등 */}
              <div className="mt-2 text-[11px] text-neutral-400">
                키워드 {compact(g.keywords)}개 · 월 {compact(g.totalQc)}회 검색
              </div>

              <div className="mt-2 text-[11px] text-neutral-500">
                평균 광고 깊이 {g.avgDepth.toFixed(1)} <span className="text-neutral-400">[계산]</span>
              </div>

              {g.top.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {g.top.map((t) => (
                    <span
                      key={t.keyword}
                      className="rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
                      title={`월 ${won(t.total_qc)}회`}
                    >
                      {t.keyword}
                    </span>
                  ))}
                </div>
              )}
            </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
