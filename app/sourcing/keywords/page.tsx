import { sourcingCandidates, dbStatus, activeSeedTree } from "@/lib/db";
import Link from "next/link";
import SourcingRow from "../SourcingRow";
import SourcingChrome from "../SourcingTabs";
import DirectPreviewCard from "./DirectPreviewCard";
import { cachedSync } from "@/lib/coupangCache";
import { keywordOpportunity } from "@/lib/keywordScore";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

const PRESETS = [
  { key: "corrected", label: "교정 신호 (권장)", depthMin: 5, depthMax: 8, minVolume: 3000, commercial: true },
  { key: "naive", label: "광고 공백 (반증됨)", depthMin: 0, depthMax: 4, minVolume: 3000, commercial: false },
  { key: "saturated", label: "포화 구간", depthMin: 9, depthMax: 10, minVolume: 3000, commercial: false },
] as const;

/** 키워드 검색 — 선별 전 원자료 탐색. 소싱 홈(추천 후보)에서 분리된 고급 탐색 화면. */
export default async function SourcingKeywords({
  searchParams,
}: {
  searchParams: Promise<{ preset?: string; seed?: string; q?: string }>;
}) {
  ensureSourcingDb();
  const sp = await searchParams;
  const preset = PRESETS.find((p) => p.key === sp.preset) ?? PRESETS[0];
  const q = sp.q?.trim() ?? "";
  // 소주제로 들어온 화면 — 그 주제의 키워드 **전부**를 보여준다. 프리셋(월 3천+·깊이 5~8)을
  // 그대로 걸면 대부분 걸러져 "조건에 맞는 키워드가 없습니다"가 떴다(대표님 실측 2026-08-26).
  const seedView = !q && Boolean(sp.seed);
  const db = cachedSync("sourcing:dbStatus", () => dbStatus()).data;

  const candidates = cachedSync(
    `sourcing:candidates:${seedView ? "seed" : preset.key}:${sp.seed ?? "*"}:${q || "*"}`,
    () =>
      sourcingCandidates({
        minVolume: seedView ? 0 : preset.minVolume,
        depthMin: seedView ? 0 : preset.depthMin,
        depthMax: seedView ? 10 : preset.depthMax,
        commercialOnly: seedView ? false : preset.commercial,
        seed: sp.seed || undefined,
        q: q || undefined,
        limit: q || seedView ? 100 : 40,
      }),
  ).data;
  // 기회 점수 — 검색량 로그 캡 + 광고경쟁(깊이 대리) + 쇼핑성. "검색량 많다고 좋은 게
  // 아니다"를 산식에 내장했다(2026-08-18 방법론 조사 기반, lib/keywordScore.ts 근거 명시).
  const rows = (candidates.ok ? candidates.data : [])
    .map((r) => {
      const opp = keywordOpportunity({
        totalQc: r.total_qc,
        plAvgDepth: r.pl_avg_depth,
        compIdx: r.comp_idx,
        mobileClk: (r as { mobile_clk?: number }).mobile_clk ?? 0,
        pcClk: (r as { pc_clk?: number }).pc_clk ?? 0,
      });
      return { ...r, opp };
    })
    // 직접 검색이면 검색어 관련성(원래 순서) 유지, 탐색이면 기회 점수 순
    .sort((a, b) => (q ? 0 : b.opp.score - a.opp.score));
  const rowsReason = candidates.ok ? null : candidates.reason;
  const maxQc = Math.max(1, ...rows.map((r) => r.total_qc));

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="keywords"
        subtitle={
          db.exists
            ? `선별 전 원자료 ${rows.length}개 표시 — 키워드를 열면 공급과 시장가를 상세 확인합니다`
            : (db.reason ?? "적재된 데이터가 없습니다")
        }
      />

      {/* 직접 검색 — 이름을 아는 키워드는 프리셋 조건 없이 바로 찾는다 */}
      <form action="/sourcing/keywords" method="get" className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="키워드 검색 — 예: 선풍기, 캠핑"
          className="w-full max-w-sm rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
        <button
          type="submit"
          className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
        >
          검색
        </button>
        {q && (
          <a href="/sourcing/keywords" className="text-xs text-neutral-500 underline">
            검색 지우기
          </a>
        )}
      </form>

      {/* 프리셋 필터 — 직접 검색 중에는 조건이 적용되지 않으므로 감춘다(거짓 필터 표시 방지) */}
      {q ? (
        /* 수집 목록에 없는 키워드도 즉석 분석 — 검색한 그 순간 답한다(설계 B0) */
        <DirectPreviewCard q={q} />
      ) : (
        <>
        {!seedView && (
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <a
              key={p.key}
              href={`/sourcing/keywords?preset=${p.key}${sp.seed ? `&seed=${encodeURIComponent(sp.seed)}` : ""}`}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
                p.key === preset.key
                  ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                  : "border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
              }`}
            >
              {p.label}
            </a>
          ))}
        </div>
        )}

        {/* ── 카테고리 탐색(대표님 2026-08-26 IA) — 등록 카테고리 → 소주제 → 키워드로 내려간다.
              구 "주제 탐색" 탭의 통합 지점: 소주제 클릭이 세부 키워드 전개(topics/[seed])로 간다. */}
        {sp.seed ? (
          <SeedBreadcrumb seed={sp.seed} shown={rows.length} />
        ) : (
          <CategoryExplorer />
        )}
        </>
      )}

      {!q && preset.key === "naive" && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-300">
          비교용 반증 프리셋입니다. 광고 깊이 0은 상품 기회가 아닌 비상업 키워드가 섞입니다.
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
            <tr>
              <th className="py-2.5 pl-4 pr-2 font-medium">키워드</th>
              <th className="py-2.5 pr-4 font-medium">월 검색량</th>
              <th
                className="py-2.5 pr-4 text-center font-medium"
                title="기회 점수 — 수요(로그·2만 캡) 45% + 광고경쟁(깊이 대리) 35% + 쇼핑성 20%. 배지에 마우스를 올리면 성분이 보입니다."
              >
                기회
              </th>
              <th className="py-2.5 pr-4 text-center font-medium">광고경쟁</th>
              <th className="py-2.5 pr-4 text-right font-medium">분류</th>
            </tr>
          </thead>
          <tbody>
            {/* 🔴 조회 실패와 "조건에 맞는 것이 없음"은 다르다 */}
            {rowsReason ? (
              <tr>
                <td colSpan={5} className="px-4 py-6">
                  <p className="text-sm font-semibold text-red-700 dark:text-red-400">
                    키워드 조회 실패
                  </p>
                  <p className="mt-1 break-words font-mono text-xs text-red-600 dark:text-red-400">
                    {rowsReason}
                  </p>
                </td>
              </tr>
            ) : (
              rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-neutral-500">
                    {seedView
                      ? "이 소주제에 배정된 키워드가 아직 없습니다 — 다음 수집에서 채워집니다."
                      : "조건에 맞는 키워드가 없습니다."}
                  </td>
                </tr>
              )
            )}
            {rows.map((r) => (
              <SourcingRow
                key={r.keyword}
                max={maxQc}
                row={{
                  keyword: r.keyword,
                  total_qc: r.total_qc,
                  pc_qc: r.pc_qc,
                  mobile_qc: r.mobile_qc,
                  comp_idx: r.comp_idx,
                  pl_avg_depth: r.pl_avg_depth,
                  seed: r.seed,
                  gap_score: r.gap_score ?? 0,
                  opp_score: r.opp.score,
                  opp_grade: r.opp.grade,
                  opp_note: r.opp.note,
                }}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const compactQc = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000) / 10}만` : n.toLocaleString("ko-KR"));

/**
 * 등록 카테고리 → 소주제 드릴다운(구 주제 탐색 통합).
 * 데이터 SSOT = activeSeedTree(수집 활성 시드 = 카테고리 관리 탭의 설정 범위).
 */
function CategoryExplorer() {
  const res = cachedSync("sourcing:activeSeedTree", () => activeSeedTree()).data;
  if (!res.ok) {
    return (
      <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
        카테고리 트리 조회 실패 — {res.reason}
      </p>
    );
  }
  const bySeed = res.data.filter((t) => t.candidates > 0);
  if (bySeed.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-6 text-center text-xs text-neutral-500 dark:border-neutral-700">
        수집된 소주제가 없습니다 — [카테고리 관리] 탭에서 수집 범위를 고르고 [최신 수집]을 실행하십시오.
      </p>
    );
  }
  // 대주제(cat1) → 중주제(cat2) → 소주제(seed) 3단 — 소주제 수백 개를 한 벽으로 쏟지 않는다
  //(대표님 2026-08-26 "소주제가 너무 많다"). 트리는 쿠팡 분류 원본(seed_universe path)에서 왔다.
  const byCat1 = new Map<string, Map<string, typeof bySeed>>();
  for (const t of bySeed) {
    const c1 = t.cat1 ?? "기타";
    const c2 = t.cat2 && t.cat2 !== c1 ? t.cat2 : "일반";
    const mid = byCat1.get(c1) ?? new Map<string, typeof bySeed>();
    const arr = mid.get(c2) ?? [];
    arr.push(t);
    mid.set(c2, arr);
    byCat1.set(c1, mid);
  }
  const qcOfMid = (mid: Map<string, typeof bySeed>) =>
    [...mid.values()].flat().reduce((s, x) => s + x.totalQc, 0);
  const cat1Sorted = [...byCat1.entries()].sort((a, b) => qcOfMid(b[1]) - qcOfMid(a[1]));

  return (
    <section className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex items-baseline justify-between border-b border-neutral-100 px-4 py-3 dark:border-neutral-800">
        <h2 className="text-sm font-semibold">카테고리 탐색</h2>
        <span className="text-[11px] text-neutral-400">
          대주제 → 중주제 → 소주제 → 키워드 · 소주제 {bySeed.length}개
        </span>
      </div>
      <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
        {cat1Sorted.map(([cat1, mid]) => {
          const midSorted = [...mid.entries()].sort(
            (a, b) =>
              b[1].reduce((s, x) => s + x.totalQc, 0) - a[1].reduce((s, x) => s + x.totalQc, 0),
          );
          const seedCount = [...mid.values()].flat().length;
          return (
            <details key={cat1} className="group/c1">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-sm transition hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                <span className="font-semibold">{cat1}</span>
                <span className="flex items-center gap-3 text-[11px] text-neutral-400">
                  <span>
                    중주제 {midSorted.length} · 소주제 {seedCount} · 월 노출 합{" "}
                    {compactQc(qcOfMid(mid))}
                  </span>
                  <span className="transition group-open/c1:rotate-180">⌄</span>
                </span>
              </summary>
              <div className="space-y-1 px-4 pb-3">
                {midSorted.map(([cat2, seeds]) => (
                  <details key={cat2} className="group/c2 rounded-lg border border-neutral-100 dark:border-neutral-800">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-[13px] transition hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                      <span className="font-medium text-neutral-700 dark:text-neutral-300">{cat2}</span>
                      <span className="flex items-center gap-2 text-[11px] text-neutral-400">
                        <span>
                          소주제 {seeds.length} ·{" "}
                          {compactQc(seeds.reduce((s, x) => s + x.totalQc, 0))}
                        </span>
                        <span className="transition group-open/c2:rotate-180">⌄</span>
                      </span>
                    </summary>
                    <div className="flex flex-wrap gap-1.5 px-3 pb-2.5 pt-0.5">
                      {seeds.map((t) => (
                        <a
                          key={t.seed}
                          href={`/sourcing/keywords?seed=${encodeURIComponent(t.seed)}`}
                          title={`${t.path || t.seed} · 키워드 ${t.candidates.toLocaleString("ko-KR")}개`}
                          className="rounded-lg border border-neutral-200 px-2.5 py-1 text-xs text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-neutral-500 dark:hover:bg-neutral-800"
                        >
                          {t.seed}
                          <span className="ml-1.5 tabular-nums text-neutral-400">
                            {compactQc(t.totalQc)}
                          </span>
                        </a>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}

/** 소주제 화면 머리 — 어디로 들어왔는지(대주제 › 중주제 › 소주제)와 몇 개가 보이는지 말한다. */
function SeedBreadcrumb({ seed, shown }: { seed: string; shown: number }) {
  const res = cachedSync("sourcing:activeSeedTree", () => activeSeedTree()).data;
  const node = res.ok ? res.data.find((t) => t.seed === seed) : undefined;
  const crumbs = node
    ? [node.cat1, node.cat2 && node.cat2 !== node.cat1 ? node.cat2 : null, seed].filter(Boolean)
    : [seed];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm dark:border-neutral-800 dark:bg-neutral-900">
      <nav aria-label="현재 위치" className="flex min-w-0 items-center gap-1.5">
        {crumbs.map((c, i) => (
          <span key={`${c}-${i}`} className="flex items-center gap-1.5">
            {i > 0 && <span className="text-neutral-300 dark:text-neutral-600">›</span>}
            <span
              className={
                i === crumbs.length - 1
                  ? "rounded-md bg-neutral-900 px-2 py-0.5 text-xs font-semibold text-white dark:bg-white dark:text-neutral-900"
                  : "text-xs text-neutral-500"
              }
            >
              {c}
            </span>
          </span>
        ))}
      </nav>
      <span className="text-xs text-neutral-400">
        키워드 {shown.toLocaleString("ko-KR")}개 표시
        {node && node.candidates > shown ? ` / 전체 ${node.candidates.toLocaleString("ko-KR")}개` : ""}
      </span>
      <span className="ml-auto flex items-center gap-3">
        <Link
          href={`/sourcing/topics/${encodeURIComponent(seed)}`}
          className="text-xs text-neutral-500 underline-offset-2 hover:underline"
        >
          추이·상태까지 자세히 →
        </Link>
        <a
          href="/sourcing/keywords"
          className="text-xs text-neutral-400 underline-offset-2 hover:underline"
        >
          ✕ 카테고리로
        </a>
      </span>
    </div>
  );
}
