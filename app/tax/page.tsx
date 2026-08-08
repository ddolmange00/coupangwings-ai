import { fetchRevenue, unwrap, won, type RevenueItem } from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { PageHead, Stat, Card, Table, LoadState, Note } from "@/app/Panels";
import CacheStamp from "@/app/CacheStamp";

export const dynamic = "force-dynamic";

/** 분기 구하기 — 부가세는 분기 단위로 신고한다 */
function quarterOf(iso?: string): string {
  if (!iso) return "?";
  const d = new Date(iso);
  return `${d.getFullYear()} ${Math.floor(d.getMonth() / 3) + 1}분기`;
}

export default async function Tax() {
  // 캐시 경유(scope='tax')
  const rev = unwrap<RevenueItem>(
    (await cachedCall("tax:revenue:30", () => fetchRevenue(30))).data,
  );

  // 분기별 집계
  const byQ = new Map<string, { sales: number; fee: number; feeVat: number; count: number }>();
  for (const r of rev.rows) {
    const q = quarterOf(r.recognitionDate);
    const cur = byQ.get(q) ?? { sales: 0, fee: 0, feeVat: 0, count: 0 };
    cur.sales += r.saleAmount ?? (r.salePrice ?? 0) * (r.quantity ?? 1);
    cur.fee += r.serviceFee ?? 0;
    cur.feeVat += r.serviceFeeVat ?? 0;
    cur.count += 1;
    byQ.set(q, cur);
  }
  const quarters = [...byQ.entries()].sort((a, b) => b[0].localeCompare(a[0]));

  const totalSales = quarters.reduce((n, [, v]) => n + v.sales, 0);
  // 매출 부가세: 공급대가에 포함된 10% → 매출액 / 11
  const salesVat = Math.round(totalSales / 11);
  // 매입세액: 쿠팡이 발행한 수수료 세금계산서의 부가세
  const inputVat = quarters.reduce((n, [, v]) => n + v.feeVat, 0);

  return (
    <div className="space-y-6">
      <PageHead
        title="세금 도우미"
        tagline="분기마다 막막하지 않게"
        right={<CacheStamp scope="tax" />}
      />

      <section className="grid gap-3 sm:grid-cols-4">
        <Stat label="과세 매출" value={rev.error ? "—" : `${won(totalSales)}원`} />
        <Stat label="매출 부가세" value={rev.error ? "—" : `${won(salesVat)}원`} sub="매출액 ÷ 11" />
        <Stat
          label="매입세액 (수수료)"
          value={rev.error ? "—" : `${won(inputVat)}원`}
          sub="쿠팡 수수료 세금계산서"
          tone="good"
        />
        <Stat
          label="차감 후"
          value={rev.error ? "—" : `${won(salesVat - inputVat)}원`}
          tone="warn"
        />
      </section>

      <LoadState
        error={rev.error}
        empty={rev.rows.length === 0}
        emptyHint="집계할 매출이 없습니다. 판매가 시작되면 분기별 신고 자료가 자동으로 쌓입니다."
      />

      {quarters.length > 0 && (
        <Card title="분기별 집계">
          <Table head={["분기", "건수", "과세 매출", "판매수수료", "수수료 부가세"]}>
            {quarters.map(([q, v]) => (
              <tr key={q}>
                <td className="px-4 py-2.5 font-medium">{q}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{v.count}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{won(v.sales)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{won(v.fee)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{won(v.feeVat)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-800/50 dark:bg-amber-950/30">
        <h2 className="font-semibold text-amber-900 dark:text-amber-300">
          ⚠️ 이 숫자를 그대로 신고하지 마십시오
        </h2>
        <ul className="mt-2 space-y-1 text-amber-800 dark:text-amber-400">
          <li>· 쿠팡 매출만 집계한 것입니다. 다른 채널 매출은 포함돼 있지 않습니다.</li>
          <li>· 매입세액은 쿠팡 수수료분만입니다 — 상품 매입·광고비 등은 별도입니다.</li>
          <li>· 세금계산서는 셀러가 &lsquo;끊는&rsquo; 게 아니라 쿠팡에서 &lsquo;받는&rsquo; 문서입니다.</li>
          <li>· 최종 신고는 세무사 확인을 거치십시오. 이 화면은 <b>자료 정리 도구</b>입니다.</li>
        </ul>
      </section>

      <section className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
        <h2 className="font-semibold">다음에 붙일 것</h2>
        <ul className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
          <li>· 홈택스 입력 항목에 맞춘 집계표 (신용카드·현금영수증 / 기타)</li>
          <li>· 세무사 전달용 파일 내려받기</li>
          <li>· 매입 자료 (도매 매입 · 광고비) 합산</li>
        </ul>
      </section>

      <Note>
        매출 부가세는 <b>공급대가에 포함된 10%</b>를 역산한 값입니다(매출액 ÷ 11). 쿠팡이 지급하는 정산금은
        부가세가 포함된 금액이므로 이 기준으로 신고합니다.
      </Note>
    </div>
  );
}
