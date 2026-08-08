"use client";

import { useEffect, useState } from "react";

const won = (n: number) => n.toLocaleString("ko-KR");

interface Item {
  name: string;
  priceKrw: number | null;
  url: string | null;
}

interface Payload {
  ok: boolean;
  items?: Item[];
  reason?: string;
  note?: string;
  cached?: boolean;
}

/**
 * 쿠팡 판매가 [참고].
 *
 * 🔴 쿠팡에 직접 붙지 않는다 — Exa 검색 인덱스 캐시만 읽는다(CLAUDE.md §3.1 red line).
 * 🔴 **마진 판정에 쓰지 않는다.** 인덱스 수집 시점을 알 수 없어 현재가와 다를 수 있다.
 *    다나와가 다루지 않는 품목(성인용품 등)에서 시장가를 가늠하는 유일한 통로라 남긴다.
 */
export default function CoupangPrices({
  keyword,
  /** 자동 시도 여부 — 다나와 시장가가 없을 때 폴백으로 켜진다 */
  auto = true,
}: {
  keyword: string;
  auto?: boolean;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(auto);

  useEffect(() => {
    if (!auto) return;
    let alive = true;
    setLoading(true);
    fetch(`/api/coupang-prices?keyword=${encodeURIComponent(keyword)}`)
      .then((r) => r.json() as Promise<Payload>)
      .catch((e) => ({ ok: false, reason: `조회 실패 — ${String(e)}` }) as Payload)
      .then((j) => {
        if (!alive) return;
        setData(j);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [keyword, auto]);

  if (loading) {
    return (
      <p className="flex items-center gap-2 text-xs text-neutral-500">
        <span className="size-2 animate-pulse rounded-full bg-blue-500" />
        쿠팡 판매가 조회 중…
      </p>
    );
  }
  if (!data) return null;

  if (!data.ok) {
    return <p className="text-xs text-amber-700 dark:text-amber-400">{data.reason}</p>;
  }

  const items = data.items ?? [];
  if (items.length === 0) {
    return (
      <p className="text-xs text-neutral-500">
        쿠팡 검색 인덱스에서도 이 키워드의 상품 가격을 찾지 못했습니다.
      </p>
    );
  }

  const prices = items.map((i) => i.priceKrw!).filter(Boolean).sort((a, b) => a - b);
  const mid = prices.length ? prices[Math.floor(prices.length / 2)] : null;

  return (
    <div className="space-y-1.5">
      {mid != null && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          쿠팡 {items.length}건 · 중앙 <strong>{won(mid)}원</strong> · 범위 {won(prices[0])}~
          {won(prices[prices.length - 1])}원
        </p>
      )}
      <ul className="space-y-1">
        {items.map((it, i) => (
          <li key={it.url ?? `${it.name}-${i}`} className="flex items-baseline gap-2 text-xs">
            {it.url ? (
              <a
                href={it.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 flex-1 truncate hover:underline"
                title={it.name}
              >
                {it.name}
              </a>
            ) : (
              <span className="min-w-0 flex-1 truncate">{it.name}</span>
            )}
            <span className="shrink-0 font-medium tabular-nums">
              {it.priceKrw != null ? `${won(it.priceKrw)}원` : "—"}
            </span>
          </li>
        ))}
      </ul>
      {/* 🔴 신선도를 숨기지 않는다 — 이 값이 언제 것인지 모른다는 사실이 판단에 필요하다 */}
      <p className="text-[11px] text-neutral-400">
        {data.note ?? "검색 인덱스 캐시 — 수집 시점 미상, 현재가와 다를 수 있음"} · 마진 판정에는
        쓰지 않습니다
      </p>
    </div>
  );
}
