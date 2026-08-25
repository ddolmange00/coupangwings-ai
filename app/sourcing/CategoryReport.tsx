import Link from "next/link";
import { categoryReport, REPORT_SCOPE_LABEL, type CategoryGroup } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";

const won = (n: number) => n.toLocaleString("ko-KR");

/** 10만개 키워드를 그대로 보여주면 아무도 못 읽는다 — 만/억 단위로 접는다. */
export function compact(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}억`;
  if (n >= 10_000) return `${Math.round(n / 1000) / 10}만`;
  return won(n);
}

function CategoryLine({ group }: { group: CategoryGroup }) {
  const roomPct = group.keywords > 0 ? Math.round((group.room / group.keywords) * 100) : null;
  return (
    <Link
      href={`/sourcing/category/${encodeURIComponent(group.name)}`}
      className="grid gap-3 px-4 py-3 transition hover:bg-neutral-50 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_5rem] sm:items-center dark:hover:bg-neutral-800/40"
    >
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium">{group.name}</span>
          <span className="shrink-0 text-[11px] text-neutral-400">{won(group.cat2.length)}개 중분류</span>
        </div>
        <p className="mt-0.5 truncate text-[11px] text-neutral-400">
          {group.top.slice(0, 3).map((item) => item.keyword).join(" · ") || "대표 키워드 없음"}
        </p>
      </div>
      <div className="grid grid-cols-4 gap-2 text-center sm:contents">
        <div>
          <div className={`text-sm font-semibold tabular-nums ${group.strong ? "text-emerald-600 dark:text-emerald-400" : "text-neutral-400"}`}>
            {won(group.strong)}
          </div>
          <div className="text-[10px] text-neutral-400 sm:hidden">후보</div>
        </div>
        <div>
          <div className={`text-sm font-semibold tabular-nums ${group.matched ? "text-emerald-600 dark:text-emerald-400" : "text-neutral-400"}`}>
            {group.matched == null ? "—" : won(group.matched)}
          </div>
          <div className="text-[10px] text-neutral-400 sm:hidden">흑자</div>
        </div>
        <div>
          <div className="text-sm font-medium tabular-nums">{roomPct == null ? "—" : `${roomPct}%`}</div>
          <div className="text-[10px] text-neutral-400 sm:hidden">경쟁 여유</div>
        </div>
        <div>
          <div className="text-sm font-medium tabular-nums text-neutral-500">{compact(group.keywords)}</div>
          <div className="text-[10px] text-neutral-400 sm:hidden">키워드</div>
        </div>
      </div>
    </Link>
  );
}

/**
 * 대분류를 기회 강도 순으로 접은 목록. 카드는 반복하지 않고 비교 가능한 열로 보여준다.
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
  const scopeNote = `대상 ${won(r.inScope)}개 — ${REPORT_SCOPE_LABEL}`;
  const primaryGroups = r.groups.slice(0, 6);
  const remainingGroups = r.groups.slice(6);

  return (
    // 제목은 부모(page.tsx)의 접이식 summary 가 맡는다 — 여기서 또 달면 이중 헤더가 된다
    <section className="space-y-3">
      <p className="text-xs text-neutral-400">
        유력 후보가 있는 카테고리부터 · {r.groups.length}개 대분류
      </p>

      {/* 🔴 매칭 수치를 못 넣었으면 그 사실을 말한다 — 0으로 보이게 두지 않는다 */}
      {r.matchReason && (
        <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
          상품매칭 기회 수는 비어 있습니다 — {r.matchReason}
        </p>
      )}

      {r.groups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
          분류 테이블은 있으나 최신 스냅샷({r.snapshotDate ?? "없음"})과 겹치는 키워드가 0건입니다.
          <br />
          분류 대상과 수집 스냅샷의 키워드가 어긋났을 수 있습니다.
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <div className="hidden grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_5rem] border-b border-neutral-100 px-4 py-2 text-center text-[11px] text-neutral-400 sm:grid dark:border-neutral-800">
            <span className="text-left">카테고리</span>
            <span>유력 후보</span>
            <span>흑자 매칭</span>
            <span>경쟁 여유</span>
            <span>키워드</span>
          </div>
          <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {primaryGroups.map((group) => <CategoryLine key={group.name} group={group} />)}
          </div>
          {remainingGroups.length > 0 && (
            <details className="group border-t border-neutral-100 dark:border-neutral-800">
              <summary className="flex cursor-pointer list-none items-center justify-center gap-2 px-4 py-3 text-xs font-medium text-neutral-500 hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                나머지 {remainingGroups.length}개 카테고리 보기
                <span className="transition group-open:rotate-180">⌄</span>
              </summary>
              <div className="divide-y divide-neutral-100 border-t border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
                {remainingGroups.map((group) => <CategoryLine key={group.name} group={group} />)}
              </div>
            </details>
          )}
        </div>
      )}

      <details className="text-[11px] text-neutral-400">
        <summary className="cursor-pointer">데이터 기준 보기</summary>
        <p className="mt-1 leading-relaxed">
          {scopeNote} · 분류 {won(r.classified)}/{won(r.totalKeywords)}개 ({pct.toFixed(1)}%)
          {r.snapshotDate ? ` · ${r.snapshotDate}` : ""}
          {Object.keys(r.bySource).length > 0 &&
            ` · 출처 ${Object.entries(r.bySource).map(([source, count]) => `${source} ${won(count)}`).join(" · ")}`}
        </p>
      </details>
    </section>
  );
}
