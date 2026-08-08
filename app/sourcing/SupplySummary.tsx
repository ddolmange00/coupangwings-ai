"use client";

import { useSupply, cheapest } from "./supplyClient";

const won = (n: number) => n.toLocaleString("ko-KR");

export interface DbSupply {
  supply_count: number;
  cost: number;
  min_cost: number;
  ship_fee: number | null;
  ship_bearer: string | null;
  market: string;
  breakEven: number | null;
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="text-xs text-neutral-500">{label}</span>
      <span className="text-right text-sm font-medium tabular-nums">
        {value}
        {sub && <span className="ml-1.5 text-xs font-normal text-neutral-400">{sub}</span>}
      </span>
    </div>
  );
}

const MARKET_LABEL: Record<string, string> = {
  supply: "위탁 (도매매)",
  dome: "사입 (도매꾹)",
};

/**
 * 공급 요약 — **적재분이 없으면 라이브 조회 결과로 채운다.**
 *
 * 🔴 예전에는 supply_daily 만 보고 "도매꾹 공급 데이터 미수집"으로 남았다. 바로 아래
 *    매입처 후보는 라이브로 떠 있는데도 그랬다(대표님 실사용 지적). 같은 화면이
 *    서로 다른 말을 하면 안 된다 — 조회가 끝나면 그 값으로 채운다.
 */
export default function SupplySummary({
  keyword,
  db,
  feeNote,
  feePct,
}: {
  keyword: string;
  /** supply_daily 적재분(있으면 우선 표시하되, 없으면 라이브로 채운다) */
  db: DbSupply | null;
  feeNote?: string | null;
  feePct: string;
}) {
  const { data, error, loading } = useSupply(keyword);

  // 적재분이 있으면 그대로, 없으면 라이브 최저 원가 후보로 채운다
  const live = data ? cheapest(data.results) : null;
  const source = db ? "적재분" : live ? "지금 조회분" : null;

  const supplyCount = db?.supply_count ?? data?.supplyCount ?? null;
  const cost = db?.cost ?? (live?.detail?.priceSupply ?? null);
  const minCost = db?.min_cost ?? (live?.item.price ?? null);
  const shipFee = db?.ship_fee ?? live?.item.shippingFee ?? null;
  const shipBearer = db?.ship_bearer ?? live?.item.shippingBearer ?? null;
  const be = db?.breakEven ?? live?.detail?.breakEvenSupply ?? null;
  const market = db?.market ?? "supply";

  if (!db && loading) {
    return (
      <p className="flex items-center gap-2 py-2 text-sm text-neutral-500">
        <span className="size-2 animate-pulse rounded-full bg-blue-500" />
        도매꾹에서 지금 조회하는 중…
      </p>
    );
  }

  if (!db && error) {
    return (
      <p className="rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-400">
        도매꾹 조회 실패 — {error}
      </p>
    );
  }

  if (supplyCount == null || cost == null) {
    return (
      <p className="text-sm text-neutral-500">
        도매꾹에서 이 키워드의 매입 후보를 찾지 못했습니다.
      </p>
    );
  }

  return (
    <>
      <Row
        label="도매 공급"
        value={`${won(supplyCount)}건`}
        sub={MARKET_LABEL[market] ?? market}
      />
      <Row
        label="매입가"
        value={`${won(cost)}원`}
        sub={minCost != null ? `최저 ${won(minCost)}원` : undefined}
      />
      <Row
        label="배송비"
        value={shipBearer === "P" ? `${won(shipFee ?? 0)}원 (셀러)` : "구매자 부담"}
      />
      {be != null && <Row label="손익분기 판매가" value={`${won(be)}원`} sub={`수수료 ${feePct}%`} />}
      {feeNote && <p className="pt-1 text-[11px] text-neutral-400">{feeNote}</p>}
      {source && (
        <p className="pt-1 text-[11px] text-neutral-400">
          {source === "지금 조회분"
            ? "이 화면을 열 때 도매꾹에서 바로 조회한 값입니다"
            : "저장된 수집분입니다"}
        </p>
      )}
    </>
  );
}
