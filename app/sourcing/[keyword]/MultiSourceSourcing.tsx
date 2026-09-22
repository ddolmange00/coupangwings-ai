"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  DOMESTIC_SUPPLY_PLATFORMS,
  OVERSEAS_DISCOVERY_PLATFORMS,
  SELLING_PLATFORMS,
  SOURCE_LABEL,
  type MultiSourcePayload,
  type SourceAttempt,
  type SourceAttemptPlatform,
  type SourceItem,
  type SourcePlatform,
} from "@/lib/multiSource";
import { productAnalysisHref, retrievalChannelLabel } from "@/lib/sourcingLinks";

type ApiResult = MultiSourcePayload | { ok: false; reason: string };

function price(value: number, currency: string): string {
  const rounded = currency === "KRW" ? Math.round(value) : Math.round(value * 100) / 100;
  return currency === "KRW"
    ? `${rounded.toLocaleString("ko-KR")}원`
    : `${currency} ${rounded.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}`;
}

function sourceLabel(platform: SourceAttemptPlatform): string {
  if (platform === "naver_extended") return "추가 통계";
  if (platform === "coupang_index") return "쿠팡 검색 인덱스";
  return SOURCE_LABEL[platform];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numeric(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 🔴 수집기의 검색결과 카운트는 **파싱 실패를 0·1 로 돌려준다**(실측 2026-09-02:
 *    네이버 통합검색이 418 로 막혀 전 키워드가 `쇼핑_검색결과: 1`, `전체_검색결과: 0`).
 *    그 값이 화면에 "1"로 찍히면 셀러는 "경쟁 상품 1개"로 읽는다 — 실패를 정상으로 둔갑시키는
 *    조용한 폴백이라 여기서 끊는다. 검색결과 수가 1 이하일 수 없으므로 미확인으로 돌린다.
 */
function searchCount(value: unknown): number | null {
  const parsed = numeric(value);
  return parsed != null && parsed > 1 ? parsed : null;
}

function SourceStatus({ attempt }: { attempt: SourceAttempt }) {
  return (
    <div
      className={`border-b px-1 py-2 text-xs ${
        attempt.ok
          ? "border-emerald-200 text-emerald-800 dark:border-emerald-900 dark:text-emerald-300"
          : "border-neutral-200 text-neutral-500 dark:border-neutral-800"
      }`}
      title={attempt.reason || undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <strong className="font-medium">{sourceLabel(attempt.platform)}</strong>
        <span>{attempt.ok ? `${attempt.itemCount}건` : "실패"}</span>
      </div>
      {attempt.reason && <p className="mt-1 line-clamp-2 text-[10px] leading-snug">{attempt.reason}</p>}
    </div>
  );
}

function ItemTable({ items, keyword, onAnalyze }: { items: SourceItem[]; keyword: string; onAnalyze?: (item: SourceItem) => void }) {
  const sorted = items.slice().sort((a, b) => a.priceMin - b.priceMin);
  return (
    <div className="max-h-[420px] overflow-auto border-y border-neutral-200 dark:border-neutral-800">
      <table className="w-full min-w-[840px] text-xs">
        <thead className="sticky top-0 z-10 bg-neutral-50 text-left text-[11px] text-neutral-500 dark:bg-neutral-900">
          <tr>
            <th className="px-3 py-2 font-medium">상품</th>
            <th className="px-3 py-2 text-right font-medium">표시 가격</th>
            <th className="px-3 py-2 text-right font-medium">참고 환산</th>
            <th className="px-3 py-2 text-right font-medium">배송비</th>
            <th className="px-3 py-2 text-right font-medium">MOQ</th>
            <th className="px-3 py-2 font-medium">판매 신호</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {sorted.map((item) => (
            <tr key={`${item.platform}-${item.id}`} className="align-top">
              <td className="max-w-[420px] px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                    {retrievalChannelLabel(item)}
                  </span>
                  <div className="min-w-0">
                    {SELLING_PLATFORMS.includes(item.platform) || OVERSEAS_DISCOVERY_PLATFORMS.includes(item.platform) ? (
                      onAnalyze ? (
                        <button
                          type="button"
                          onClick={() => onAnalyze(item)}
                          className="line-clamp-2 text-left leading-snug hover:underline"
                        >
                          {item.title}
                        </button>
                      ) : (
                        <Link
                          href={productAnalysisHref(item, keyword)}
                          className="line-clamp-2 leading-snug hover:underline"
                        >
                          {item.title}
                        </Link>
                      )
                    ) : item.url ? (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="line-clamp-2 leading-snug hover:underline"
                      >
                        {item.title}
                      </a>
                    ) : (
                      <p className="line-clamp-2 leading-snug">{item.title}</p>
                    )}
                    <p className="mt-0.5 text-[10px] text-neutral-400">
                      {[item.seller, item.matchReason].filter(Boolean).join(" · ")}
                    </p>
                    {(SELLING_PLATFORMS.includes(item.platform) || OVERSEAS_DISCOVERY_PLATFORMS.includes(item.platform)) && item.url && (
                      <a href={item.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-[10px] text-[var(--accent-hover)] hover:underline">
                        원문 ↗
                      </a>
                    )}
                    {item.freshnessNote && (
                      <p className="mt-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                        {item.freshnessNote}
                      </p>
                    )}
                  </div>
                </div>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">
                {price(item.priceMin, item.currency)}
                {item.priceMax != null && item.priceMax !== item.priceMin
                  ? ` ~ ${price(item.priceMax, item.currency)}`
                  : ""}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-neutral-500">
                {item.currency === "KRW"
                  ? "—"
                  : item.priceKrw != null
                    ? `약 ${price(item.priceKrw, "KRW")}`
                    : "환율 없음"}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-neutral-500">
                {item.shippingPrice == null ? "미표기" : price(item.shippingPrice, item.currency)}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                {item.minOrderQty ?? "미표기"}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-neutral-500">
                {[
                  item.rating != null ? `평점 ${item.rating}` : "",
                  item.reviewCount != null ? `리뷰 ${item.reviewCount.toLocaleString()}` : "",
                  item.salesText,
                  item.discountText,
                ]
                  .filter(Boolean)
                  .join(" · ") || "미표기"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SourceGroup({
  title,
  note,
  platforms,
  data,
  keyword,
  onAnalyze,
}: {
  title: string;
  note: string;
  platforms: readonly SourcePlatform[];
  data: MultiSourcePayload;
  keyword: string;
  onAnalyze?: (item: SourceItem) => void;
}) {
  const items = data.items.filter(
    (item) => platforms.includes(item.platform) && item.matchStatus !== "excluded",
  );
  const summaries = data.summaries.filter((summary) => platforms.includes(summary.platform));
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="text-[11px] text-neutral-500">{note}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {summaries.map((summary) => (
            <span
              key={`${summary.platform}-${summary.currency}`}
              className="rounded-full bg-neutral-100 px-2 py-1 text-[10px] tabular-nums text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
            >
              {summary.label} {summary.count}건 · {price(summary.min, summary.currency)} ~{" "}
              {price(summary.max, summary.currency)} · 중위 {price(summary.median, summary.currency)}
              {summary.excludedCount ? ` · 제외 ${summary.excludedCount}` : ""}
            </span>
          ))}
        </div>
      </div>
      {items.length ? (
        <ItemTable items={items} keyword={keyword} onAnalyze={onAnalyze} />
      ) : (
        <div className="border-y border-dashed border-neutral-300 px-4 py-7 text-center text-xs text-neutral-500 dark:border-neutral-700">
          이 그룹에서 가격이 확인된 일치 상품이 없습니다. 위 소스 상태에서 원인을 확인하십시오.
        </div>
      )}
    </section>
  );
}

function Analytics({ data }: { data: MultiSourcePayload }) {
  const search = record(data.analytics.searchVolume);
  const priceDistribution = record(data.analytics.priceDistribution);
  const shipping = record(data.analytics.shippingInfo);
  const sellers = record(data.analytics.sellerStats);
  const velocity = record(data.analytics.newProductVelocity);
  const related = Array.isArray(data.analytics.relatedKeywords)
    ? data.analytics.relatedKeywords.filter((value): value is string => typeof value === "string")
    : [];
  const metrics = [
    ["전체 검색결과", searchCount(search?.["전체_검색결과"])],
    ["쇼핑 검색결과", searchCount(search?.["쇼핑_검색결과"])],
    ["가격 중위값", numeric(priceDistribution?.["중위값"]), "KRW"],
    ["무료배송", numeric(shipping?.["무료배송_비율"]), "%"],
    ["판매자 수", numeric(sellers?.["총_셀러수"])],
    ["일평균 신상품", numeric(velocity?.["일평균_신상품"])],
  ] as const;
  if (!metrics.some((metric) => metric[1] != null) && !related.length) return null;
  return (
    <section className="rounded-xl bg-neutral-50 p-3 dark:bg-neutral-950/40">
      <h3 className="text-xs font-semibold">수요·경쟁 요약</h3>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {metrics.map(([label, value, unit]) => (
          <div key={label} className="rounded-lg bg-white px-2.5 py-2 dark:bg-neutral-900">
            <p className="text-[10px] text-neutral-400">{label}</p>
            <p className="mt-0.5 text-sm font-semibold tabular-nums">
              {value == null
                ? "—"
                : unit === "KRW"
                  ? price(value, "KRW")
                  : `${value.toLocaleString("ko-KR")}${unit ?? ""}`}
            </p>
          </div>
        ))}
      </div>
      {related.length > 0 && (
        <p className="mt-2 text-[11px] text-neutral-500">연관 검색어 · {related.join(" · ")}</p>
      )}
      <details className="mt-2 text-[11px] text-neutral-500">
        <summary className="cursor-pointer select-none font-medium">추가 통계 9종 원문 보기</summary>
        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white p-3 font-mono text-[10px] leading-relaxed dark:bg-neutral-900">
          {JSON.stringify(data.analytics, null, 2)}
        </pre>
      </details>
    </section>
  );
}

export default function MultiSourceSourcing({ keyword, onAnalyze }: { keyword: string; onAnalyze?: (item: SourceItem) => void }) {
  const [data, setData] = useState<MultiSourcePayload | null>(null);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState<"quick" | "full" | null>(null);
  const [overseasKeyword, setOverseasKeyword] = useState("");
  const [showExcluded, setShowExcluded] = useState(false);

  const excluded = useMemo(
    () => data?.items.filter((item) => item.matchStatus === "excluded") ?? [],
    [data],
  );

  const collectedMode: "quick" | "full" = data?.mode === "full" ? "full" : "quick";

  async function collect(mode: "quick" | "full", refresh = false) {
    setLoading(mode);
    setReason("");
    try {
      const response = await fetch("/api/multi-source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword, overseasKeyword, mode, refresh }),
      });
      const payload = (await response.json()) as ApiResult;
      if (!payload.ok || !("items" in payload)) {
        throw new Error("reason" in payload ? payload.reason : `조회 실패 (${response.status})`);
      }
      setData(payload);
      if (!overseasKeyword && payload.overseasKeyword !== keyword) {
        setOverseasKeyword(payload.overseasKeyword);
      }
    } catch (error) {
      setReason(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(null);
    }
  }

  return (
    <section className="border-y border-neutral-200 bg-white py-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">다중 소스 가격 탐색</h2>
          <p className="mt-0.5 text-xs text-neutral-500">
            판매가와 매입가를 분리하고 통화·배송비·MOQ를 원문 기준으로 표시합니다.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={loading !== null}
            onClick={() => void collect("quick")}
            className="min-h-11 border-b-2 border-neutral-900 px-2 py-2 text-xs font-semibold text-neutral-900 hover:bg-neutral-50 disabled:opacity-50 dark:border-white dark:text-white dark:hover:bg-neutral-800"
          >
            {loading === "quick" ? "빠른 조회 중…" : "빠른 조회"}
          </button>
          <button
            type="button"
            disabled={loading !== null}
            onClick={() => void collect("full")}
            className="min-h-11 border-b border-neutral-300 px-2 py-2 text-xs font-medium hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50 dark:border-neutral-700"
          >
            {loading === "full" ? "전체 소스 조회 중…" : "전체 6개 소스"}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-y border-neutral-200 px-1 py-2 dark:border-neutral-800">
        <label htmlFor="overseas-keyword" className="text-[11px] font-medium text-neutral-500">
          해외 검색어
        </label>
        <input
          id="overseas-keyword"
          value={overseasKeyword}
          onChange={(event) => setOverseasKeyword(event.target.value)}
          placeholder="비워두면 로컬 AI가 영어 상품명으로 변환"
          className="min-h-9 min-w-48 flex-1 border-b border-neutral-300 bg-transparent px-1 text-xs outline-none placeholder:text-neutral-400 focus:border-[var(--accent)] dark:border-neutral-700"
        />
        <span className="text-[10px] text-neutral-400">
          빠른 조회: 네이버+도매꾹 · 전체: 쿠팡+1688+Temu+AliExpress와 추가 통계
        </span>
      </div>

      {loading && (
        <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300">
          <span className="mr-2 inline-block size-2 animate-pulse rounded-full bg-blue-500" />
          {loading === "quick"
            ? "가벼운 HTTP/API 소스를 조회하고 있습니다."
            : "브라우저 소스를 하나씩 처리하고 있습니다. 보통 1~3분 걸리며 Chrome은 동시에 하나만 실행합니다."}
        </div>
      )}
      {reason && (
        <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          {reason}
        </div>
      )}

      {!data && !loading && !reason && (
        <div className="mt-4 border-y border-dashed border-neutral-300 px-4 py-8 text-center dark:border-neutral-700">
          <p className="text-sm">먼저 빠른 조회로 국내 판매가와 도매꾹 매입가를 확인하십시오.</p>
          <p className="mt-1 text-xs text-neutral-500">
            해외 후보까지 필요할 때만 전체 조회를 실행해 PC 부하와 차단 위험을 줄입니다.
          </p>
        </div>
      )}

      {data && (
        <div className="mt-4 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
            <span>
              {new Date(data.collectedAt).toLocaleString("ko-KR")} 수집 · {data.cached ? "저장 결과" : "새 조회"}
              {data.overseasKeyword !== data.keyword ? ` · 해외 검색어 “${data.overseasKeyword}”` : ""}
            </span>
            <button
              type="button"
              disabled={loading !== null}
              onClick={() => void collect(collectedMode, true)}
              className="underline underline-offset-2 disabled:opacity-50"
            >
              캐시 무시하고 다시 조회
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {data.attempts.map((attempt, index) => (
              <SourceStatus key={`${attempt.platform}-${index}`} attempt={attempt} />
            ))}
          </div>

          <SourceGroup
            title="국내 판매가"
            note="네이버쇼핑·쿠팡 가격만 비교합니다. 공급가와 평균내지 않습니다."
            platforms={SELLING_PLATFORMS}
            data={data}
            keyword={keyword}
            onAnalyze={onAnalyze}
          />
          <SourceGroup
            title="국내 공급 후보"
            note="도매꾹 사입 후보입니다. 구체 SKU를 고른 뒤 국내 판매가와 상품별 손익을 계산합니다."
            platforms={DOMESTIC_SUPPLY_PLATFORMS}
            data={data}
            keyword={keyword}
            onAnalyze={onAnalyze}
          />
          <SourceGroup
            title="해외 신규상품 후보"
            note="좋은 키워드로 1688·Temu·AliExpress에서 새로 팔 만한 상품을 찾습니다. 국내 상품과 동일 SKU일 필요가 없습니다. 상품을 누르면 수입원가와 국내 키워드 시장 가격대로 신규등록 사업성을 계산합니다."
            platforms={OVERSEAS_DISCOVERY_PLATFORMS}
            data={data}
            keyword={keyword}
            onAnalyze={onAnalyze}
          />

          <Analytics data={data} />

          {excluded.length > 0 && (
            <section>
              <button
                type="button"
                onClick={() => setShowExcluded((value) => !value)}
                className="text-xs text-neutral-500 underline underline-offset-2"
              >
                다른 상품으로 판정한 {excluded.length}건 {showExcluded ? "접기" : "확인"}
              </button>
              {showExcluded && <div className="mt-2"><ItemTable items={excluded} keyword={keyword} onAnalyze={onAnalyze} /></div>}
            </section>
          )}

          {data.fx && (
            <p className="text-[10px] text-neutral-400">
              참고 환율: USD {data.fx.krwPerUsd?.toFixed(2) ?? "—"}원 · CNY{" "}
              {data.fx.krwPerCny?.toFixed(2) ?? "—"}원 · 기준 {data.fx.updatedAt ?? "미상"}. 해외 가격은
              원문 통화가 기준이며 환산가를 통계에 섞지 않습니다.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
