import { sourcingCandidates, dbStatus } from "@/lib/db";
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
  const db = cachedSync("sourcing:dbStatus", () => dbStatus()).data;

  const candidates = cachedSync(
    `sourcing:candidates:${preset.key}:${sp.seed ?? "*"}:${q || "*"}`,
    () =>
      sourcingCandidates({
        minVolume: preset.minVolume,
        depthMin: preset.depthMin,
        depthMax: preset.depthMax,
        commercialOnly: preset.commercial,
        seed: sp.seed || undefined,
        q: q || undefined,
        limit: q ? 100 : 40,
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
                    조건에 맞는 키워드가 없습니다.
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
