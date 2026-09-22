"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  SOURCE_LABEL,
  type MultiSourcePayload,
  type SourceItem,
} from "@/lib/multiSource";
import { assessOverseasOpportunity } from "@/lib/overseasOpportunity";

type MarketState =
  | { status: "loading" }
  | { status: "ready"; data: MultiSourcePayload }
  | { status: "error"; reason: string };

const won = (value: number | null | undefined) =>
  value == null ? "—" : `${Math.round(value).toLocaleString("ko-KR")}원`;
const pct = (value: number | null | undefined) =>
  value == null ? "—" : `${(value * 100).toFixed(1)}%`;

export default function OverseasDiscoveryWorkspace({
  keyword,
  snapshot,
}: {
  keyword: string;
  snapshot: { item: SourceItem; firstSeen: string; lastSeen: string };
}) {
  const { item } = snapshot;
  const [market, setMarket] = useState<MarketState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setMarket({ status: "loading" });
    void fetch("/api/multi-source", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword, mode: "market" }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json()) as
          | MultiSourcePayload
          | { ok: false; reason: string };
        if (!response.ok || !("items" in payload)) {
          throw new Error("reason" in payload ? payload.reason : `시장 조회 실패 (${response.status})`);
        }
        setMarket({ status: "ready", data: payload });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setMarket({
            status: "error",
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => controller.abort();
  }, [keyword, item.id]);
  const opportunity = useMemo(
    () =>
      market.status === "ready"
        ? assessOverseasOpportunity(item, market.data.items)
        : null,
    [item, market],
  );

  return (
    <div className="space-y-5">
      <nav className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]">
        <Link
          href={`/sourcing/keywords?q=${encodeURIComponent(keyword)}`}
          className="hover:text-[var(--accent-hover)]"
        >
          “{keyword}” 상품 모니터
        </Link>
        <span className="text-neutral-300">/</span>
        <span className="font-semibold text-[var(--foreground)]">
          해외 신규상품 분석
        </span>
      </nav>

      <header className="grid gap-5 border-b border-[var(--border-subtle)] pb-5 md:grid-cols-[8rem_minmax(0,1fr)_16rem]">
        <div className="flex aspect-square items-center justify-center overflow-hidden bg-neutral-100">
          {item.image ? (
            <img
              src={item.image}
              alt=""
              referrerPolicy="no-referrer"
              className="size-full object-cover"
            />
          ) : (
            <span className="text-xs text-neutral-400">이미지 없음</span>
          )}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="border-b-2 border-[var(--accent)] px-1 py-1 font-medium text-[var(--accent-hover)]">
              {SOURCE_LABEL[item.platform]} 해외 신규상품
            </span>
            <span className="text-[var(--text-secondary)]">
              발견 키워드 {keyword}
            </span>
          </div>
          <h1 className="mt-2 text-xl font-semibold leading-7 tracking-tight">
            {item.title}
          </h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            국내 상품과 동일 SKU를 찾는 화면이 아닙니다. 이 해외 상품 자체를 국내에 신규등록했을 때의 사업성을 봅니다.
          </p>
          {item.url && (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex text-xs font-medium text-[var(--accent-hover)] hover:underline"
            >
              해외 상품 원문 열기 ↗
            </a>
          )}
        </div>

        <div className="border-t border-[var(--border-subtle)] pt-4 md:border-l md:border-t-0 md:pl-5 md:pt-0">
          <p className="text-xs text-[var(--text-secondary)]">해외 표시가</p>
          <strong className="mt-1 block text-xl font-semibold tabular-nums">
            {item.currency} {item.priceMin.toLocaleString("ko-KR")}
          </strong>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            참고 환산 {won(item.priceKrw)}
          </p>
          <p className="mt-3 text-[11px] text-[var(--text-secondary)]">
            MOQ {item.minOrderQty ?? "미표기"} · 국제배송{" "}
            {item.shippingPrice == null ? "미표기" : `${item.currency} ${item.shippingPrice}`}
          </p>
        </div>
      </header>
      {market.status === "loading" && (
        <p className="py-8 text-sm text-[var(--text-secondary)]">
          “{keyword}” 국내 시장 가격대를 확인하고 있습니다…
        </p>
      )}
      {market.status === "error" && (
        <div className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          국내 시장 조회 실패 — {market.reason}
        </div>
      )}

      {opportunity && (
        <>
          <section className="grid grid-cols-2 gap-px overflow-hidden border border-[var(--border-subtle)] bg-[var(--border-subtle)] md:grid-cols-4">
            {[
              ["수입원가", won(opportunity.landedCostKrw)],
              // 해외 최소마진은 정책값(PRODUCT_MARGIN_POLICY.minimumOverseas)이다 — 판정에 쓴 값을 그대로 적는다.
              [`해외 ${(opportunity.minMarginRate * 100).toFixed(0)}% 최소마진가`, won(opportunity.floorPrice)],
              ["추천 판매가", won(opportunity.suggestedPrice)],
              ["예상마진", pct(opportunity.marginRate)],
            ].map(([label, value]) => (
              <div key={label} className="bg-white px-4 py-4">
                <p className="text-[11px] text-[var(--text-secondary)]">{label}</p>
                <strong className="mt-1 block text-lg tabular-nums">{value}</strong>
              </div>
            ))}
          </section>

          {opportunity.priceGapWarning && (
            <div role="alert" className="border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <strong className="font-semibold">가격격차 경고</strong> — 국내 시장 중앙값이 수입원가의{" "}
              {opportunity.priceGapRatio?.toFixed(1)}배입니다. 번역·상품군 불일치 가능 — 사람 확인 필요. 후보에는
              남기지만 자동 등록 준비에서는 뺍니다.
            </div>
          )}

          <section className="grid gap-6 border-b border-[var(--border-subtle)] pb-5 md:grid-cols-[1fr_20rem]">
            <div>
              <h2 className="text-sm font-semibold">국내 키워드 시장 가격대</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                “{keyword}” 시장 분포입니다. 동일상품 가격이 아니라 신규등록 판매가를 잡기 위한 시장 문맥입니다.
              </p>
              <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden border-y border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-5">
                {[
                  ["하위", opportunity.marketLow],
                  ["25%", opportunity.marketP25],
                  ["중앙", opportunity.marketMedian],
                  ["75%", opportunity.marketP75],
                  ["상위", opportunity.marketHigh],
                ].map(([label, value]) => (
                  <div key={label} className="bg-white px-3 py-3">
                    <p className="text-[10px] text-[var(--text-secondary)]">{label}</p>
                    <strong className="mt-1 block text-sm tabular-nums">{won(value as number | null)}</strong>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h2 className="text-sm font-semibold">신규등록 판정</h2>
              <div className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <span className="text-[var(--text-secondary)]">viability</span>
                  <strong>{opportunity.viability}</strong>
                </div>
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <span className="text-[var(--text-secondary)]">시장 표본</span>
                  <strong>{opportunity.marketSampleN}건</strong>
                </div>
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <span className="text-[var(--text-secondary)]">판매 흔적</span>
                  <strong>{opportunity.soldSampleN}건</strong>
                </div>
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                  <span className="text-[var(--text-secondary)]">건당 예상이익</span>
                  <strong>{won(opportunity.marginKrw)}</strong>
                </div>
              </div>
            </div>
          </section>

          <section>
            <h2 className="text-sm font-semibold">수입원가 근거</h2>
            <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div className="border-b border-[var(--border-subtle)] pb-2">
                <p className="text-[var(--text-secondary)]">상품가 환산</p>
                <strong className="mt-1 block">{won(opportunity.priceKrw)}</strong>
              </div>
              <div className="border-b border-[var(--border-subtle)] pb-2">
                <p className="text-[var(--text-secondary)]">국제배송</p>
                <strong className="mt-1 block">
                  {opportunity.shippingMissing ? "미확정" : won(opportunity.shippingKrw)}
                </strong>
              </div>
              <div className="border-b border-[var(--border-subtle)] pb-2">
                <p className="text-[var(--text-secondary)]">관세</p>
                <strong className="mt-1 block">{won(opportunity.dutyKrw)}</strong>
              </div>
              <div className="border-b border-[var(--border-subtle)] pb-2">
                <p className="text-[var(--text-secondary)]">수입부가세 선납</p>
                <strong className="mt-1 block">{won(opportunity.vatPrepayKrw)}</strong>
              </div>
            </div>
            <p className={`mt-4 text-xs leading-5 ${opportunity.shippingMissing || opportunity.priceGapWarning ? "text-amber-700" : "text-[var(--text-secondary)]"}`}>
              {opportunity.note}
            </p>
            <p className="mt-2 text-[11px] text-[var(--text-secondary)]">
              자동 등록 준비: {opportunity.autoReady ? "가능" : "보류"} · 신규상품 후보 자체는 동일 SKU 매칭 없이 평가합니다.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
