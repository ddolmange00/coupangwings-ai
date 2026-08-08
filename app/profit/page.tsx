import { fetchRevenue, unwrap, won, type RevenueItem } from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { PageHead, Stat, Card, Table, LoadState, Note } from "@/app/Panels";
import CacheStamp from "@/app/CacheStamp";

export const dynamic = "force-dynamic";

export default async function Profit() {
  // 캐시 경유(scope='profit')
  const rev = unwrap<RevenueItem>(
    (await cachedCall("profit:revenue:30", () => fetchRevenue(30))).data,
  );

  const sum = (f: (r: RevenueItem) => number | undefined) =>
    rev.rows.reduce((n, r) => n + (f(r) ?? 0), 0);

  const sales = sum((r) => r.saleAmount ?? (r.salePrice ?? 0) * (r.quantity ?? 1));
  const fee = sum((r) => r.serviceFee);
  const feeVat = sum((r) => r.serviceFeeVat);
  const settle = sum((r) => r.settlementAmount);
  const feeRate = sales > 0 ? ((fee + feeVat) / sales) * 100 : 0;

  // 상품별 집계
  const byProduct = new Map<string, { name: string; qty: number; sales: number; fee: number }>();
  for (const r of rev.rows) {
    const key = String(r.vendorItemId ?? r.productName ?? "?");
    const cur = byProduct.get(key) ?? {
      name: r.productName ?? "—",
      qty: 0,
      sales: 0,
      fee: 0,
    };
    cur.qty += r.quantity ?? 0;
    cur.sales += r.saleAmount ?? (r.salePrice ?? 0) * (r.quantity ?? 1);
    cur.fee += (r.serviceFee ?? 0) + (r.serviceFeeVat ?? 0);
    byProduct.set(key, cur);
  }
  const products = [...byProduct.values()].sort((a, b) => b.sales - a.sales);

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
        <Stat label="건수" value={rev.error ? "—" : rev.rows.length} />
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
          <Table head={["상품", "수량", "매출", "수수료", "수수료율", "매출-수수료"]}>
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
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <section className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
        <h2 className="font-semibold">다음에 붙일 것</h2>
        <ul className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
          <li>· 원가 1회 입력 → 상품별 <b>실마진</b> 상시 표시</li>
          <li>· 적자 상품 자동 감지 (반품비 반영)</li>
          <li>· 입금 예정 캘린더 (월정산 / 주정산 / 빠른정산)</li>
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
