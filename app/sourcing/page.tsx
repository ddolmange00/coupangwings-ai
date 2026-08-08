import { sourcingCandidates, dbStatus } from "@/lib/db";
import SourcingRow from "./SourcingRow";
import Pipeline from "./Pipeline";
import CategoryReport from "./CategoryReport";
import { RefreshButton } from "@/app/RefreshControls";
import { cachedSync } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

const PRESETS = [
  { key: "corrected", label: "교정 신호 (권장)", depthMin: 5, depthMax: 8, minVolume: 3000, commercial: true },
  { key: "naive", label: "광고 공백 (반증됨)", depthMin: 0, depthMax: 4, minVolume: 3000, commercial: false },
  { key: "saturated", label: "포화 구간", depthMin: 9, depthMax: 10, minVolume: 3000, commercial: false },
] as const;

export default async function Sourcing({
  searchParams,
}: {
  searchParams: Promise<{ preset?: string; seed?: string }>;
}) {
  const sp = await searchParams;
  const preset = PRESETS.find((p) => p.key === sp.preset) ?? PRESETS[0];
  // 38만행 GROUP BY 라 캐시한다 — 수집이 끝나면 scope='sourcing' 으로 비워진다
  const db = cachedSync("sourcing:dbStatus", () => dbStatus()).data;

  const candidates = cachedSync(
    `sourcing:candidates:${preset.key}:${sp.seed ?? "*"}`,
    () =>
      sourcingCandidates({
        minVolume: preset.minVolume,
        depthMin: preset.depthMin,
        depthMax: preset.depthMax,
        commercialOnly: preset.commercial,
        seed: sp.seed || undefined,
        limit: 40,
      }),
  ).data;
  const rows = candidates.ok ? candidates.data : [];
  const rowsReason = candidates.ok ? null : candidates.reason;
  const maxQc = Math.max(1, ...rows.map((r) => r.total_qc));
  // 스냅샷이 하나도 없을 수 있다 — undefined 를 그대로 찍지 않는다(적대 검수 B-16)
  const lastDay = db.exists ? db.days.at(-1)?.d : undefined;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">소싱 탐색기</h1>
          <p className="mt-1 text-sm text-neutral-500">
            {db.exists
              ? `${db.distinctKeywords.toLocaleString()}개 키워드 · 스냅샷 ${lastDay ?? "없음(수집 전)"}`
              : (db.reason ?? "적재된 데이터가 없습니다")}
          </p>
        </div>
        <div className="text-right">
          <RefreshButton mode="collect" label="최신 수집" />
          <p className="mt-1 text-[11px] text-neutral-400">
            수요·공급·시장가·매칭을 다시 수집합니다 — 수 분 걸리며 진행은 아래
            &ldquo;수집 중&rdquo; 배지에 표시됩니다.
          </p>
        </div>
      </div>

      {/* 1층 — 카테고리 리포트. 10만개 키워드를 읽을 수 있는 단위로 접는다 */}
      <CategoryReport />

      {/* 2층 — 수집 파이프라인 가시성(무엇이 걸러졌고 무엇이 돌고 있나) */}
      <div className="border-t border-neutral-200 pt-8 dark:border-neutral-800" />
      <Pipeline />

      <div className="border-t border-neutral-200 pt-8 dark:border-neutral-800">
        <h2 className="text-base font-semibold">키워드 직접 찾기</h2>
        <p className="mt-1 text-sm text-neutral-500">
          아직 선별을 안 거친 전체 키워드입니다. 행을 열면 도매꾹 매입가를 바로 조회합니다.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <a
            key={p.key}
            href={`/sourcing?preset=${p.key}${sp.seed ? `&seed=${encodeURIComponent(sp.seed)}` : ""}`}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              p.key === preset.key
                ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                : "border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
            }`}
          >
            {p.label}
          </a>
        ))}
      </div>

      {preset.key === "naive" && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-300">
          이 프리셋은 <strong>1일차 실측으로 반증된 가설</strong>입니다. 광고 깊이 0은 기회가 아니라
          &ldquo;상업성이 없어 광고주가 안 붙은 것&rdquo;이라 상품이 아닌 키워드가 올라옵니다. 비교용으로만 두었습니다.
        </p>
      )}

      <section className="overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="py-2.5 pl-4 pr-2 font-medium">키워드</th>
                <th className="py-2.5 pr-4 font-medium">월 검색량</th>
                <th className="py-2.5 pr-4 text-center font-medium">경쟁</th>
                <th className="py-2.5 pr-4 text-right font-medium">분류</th>
              </tr>
            </thead>
            <tbody>
              {/* 🔴 조회 실패와 "조건에 맞는 것이 없음"은 다르다 */}
              {rowsReason ? (
                <tr>
                  <td colSpan={4} className="px-4 py-6">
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
                    <td colSpan={4} className="px-4 py-10 text-center text-neutral-500">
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
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 광고 깊이 분포 차트는 뺐다 — 셀러가 그것으로 할 수 있는 행동이 없는 진단 지표이고
          근거는 docs/SOURCING.md 에 남아 있다. 화면에는 판단에 쓰이는 것만 둔다. */}
    </div>
  );
}
