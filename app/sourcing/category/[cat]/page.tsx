import Link from "next/link";
import { categoryKeywords, REPORT_SCOPE_LABEL, type CategoryKeywordRow } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";
import KeywordRow from "./KeywordRow";
import { compact } from "@/app/sourcing/CategoryReport";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");

const STATUS_LABEL: Record<string, string> = {
  confirmed: "소싱 가능",
  rejected: "제외됨",
  candidate: "확인 대기",
};

const STATUS_TONE: Record<string, string> = {
  confirmed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
  rejected: "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400",
  candidate: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
};

/**
 * 대분류 상세 — 중분류별 섹션 + 키워드 표.
 *
 * 🔴 서브라우트라 nav 에 넣지 않는다(진입은 /sourcing 카드에서만).
 * URL 에는 한글·슬래시가 들어오므로 encodeURIComponent 왕복을 지킨다.
 */
export default async function CategoryDetail({
  params,
  searchParams,
}: {
  params: Promise<{ cat: string }>;
  searchParams: Promise<{ cat2?: string }>;
}) {
  ensureSourcingDb();
  // ⚠️ 실측(2026-08-03): params 는 **퍼센트 인코딩된 채로** 들어온다(디코드를 빼니
  //    "스포츠/레져"가 0건이 됐다). 다만 잘못된 '%' 는 URIError → 500 이므로 안전 디코드한다.
  //    searchParams 는 이미 디코드돼 오지만 같은 함수를 태워도 무해하다(정상 문자열은 그대로).
  const { cat: rawCat } = await params;
  const cat1 = safeDecode(rawCat);
  const sp = await searchParams;
  const cat2Filter = sp.cat2 || undefined;

  // 캐시 경유 — 같은 카테고리를 다시 열 때 38만행 조인을 반복하지 않는다
  const res = cachedSync(`sourcing:categoryKeywords:${cat1}:${cat2Filter ?? "*"}`, () =>
    categoryKeywords(cat1, cat2Filter),
  ).data;

  return (
    <div className="space-y-6">
      <div>
        <Link href="/sourcing" className="text-xs text-neutral-500 hover:underline">
          ← 소싱 탐색기
        </Link>
        <h1 className="mt-1.5 text-2xl font-semibold tracking-tight">{cat1}</h1>
        <p className="mt-1 text-sm text-neutral-500">
          {res.ok
            ? `키워드 ${won(res.data.rows.length)}개 · 스냅샷 ${res.data.snapshotDate ?? "없음"}${
                cat2Filter ? ` · 중분류 ${cat2Filter}` : ""
              }`
            : "조회 실패"}
        </p>
        {/* 카드와 같은 범위임을 명시한다 — 숫자가 어긋나 보이지 않게 */}
        <p className="mt-0.5 text-xs text-neutral-400">
          {REPORT_SCOPE_LABEL} 기준 · 최대 400개까지 표시
        </p>
      </div>

      {!res.ok ? (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-800/50 dark:bg-amber-950/30">
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-300">
            카테고리를 읽지 못했습니다
          </p>
          <p className="mt-1 text-sm text-amber-800 dark:text-amber-400">{res.reason}</p>
        </section>
      ) : (
        <>
          {/* 중분류 필터 — 중분류가 1개여도 '전체'로 돌아올 길은 있어야 한다(B-21) */}
          {res.data.cat2s.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/sourcing/category/${encodeURIComponent(cat1)}`}
                className={chip(!cat2Filter)}
              >
                전체
              </Link>
              {res.data.cat2s.map((c2) => (
                <Link
                  key={c2}
                  href={`/sourcing/category/${encodeURIComponent(cat1)}?cat2=${encodeURIComponent(c2)}`}
                  className={chip(cat2Filter === c2)}
                >
                  {c2}
                </Link>
              ))}
            </div>
          )}

          {res.data.matchReason && (
            <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
              매칭 열은 비어 있습니다 — {res.data.matchReason}
            </p>
          )}

          {res.data.rows.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
              이 대분류에 속하면서 최신 스냅샷에 있는 키워드가 0건입니다.
              <br />
              분류 이름이 바뀌었거나, 분류 대상과 수집 스냅샷이 어긋났을 수 있습니다.
            </div>
          ) : (
            groupByCat2(res.data.rows).map(([c2, rows]) => (
              <section key={c2} className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold">{c2}</h2>
                  <span className="text-xs text-neutral-500">
                    키워드 {won(rows.length)}개 · 월 검색 합{" "}
                    {compact(rows.reduce((n, r) => n + r.total_qc, 0))}회
                  </span>
                </div>
                <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[620px] text-sm">
                      <thead className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
                        <tr>
                          <th className="py-2.5 pl-2 pr-2 font-medium">키워드 · 펼치면 상품</th>
                          <th className="py-2.5 pr-4 text-right font-medium">월 검색량</th>
                          <th className="py-2.5 pr-4 text-center font-medium">광고 깊이</th>
                          <th className="py-2.5 pr-4 text-center font-medium">상태</th>
                          <th className="py-2.5 pr-4 text-right font-medium">상품 매칭</th>
                          <th className="py-2.5 pr-4 text-right font-medium"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                        {rows.map((r) => (
                          <KeywordRow
                            key={r.keyword}
                            row={{
                              keyword: r.keyword,
                              cat_path: r.cat_path,
                              total_qc: r.total_qc,
                              pl_avg_depth: r.pl_avg_depth,
                              status: r.status,
                              gate_note: r.gate_note,
                              match_n: r.match_n,
                              match_margin: r.match_margin,
                            }}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            ))
          )}
        </>
      )}
    </div>
  );
}

/** 잘못된 escape 로 500 이 나지 않게 — 실패하면 원문 그대로(적대 검수 B-11) */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function chip(active: boolean) {
  return `rounded-full border px-3 py-1.5 text-xs font-medium transition ${
    active
      ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
      : "border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
  }`;
}

/** 중분류별 섹션으로 접는다. 검색량 합이 큰 중분류부터. */
function groupByCat2(rows: CategoryKeywordRow[]): [string, CategoryKeywordRow[]][] {
  const m = new Map<string, CategoryKeywordRow[]>();
  for (const r of rows) {
    const k = r.cat2?.trim() || "(중분류 없음)";
    const arr = m.get(k) ?? [];
    arr.push(r);
    m.set(k, arr);
  }
  return [...m.entries()].sort(
    (a, b) =>
      b[1].reduce((n, r) => n + r.total_qc, 0) - a[1].reduce((n, r) => n + r.total_qc, 0),
  );
}
