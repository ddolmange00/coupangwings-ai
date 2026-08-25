"use client";

import { useMemo, useState } from "react";
import { adScenarios, type CombinedPerfRow } from "@/lib/adCost";

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * 광고 단가 시뮬레이션(설계 flow/codex/design-ad-cost.md).
 *
 * 서버가 Estimate 실측 행(PC+모바일 합산)과 무광고 순익을 props로 넘기고,
 * 이 컴포넌트는 전환율(CVR) 가정을 바꿔 가며 표를 즉석 재계산한다 — 계산은 lib/adCost
 * 순수 함수라 클라에서도 같은 산식이다. CVR 저장은 blur 시 1회.
 */
export default function AdSimulator({
  rows,
  sellPrice,
  baseMargin,
  initialCvr,
}: {
  rows: CombinedPerfRow[];
  sellPrice: number | null;
  baseMargin: number | null;
  initialCvr: number;
}) {
  const [cvrPct, setCvrPct] = useState(String(Math.round(initialCvr * 1000) / 10));
  const [saved, setSaved] = useState<"idle" | "saving" | "ok" | "failed">("idle");

  const cvr = Number(cvrPct.replace(/[^\d.]/g, "")) / 100;
  const valid = Number.isFinite(cvr) && cvr > 0 && cvr <= 1;
  const scenarios = useMemo(
    () => adScenarios(rows, { sellPrice, baseMargin, cvr: valid ? cvr : 0 }),
    [rows, sellPrice, baseMargin, cvr, valid],
  );

  async function save() {
    if (!valid) return;
    setSaved("saving");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adCvr: cvr }),
      });
      const json = (await res.json()) as { ok: boolean; reason?: string };
      setSaved(json.ok ? "ok" : "failed");
    } catch {
      setSaved("failed");
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label htmlFor="ad-cvr" className="text-neutral-500">
          전환율 가정
        </label>
        <span className="relative inline-flex items-center">
          <input
            id="ad-cvr"
            inputMode="decimal"
            value={cvrPct}
            onChange={(e) => setCvrPct(e.target.value)}
            onBlur={() => void save()}
            className="w-16 rounded-lg border border-neutral-300 px-2 py-1 pr-5 text-right tabular-nums outline-none focus:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-900"
          />
          <span className="pointer-events-none absolute right-2 text-neutral-400">%</span>
        </span>
        <span
          className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400"
          title="네이버 쇼핑광고 업종 평균 목표 2~5% (에이달 가이드 2025) — 하한을 기본값으로 쓰면 광고비를 과대 잡아 안전합니다"
        >
          [통설 하한] — 내 스토어 실측으로 덮어쓸 것
        </span>
        {saved === "saving" && <span className="text-[11px] text-neutral-400">저장 중…</span>}
        {saved === "ok" && <span className="text-[11px] text-neutral-400">저장됨</span>}
        {saved === "failed" && (
          <span className="text-[11px] text-red-600 dark:text-red-400">저장 실패</span>
        )}
        {!valid && (
          <span className="text-[11px] text-amber-600 dark:text-amber-400">
            0보다 큰 수를 입력하면 표가 채워집니다
          </span>
        )}
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[620px] text-sm">
          <thead className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
            <tr>
              <th className="py-2 pr-3 font-medium">입찰가</th>
              <th className="py-2 pr-3 text-right font-medium" title="PC+모바일 합계 · 네이버 Estimate 추정치">월 예상 클릭</th>
              <th className="py-2 pr-3 text-right font-medium">실효 CPC</th>
              <th className="py-2 pr-3 text-right font-medium" title="클릭 한 번에 한 명이 사지 않는다 — CPC ÷ 전환율이 한 건의 광고비다">주당 광고비</th>
              <th className="py-2 pr-3 text-right font-medium">광고포함 순익</th>
              <th className="py-2 pr-3 text-right font-medium" title="DEFAULT_AD_RATE(통설 10%)의 실측 대체재">매출대비 광고비율</th>
            </tr>
          </thead>
          <tbody>
            {scenarios.map((s) => (
              <tr key={s.bid} className="border-b border-neutral-100 last:border-0 dark:border-neutral-800/60">
                <td className="py-2 pr-3 font-medium tabular-nums">{won(s.bid)}원</td>
                <td className="py-2 pr-3 text-right tabular-nums">{won(s.monthlyClicks)}회</td>
                <td className="py-2 pr-3 text-right tabular-nums">
                  {s.effectiveCpc != null ? `${won(s.effectiveCpc)}원` : "—"}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">
                  {s.adCostPerOrder != null ? `${won(s.adCostPerOrder)}원` : "—"}
                </td>
                <td
                  className={`py-2 pr-3 text-right font-semibold tabular-nums ${
                    s.netProfit == null
                      ? ""
                      : s.netProfit > 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : s.netProfit === 0
                          ? "text-neutral-500"
                          : "text-rose-600 dark:text-rose-400"
                  }`}
                >
                  {s.netProfit != null ? `${s.netProfit > 0 ? "+" : ""}${won(s.netProfit)}원` : "—"}
                  {s.note && s.note.includes("미달") && (
                    <span className="ml-1 text-[10px] font-normal text-neutral-400">(입찰 미달)</span>
                  )}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums text-neutral-500">
                  {s.adRateOfRevenue != null ? `${(s.adRateOfRevenue * 100).toFixed(1)}%` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 근거 한 줄 — 통설 10%와 실측 비율이 얼마나 어긋나는지 보여준다 */}
      {(() => {
        const withRate = scenarios.filter((s) => s.adRateOfRevenue != null);
        if (withRate.length === 0) return null;
        const best = [...withRate].sort(
          (a, b) => (a.adRateOfRevenue ?? 9) - (b.adRateOfRevenue ?? 9),
        )[0];
        return (
          <p className="mt-2 rounded-lg bg-neutral-50 px-3 py-2 text-[11px] text-neutral-500 dark:bg-neutral-800/40">
            이 키워드는 매출의 {(best.adRateOfRevenue! * 100).toFixed(1)}% 만큼 광고비를 쓰게 됩니다
            (기존 통설 10% 가정 대비).{" "}
            {best.adRateOfRevenue != null && best.adRateOfRevenue > 0.1 &&
              "통설보다 비싼 시장입니다 — 무광고 판매·다른 키워드 검토가 유리할 수 있습니다."}
          </p>
        );
      })()}
    </div>
  );
}
