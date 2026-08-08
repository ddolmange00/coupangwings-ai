import { fetchRevenue, unwrap } from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { EFFECTIVE_FEE, ordersNeeded, manwon } from "@/lib/goal";
import { readSettings } from "@/lib/settings";
import { has } from "@/lib/env";
import GoalEditor, { StrategyButton } from "./GoalEditor";

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * 목표 패널 — 대시보드의 주인공.
 *
 * 🔴 2026-08-03 개편: 고정 "월매출 1,000만원" 조언 패널(객단가 노동량표 · 원가율표)을
 *    걷어냈다. 매일 아침 여는 화면에 **매일 똑같은 일반론**이 자리를 차지할 이유가 없다
 *    (CLAUDE.md §5 — 행동으로 이어지지 않는 진단은 넣지 않는다).
 *    대신 ①대표님이 정한 이번달 목표 ②거기까지의 거리 ③지금 뭘 할지(AI 전략)만 남긴다.
 *
 * ⚠️ 전환율·상품당 판매량은 미확인이라 계산에 넣지 않는다. 여기 있는 것은 전부 산수다.
 */
export default async function GoalPanel() {
  const settings = readSettings();
  const target = settings.monthlyTarget;

  // 캐시 경유 — 화면을 열 때마다 정산 API 를 다시 때리지 않는다
  const rev = unwrap((await cachedCall("home:revenue:30", () => fetchRevenue(30))).data);

  // 최근 30일 실매출 — 실패를 0으로 삼키지 않는다(§3.4)
  const sales = rev.error
    ? null
    : rev.rows.reduce((s, r) => s + (r.saleAmount ?? r.settlementAmount ?? 0), 0);
  const pct = sales == null ? 0 : Math.min(100, (sales / target) * 100);
  const gap = sales == null ? target : Math.max(0, target - sales);

  // 남은 거리를 "며칠에 몇 건"으로 바꾼다 — 목표는 숫자가 아니라 행동이어야 한다
  const today = new Date();
  const daysLeft = Math.max(
    1,
    new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate() - today.getDate() + 1,
  );

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <GoalEditor initial={target} isSet={settings.updatedAt !== null} />
        <span className="text-xs text-neutral-500">최근 30일 실적 · 쿠팡 정산 API</span>
      </div>

      <div className="mt-4 flex items-end gap-2">
        <span className="text-4xl font-semibold tabular-nums">
          {sales == null ? "—" : manwon(sales)}
        </span>
        <span className="pb-1 text-lg text-neutral-400">/ {manwon(target)}원</span>
      </div>

      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
        <div
          className="h-full rounded-full bg-emerald-500 transition-all"
          style={{ width: `${Math.max(pct, sales ? 1 : 0)}%` }}
        />
      </div>

      {rev.error ? (
        <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-400">
          정산 조회 실패 — {rev.error}
        </p>
      ) : (
        <div className="mt-3 space-y-1 text-sm text-neutral-600 dark:text-neutral-400">
          <p>
            남은 거리 <strong className="text-neutral-900 dark:text-white">{manwon(gap)}원</strong>
            <span className="text-neutral-500"> · 이번달 {daysLeft}일 남음</span>
          </p>
          {/* 목표를 노동량으로 번역한다 — "만약 팔린다면"의 산수이지 예측이 아니다 */}
          <p className="text-xs text-neutral-500">
            객단가 3만원이면 하루{" "}
            {(ordersNeeded(30_000, gap).monthly / daysLeft).toFixed(1)}건 · 5만원이면 하루{" "}
            {(ordersNeeded(50_000, gap).monthly / daysLeft).toFixed(1)}건 팔아야 닿습니다
            (수수료 {(EFFECTIVE_FEE * 100).toFixed(1)}% 별도 · 판매를 가정한 산수)
          </p>
          {sales === 0 && (
            <p className="text-xs text-neutral-500">
              아직 판매가 없습니다 — 지금 할 일은 소싱과 상품 등록입니다.
            </p>
          )}
        </div>
      )}

      <div className="mt-4 border-t border-neutral-100 pt-3 dark:border-neutral-800">
        <StrategyButton
          hasKey={has("ANTHROPIC_API_KEY")}
          target={target}
          sales={sales}
          gap={gap}
          daysLeft={daysLeft}
        />
      </div>

      <p className="mt-2 text-[11px] text-neutral-400">
        실적 {sales == null ? "미확인" : `${won(sales)}원`} [실측] · 목표{" "}
        {settings.updatedAt ? "직접 설정함" : "미설정(기본값)"} · 필요 건수 [계산]
      </p>
    </section>
  );
}
