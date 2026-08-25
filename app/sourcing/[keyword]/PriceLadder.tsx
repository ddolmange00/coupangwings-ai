import { calcAdvanced } from "@/lib/margin";

const won = (n: number) => n.toLocaleString("ko-KR");

interface LadderRow {
  label: string;
  note?: string;
  sellPrice: number;
}

/**
 * 판매가 시나리오 — "얼마에 팔아야 경쟁력 있나"(설계 C5).
 *
 * 손익분기~시장 중앙가 구간에서 판매가별 무광고/광고포함 순익을 나란히 보여준다.
 * 🔴 각 행의 값은 calcAdvanced 를 **그 자리에서 1회씩** 호출한 결과다 — 새 계산 로직 0,
 *    카드·심사 화면과 같은 산식(이원화 금지). 세그먼트가 없으면 표를 만들지 않는다.
 */
export default function PriceLadder({
  cost,
  shipFee,
  shipWho,
  low,
  median,
}: {
  cost: number;
  shipFee: number;
  shipWho: "P" | "C" | string;
  /** 오늘(또는 최근) 시장가 최저·중앙. 없으면 null 을 넘긴다 */
  low: number | null;
  median: number | null;
}) {
  if (!cost || !median) return null;

  const rows: LadderRow[] = [];
  const base = calcAdvanced({
    sellPrice: 0,
    costPrice: cost,
    shippingFee: shipFee,
    shippingBearer: shipWho,
    adRate: 0,
  });
  const breakeven = base.base.breakEvenPrice;
  rows.push({ label: "손익분기", note: "여기까지만 팔면 0원", sellPrice: breakeven });
  if (low != null && low < median) {
    rows.push({ label: "최저가 추격", note: "유입은 많지만 마진 얇음", sellPrice: low });
  }
  rows.push({
    label: "중앙가 −10%",
    note: "공격적 입찰",
    sellPrice: Math.round(median * 0.9),
  });
  rows.push({ label: "시장 중앙가", note: "표준 포지션", sellPrice: median });
  rows.push({
    label: "중앙가 +10%",
    note: "리뷰·후기 우위일 때",
    sellPrice: Math.round(median * 1.1),
  });

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-sm">
        <thead className="border-b border-neutral-200 text-left text-xs text-neutral-500 dark:border-neutral-800">
          <tr>
            <th className="py-2 pr-3 font-medium">판매가 포지션</th>
            <th className="py-2 pr-3 text-right font-medium">판매가</th>
            <th className="py-2 pr-3 text-right font-medium">무광고 순익</th>
            <th className="py-2 pr-3 text-right font-medium" title="네이버 검색광고 통설 10% 가정 — 실제 입찰가로 덮어 쓸 수 있다">
              광고 10% 후
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const adv = calcAdvanced({
              sellPrice: row.sellPrice,
              costPrice: cost,
              shippingFee: shipFee,
              shippingBearer: shipWho,
            });
            const marginTone =
              adv.base.margin > 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400";
            const adTone =
              adv.withAd > 0
                ? "text-emerald-600 dark:text-emerald-400"
                : adv.withAd === 0
                  ? "text-neutral-500"
                  : "text-rose-600 dark:text-rose-400";
            return (
              <tr key={row.label} className="border-b border-neutral-100 last:border-0 dark:border-neutral-800/60">
                <td className="py-2 pr-3">
                  <span className="font-medium">{row.label}</span>
                  {row.note && (
                    <span className="ml-2 text-[11px] text-neutral-400">{row.note}</span>
                  )}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">{won(row.sellPrice)}원</td>
                <td className={`py-2 pr-3 text-right font-semibold tabular-nums ${marginTone}`}>
                  {adv.base.margin > 0 ? "+" : ""}
                  {won(adv.base.margin)}원 ({Math.round(adv.base.marginRate * 100)}%)
                </td>
                <td className={`py-2 pr-3 text-right tabular-nums ${adTone}`}>
                  {adv.withAd > 0 ? "+" : ""}
                  {won(adv.withAd)}원
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
