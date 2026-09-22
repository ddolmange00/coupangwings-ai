"use client";

import { useSupply } from "./supplyClient";

const won = (n: number) => n.toLocaleString("ko-KR");

export interface DbSupply {
  supply_count: number;
  /** 키워드 아래 공급 후보의 최저 표시가. 특정 SKU의 원가로 취급하지 않는다. */
  min_cost: number;
  market: string;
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
export default function SupplySummary({ keyword, db }: { keyword: string; db: DbSupply | null }) {
  const { data, error, loading } = useSupply(keyword);

  const livePrices = (data?.results ?? [])
    .map((row) => row.item.price)
    .filter((price) => Number.isFinite(price) && price > 0)
    .sort((a, b) => a - b);
  const source = db ? "적재분" : data ? "지금 조회분" : null;

  const supplyCount = db?.supply_count ?? data?.supplyCount ?? null;
  const minCost = db?.min_cost ?? livePrices[0] ?? null;
  const maxCost = livePrices.length ? livePrices[livePrices.length - 1] : null;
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

  if (supplyCount == null) {
    return (
      <p className="text-sm text-neutral-500">
        도매꾹에서 이 키워드의 매입 후보를 찾지 못했습니다.
      </p>
    );
  }

  return (
    <>
      <Row
        label="도매 공급 후보"
        value={`${won(supplyCount)}건`}
        sub={MARKET_LABEL[market] ?? market}
      />
      <Row
        label="후보 표시가"
        value={minCost != null ? `${won(minCost)}원부터` : "가격 미수집"}
        sub={maxCost != null && maxCost !== minCost ? `현재 조회 ${won(minCost ?? maxCost)}~${won(maxCost)}원` : "SKU별 가격 상이"}
      />
      <p className="pt-1 text-[11px] leading-relaxed text-neutral-400">
        이 값은 키워드 아래 공급 후보들의 가격대 참고입니다. 배송비·손익분기·마진은 상품마다 달라 SKU 상세에서만 계산합니다.
      </p>
      {source && (
        <p className="pt-1 text-[11px] text-neutral-400">
          {source === "지금 조회분"
            ? "이 화면을 열 때 도매꾹에서 바로 조회한 후보입니다"
            : "저장된 키워드 공급 요약입니다"}
        </p>
      )}
    </>
  );
}
