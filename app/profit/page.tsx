import {
  fetchPayouts,
  fetchRevenue,
  unwrap,
  won,
  type PayoutItem,
  type RevenueItem,
} from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { readCosts, type CostEntry } from "@/lib/costs";
import { PageHead, Stat, Card, Table, LoadState, Note } from "@/app/Panels";
import CacheStamp from "@/app/CacheStamp";

export const dynamic = "force-dynamic";

const PAYOUT_MONTHS = 3;

export default async function Profit() {
  // 캐시 경유(scope='profit')
  const [revRaw, payoutRaw] = await Promise.all([
    cachedCall("profit:revenue:30", () => fetchRevenue(30)).then((r) => r.data),
    cachedCall(`profit:payouts:${PAYOUT_MONTHS}`, () => fetchPayouts(PAYOUT_MONTHS)).then(
      (r) => r.data,
    ),
  ]);
  const rev = unwrap<RevenueItem>(revRaw);
  // 지급 예정 — 지급일 내림차순(최근 지급 예정이 위)
  const payouts = unwrap<PayoutItem>(payoutRaw);
  // 일부 월만 실패한 경우 — 성공분은 보여주되 못 본 월을 침묵하지 않는다
  const payoutPartial = payoutRaw.ok ? payoutRaw.data.partialError : undefined;
  const payoutRows = [...payouts.rows].sort((a, b) =>
    String(b.paymentDate ?? b.settlementDate ?? "").localeCompare(
      String(a.paymentDate ?? a.settlementDate ?? ""),
    ),
  );

  const sum = (f: (r: RevenueItem) => number | undefined) =>
    rev.rows.reduce((n, r) => n + (f(r) ?? 0), 0);

  const sales = sum((r) => r.saleAmount ?? (r.salePrice ?? 0) * (r.quantity ?? 1));
  const fee = sum((r) => r.serviceFee);
  const feeVat = sum((r) => r.serviceFeeVat);
  const settle = sum((r) => r.settlementAmount);
  const feeRate = sales > 0 ? ((fee + feeVat) / sales) * 100 : 0;

  /**
   * 원가 장부(costs.json) — 등록 시 sellerProductId 키로 적힌다(create 라우트). 매출 행은 vendorItemId·상품명만 주므로
   * 키가 맞으면 키로, 아니면 **상품명 완전 일치**로만 맺는다. 🔴 못 맺으면 추정하지 않고 "원가 미입력"이다.
   */
  const costs = readCosts();
  const costFor = (r: RevenueItem): CostEntry | null => {
    const byKey = r.vendorItemId != null ? costs[String(r.vendorItemId)] : undefined;
    if (byKey) return byKey;
    const name = (r.productName ?? "").trim();
    if (!name) return null;
    return Object.values(costs).find((c) => (c.name ?? "").trim() === name) ?? null;
  };

  // 상품별 집계 — 실마진 = 정산금 − (매입가 + 셀러부담 배송비) × 수량
  const byProduct = new Map<string, { name: string; qty: number; sales: number; fee: number; settle: number; cost: number | null }>();
  for (const r of rev.rows) {
    const key = String(r.vendorItemId ?? r.productName ?? "?");
    const cur = byProduct.get(key) ?? {
      name: r.productName ?? "—",
      qty: 0,
      sales: 0,
      fee: 0,
      settle: 0,
      cost: 0 as number | null,
    };
    const qty = r.quantity ?? 0;
    cur.qty += qty;
    cur.sales += r.saleAmount ?? (r.salePrice ?? 0) * (r.quantity ?? 1);
    cur.fee += (r.serviceFee ?? 0) + (r.serviceFeeVat ?? 0);
    cur.settle += r.settlementAmount ?? 0;
    const entry = costFor(r);
    // 한 행이라도 원가를 모르면 그 상품의 실마진은 "미입력"이다 — 절반만 알고 합산하면 거짓 수익이 된다.
    cur.cost = cur.cost == null || !entry ? null : cur.cost + (entry.cost + entry.shipping) * Math.max(qty, 1);
    byProduct.set(key, cur);
  }
  const products = [...byProduct.values()].sort((a, b) => b.sales - a.sales);
  const knownProfit = products.filter((p) => p.cost != null);
  const realMargin = knownProfit.reduce((n, p) => n + p.settle - (p.cost ?? 0), 0);

  return (
    <div className="space-y-6">
      <PageHead
        title="수익·정산"
        tagline="얼마 벌었는지 처음으로 정확히 안다"
        right={<CacheStamp scope="profit" />}
      />

      <section className="grid gap-3 sm:grid-cols-4">
        <Stat label="매출 (30일)" value={rev.error ? "—" : `${won(sales)}원`} />
        <Stat
          label="수수료 합계"
          value={rev.error ? "—" : `${won(fee + feeVat)}원`}
          sub={sales > 0 ? `실효 ${feeRate.toFixed(1)}%` : undefined}
          tone="warn"
        />
        <Stat label="정산 예정" value={rev.error ? "—" : `${won(settle)}원`} tone="good" />
        <Stat
          label="실마진(원가 아는 상품)"
          value={rev.error || knownProfit.length === 0 ? "—" : `${won(realMargin)}원`}
          sub={knownProfit.length === 0 ? "원가 장부와 맺힌 상품이 없습니다" : `${knownProfit.length}/${products.length}개 상품 · 정산금 − 매입가·배송비`}
          tone={realMargin < 0 ? "danger" : "good"}
        />
      </section>

      <LoadState
        error={rev.error}
        empty={rev.rows.length === 0}
        emptyHint="최근 30일 매출 내역이 없습니다. 판매가 시작되면 상품별 실마진이 여기에 상시 표시됩니다."
      />

      {products.length > 0 && (
        <Card
          title="상품별 매출 · 수수료"
          right={<span className="text-xs text-neutral-500">원가를 넣으면 실마진이 계산됩니다</span>}
        >
          <Table head={["상품", "수량", "매출", "수수료", "수수료율", "매출-수수료", "원가", "실마진"]}>
            {products.map((p) => (
              <tr key={p.name}>
                <td className="max-w-72 truncate px-4 py-2.5">{p.name}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{p.qty}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{won(p.sales)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-amber-600 dark:text-amber-400">
                  {won(p.fee)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-xs text-neutral-500">
                  {p.sales > 0 ? `${((p.fee / p.sales) * 100).toFixed(1)}%` : "—"}
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {won(p.sales - p.fee)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-xs text-neutral-500">
                  {p.cost == null ? "미입력" : won(p.cost)}
                </td>
                <td className={`px-4 py-2.5 text-right font-semibold tabular-nums ${p.cost != null && p.settle - p.cost < 0 ? "text-red-600 dark:text-red-400" : ""}`}>
                  {p.cost == null ? <span className="font-normal text-xs text-neutral-400">계산 불가</span> : won(p.settle - p.cost)}
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <Card
        title={`지급 예정 (최근 ${PAYOUT_MONTHS}개월)`}
        right={<span className="text-xs text-neutral-500">정산 지급내역 API</span>}
      >
        <LoadState
          error={payouts.error}
          empty={payoutRows.length === 0}
          emptyHint="지급 내역이 없습니다. 첫 정산이 잡히면 지급일과 금액이 여기에 표시됩니다."
        />
        {payoutPartial && (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            {payoutPartial}
          </p>
        )}
        {payoutRows.length > 0 && (
          <Table head={["지급 예정일", "매출 인식 월", "정산 유형", "상태", "매출", "수수료", "지급액"]}>
            {payoutRows.map((p, i) => (
              <tr key={`${p.settlementDate ?? "-"}-${p.settlementType ?? "-"}-${i}`}>
                <td className="px-4 py-2.5 font-medium tabular-nums">
                  {p.settlementDate ?? p.paymentDate ?? "—"}
                </td>
                <td className="px-4 py-2.5 tabular-nums text-neutral-500">
                  {p.revenueRecognitionYearMonth ?? "—"}
                </td>
                <td className="px-4 py-2.5 text-xs text-neutral-500">{p.settlementType ?? "—"}</td>
                <td className="px-4 py-2.5 text-xs">
                  {p.status === "DONE" ? (
                    <span className="text-neutral-500">지급 완료</span>
                  ) : p.status === "SUBJECT" ? (
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">지급 예정</span>
                  ) : (
                    <span className="text-neutral-400">{p.status ?? "—"}</span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {won(p.totalSale ?? p.saleAmount)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-amber-600 dark:text-amber-400">
                  {won(p.serviceFee)}
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {won(p.finalAmount ?? p.settlementAmount)}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <section className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
        <h2 className="font-semibold">실마진이 어떻게 나오나</h2>
        <ul className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
          <li>· 실마진 = 쿠팡 정산금(settlementAmount) − (매입가 + 셀러부담 배송비) × 수량 — 원가는 등록 시 자동 기록된 장부(costs.json)에서 옵니다</li>
          <li>· 장부와 못 맺은 상품은 <b>추정하지 않고</b> &ldquo;계산 불가&rdquo;로 둡니다 — 주문·배송 화면에서 원가를 넣으면 다음 조회부터 잡힙니다</li>
          <li>· 반품비 반영 적자 감지는 실반품이 생긴 뒤 붙입니다(표본 0건)</li>
        </ul>
        <p className="mt-2 text-xs text-neutral-500">
          여기서 나오는 <b>실제 수수료율</b>이 소싱 탐색기의 가정값(10.9% 상한)을 대체합니다 — 실측이
          쌓이면 마진 계산 정확도가 올라갑니다.
        </p>
      </section>

      <Note>
        정산 조회는 <code className="font-mono">recognitionDateTo</code> 가 <b>어제 이하</b>여야 합니다 —
        오늘을 넣으면 400 이 납니다(실측). 최대 31일 구간이라 30일로 조회합니다.
      </Note>
    </div>
  );
}
