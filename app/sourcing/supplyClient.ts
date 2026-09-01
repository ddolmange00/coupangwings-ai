"use client";

import { useEffect, useState } from "react";

/**
 * 도매꾹 라이브 조회를 **한 번만** 하고 여러 블록이 나눠 쓴다.
 *
 * 🔴 왜 필요한가(대표님 실사용 지적 2026-08-03): "공급과 가격" 요약과 상단 결론이
 *    DB(supply_daily)에만 의존해서, 매입처 후보는 라이브로 떠 있는데 위 블록들은
 *    "도매꾹 공급 데이터 미수집"으로 남아 있었다. 같은 화면이 서로 다른 말을 한 것이다.
 *    → 라이브 결과를 공유해 **한 화면이 한 가지 사실만 말하게** 한다.
 *
 * 컴포넌트마다 fetch 하면 같은 키워드로 3번 나가므로 모듈 스코프에서 in-flight 를 공유한다.
 */

export interface SupplyItem {
  no: string;
  title: string;
  price: number;
  unitQty: number;
  shippingFee: number;
  shippingBearer: string;
  url: string;
  thumb: string;
}

export interface SupplyDetail {
  priceDome: number;
  priceSupply: number;
  priceDomeTiers?: { qty: number; price: number }[];
  priceSupplyTiers?: { qty: number; price: number }[];
  breakEvenSupply: number;
  breakEvenDome: number | null;
  resaleMinimum: number;
  inventory: number;
  domeMoq: number;
  initialCapital: number;
  costSaving: number;
  country: string;
  model: string;
  modelUsable: boolean;
  hasSafetyCert: boolean;
}

export interface MarginData {
  sellPrice: number;
  costPrice: number;
  shippingBorne: number;
  totalFee: number;
  effectiveFeeRate: number;
  margin: number;
  marginRate: number;
  breakEvenPrice: number;
  grade: "good" | "thin" | "loss";
}

export interface SupplyRow {
  item: SupplyItem;
  detail: SupplyDetail | null;
  consign: MarginData | null;
  purchase: MarginData | null;
  band: { fit: string; label: string | null; detail: string } | null;
  segment: {
    seg: number;
    label: string;
    median: number;
    low: number;
    high: number;
    far: boolean;
    detail: string;
  } | null;
  match: {
    market_name: string | null;
    market_price: number | null;
    verdict: string;
    similarity: number | null;
    verdict_note: string | null;
    matched_date: string;
  } | null;
  error: string | null;
}

export interface SupplyPayload {
  keyword: string;
  supplyCount: number;
  sort?: string;
  marketBand: { median: number; p25: number; p75: number; low: number; high: number } | null;
  segments: { seg: number; label: string | null; low: number; high: number; median: number; n: number }[];
  segmentsReason: string | null;
  segmentSummary: {
    seg: number;
    label: string;
    median: number;
    candidates: number;
    bestTitle: string;
    breakEven: number;
    margin: number;
  }[];
  results: SupplyRow[];
  notes: Record<string, string>;
}

export interface SupplyState {
  data: SupplyPayload | null;
  error: string | null;
  loading: boolean;
}

type Cached = { promise: Promise<SupplyPayload>; at: number };
const KEY = Symbol.for("coupangwings.supplyClient");
const g = globalThis as unknown as Record<symbol, Map<string, Cached> | undefined>;
const inflight: Map<string, Cached> = (g[KEY] ??= new Map());

/** 같은 화면 안에서만 공유하면 되므로 짧게 — 새로고침하면 다시 조회한다 */
const TTL_MS = 5 * 60_000;

function load(keyword: string): Promise<SupplyPayload> {
  const hit = inflight.get(keyword);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;

  const promise = (async () => {
    const res = await fetch(`/api/supply?keyword=${encodeURIComponent(keyword)}`);
    const j = await res.json();
    if (!res.ok) throw new Error(j.error ?? "도매꾹 조회 실패");
    return j as SupplyPayload;
  })();

  // 실패는 캐시에 굳히지 않는다 — 다시 열면 재시도되게
  promise.catch(() => inflight.delete(keyword));
  inflight.set(keyword, { promise, at: Date.now() });
  return promise;
}

/**
 * 라이브 시장가가 적재되면 **후보 대역 라벨도 낡는다** — /api/supply 가 조회 시점의
 * marketBand 를 박아 내려주기 때문이다(실측: 시장가가 뜬 화면에서 후보는 여전히
 * "시장가 미수집 — 같은 급인지 판정할 수 없습니다"). 그때 이 함수로 다시 불러온다.
 */
const listeners = new Set<() => void>();

export function invalidateSupply(keyword: string) {
  inflight.delete(keyword);
  for (const fn of listeners) fn();
}

export function useSupply(keyword: string): SupplyState {
  const [state, setState] = useState<SupplyState>({
    data: null,
    error: null,
    loading: true,
  });

  const [tick, setTick] = useState(0);

  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    // 재조회 중에도 이전 값을 지우지 않는다 — 화면이 깜빡이며 비지 않게
    setState((s) => ({ ...s, loading: true }));
    load(keyword)
      .then((data) => alive && setState({ data, error: null, loading: false }))
      .catch((e) =>
        alive && setState({ data: null, error: String(e?.message ?? e), loading: false }),
      );
    return () => {
      alive = false;
    };
  }, [keyword, tick]);

  return state;
}

/** 후보 중 원가 구성이 가장 싼 것 — 요약 줄의 대표값 */
export function cheapest(rows: SupplyRow[]): SupplyRow | null {
  const withDetail = rows.filter((r) => r.detail);
  if (withDetail.length === 0) return null;
  return withDetail.reduce((a, b) =>
    (a.detail!.breakEvenSupply ?? Infinity) <= (b.detail!.breakEvenSupply ?? Infinity) ? a : b,
  );
}
