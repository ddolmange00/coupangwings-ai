"use client";

import { useEffect, useState } from "react";

interface GlobalItem {
  name: string;
  priceValue: number | null;
  currency: string | null;
  url: string | null;
  site: string | null;
  shippingNote: string | null;
  moq: string | null;
  /** 환산 원화 [계산] */
  krw: number | null;
  rate: number | null;
  /** 매입원가 = CIF + 관세 (부가세 제외) */
  landedKrw: number | null;
  /** 통관 선납 부가세 — 원가 아님(매입세액 공제) */
  vatPrepay: number | null;
  dutyRate: number | null;
  dutyLabel: string | null;
  shippingMissing: boolean;
  landedReason: string | null;
}

interface Payload {
  ok: boolean;
  items?: GlobalItem[];
  reason?: string;
  cached?: boolean;
  query?: string;
  translated?: boolean;
  translateNote?: string | null;
  fx?: { updatedAt: string | null; krwPerUsd: number | null } | null;
  fxReason?: string | null;
  importRatesReady?: boolean;
}

const won = (n: number) => n.toLocaleString("ko-KR");

/** "8/3" — 환율 기준일을 짧게 */
function fxDay(updatedAt: string | null | undefined): string {
  if (!updatedAt) return "기준일 미상";
  const d = new Date(updatedAt);
  return Number.isNaN(d.getTime()) ? "기준일 미상" : `${d.getMonth() + 1}/${d.getDate()}`;
}

/** site 필드가 비면 URL 도메인에서 뽑는다 — 뱃지가 "—" 로 비지 않게 */
function siteLabel(it: { site: string | null; url: string | null }): string {
  const raw = (it.site ?? "") || (it.url ?? "");
  const s = raw.toLowerCase();
  if (s.includes("aliexpress")) return "AliExpress";
  if (s.includes("temu")) return "Temu";
  if (s.includes("1688")) return "1688";
  if (s.includes("alibaba")) return "Alibaba";
  return it.site ?? "해외";
}

const SITE_STYLE: Record<string, string> = {
  AliExpress: "bg-orange-100 text-orange-800 dark:bg-orange-950/50 dark:text-orange-400",
  Temu: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-400",
  "1688": "bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-400",
  Alibaba: "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
};

/**
 * 해외 소싱 후보 [참고].
 *
 * 🔴 마진 축이 아니다. 통화가 섞여 있고 배송비·관세가 빠져 있어 **원가로 쓸 수 없다.**
 *    환산하지 않고 원문 통화 그대로 보여준다(환율·관세 추정 = 거짓 원가).
 * 🔴 배송 2~4주는 쿠팡 정시출고 점수와 정면으로 충돌한다 — 캐비앳을 항상 함께 띄운다.
 */
export default function GlobalSourcing({
  keyword,
  name,
}: {
  keyword: string;
  /** 있으면 상품명 기준으로 검색한다(상품 상세) */
  name?: string;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetch(
      name
        ? `/api/global-sourcing?name=${encodeURIComponent(name)}`
        : `/api/global-sourcing?keyword=${encodeURIComponent(keyword)}`,
    )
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
  }, [keyword, name]);

  return (
    <div className="space-y-2">
      {/* 캐비앳은 결과가 있든 없든 항상 보인다 — 이 채널의 성격 자체가 경고다 */}
      <div className="space-y-1 rounded-md bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:bg-amber-950/30 dark:text-amber-400">
        <p>배송 2~4주 — 쿠팡 정시출고 점수와 충돌(SOURCING §2.3.1) · GTIN·KC 별도 확인 필요</p>
        {/* 🔴 판매 목적 수입의 법적 조건 — RESEARCH §3.5 원문 대조 */}
        <p>
          <strong>판매 목적은 150달러 미만도 면세가 아닙니다</strong>(관세법 시행규칙 §45②1 —
          소액면세는 자가사용 요건 결합) · 소액 <strong>분할주문은 합산과세·추징 대상</strong>
          (수입통관 사무처리 고시 §68) · <strong>사업자는 전자상거래 간이통관에서 배제</strong>
          (전자상거래물품 특별통관 고시 §3)
        </p>
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-xs text-neutral-500">
          <span className="size-2 animate-pulse rounded-full bg-blue-500" />
          해외 채널 조회 중…
        </p>
      ) : !data?.ok ? (
        <div className="rounded-md border border-neutral-200 p-3 dark:border-neutral-700">
          <p className="text-xs text-neutral-600 dark:text-neutral-400">{data?.reason}</p>
          <p className="mt-1 text-[11px] text-neutral-400">
            키를 <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">.env</code> 의{" "}
            <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">EXA_API_KEY</code> 에
            넣으면 이 블록이 채워집니다.
          </p>
        </div>
      ) : data.items && data.items.length > 0 ? (
        <>
          {/* 검색에 실제로 쓴 쿼리 — 번역 여부를 숨기지 않는다 */}
          <p className="text-[11px] text-neutral-400">
            검색어 &ldquo;{data.query}&rdquo;
            {data.translated ? " (한국어→영어 번역)" : ""}
            {data.cached ? " · 오늘 조회분" : ""}
            {data.fx?.krwPerUsd
              ? ` · 환율 $1 = ${won(Math.round(data.fx.krwPerUsd))}원 (${fxDay(data.fx.updatedAt)})`
              : ""}
          </p>
          {data.translateNote && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">{data.translateNote}</p>
          )}
          {data.fxReason && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              환산 불가 — {data.fxReason}
            </p>
          )}

          <ul className="space-y-2">
            {data.items.map((it, i) => (
              <li
                key={it.url ?? `${it.name}-${i}`}
                className="rounded-md border border-neutral-200 p-2 dark:border-neutral-700"
              >
                <div className="flex items-start gap-2">
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      SITE_STYLE[siteLabel(it)] ??
                      "bg-neutral-200 text-neutral-700 dark:bg-neutral-800"
                    }`}
                  >
                    {siteLabel(it)}
                  </span>
                  {it.url ? (
                    <a
                      href={it.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-w-0 flex-1 text-xs hover:underline"
                      title={it.name}
                    >
                      {it.name}
                    </a>
                  ) : (
                    <span className="min-w-0 flex-1 text-xs">{it.name}</span>
                  )}
                </div>

                <div className="mt-1 flex flex-wrap items-baseline gap-x-2 pl-[52px] text-[11px]">
                  {/* 현지가는 원문 통화 그대로 */}
                  {it.priceValue != null ? (
                    <span className="font-semibold tabular-nums">
                      {it.currency ?? ""} {it.priceValue.toLocaleString()}
                    </span>
                  ) : (
                    <span className="text-neutral-400">가격 미표기</span>
                  )}

                  {/* 환산가 → 관세 포함 원가 → 부가세 선납, 근거를 그대로 붙인다 */}
                  {it.krw != null && it.rate != null && (
                    <span className="text-neutral-600 dark:text-neutral-400">
                      ≈ ₩{won(it.krw)} (상품가)
                      <span className="ml-1 text-neutral-400">
                        [환율 {it.rate.toFixed(1)} · {fxDay(data.fx?.updatedAt)} 참고환율(관세청
                        과세환율 아님)]
                      </span>
                    </span>
                  )}
                  {it.moq && <span className="text-neutral-400">MOQ {it.moq}</span>}
                </div>

                {/* 🔴 매입원가와 부가세 선납을 분리 표시 — 부가세는 공제받으므로 원가가 아니다 */}
                {it.krw != null && (
                  <p className="mt-0.5 pl-[52px] text-[11px] leading-relaxed text-neutral-500">
                    {it.landedKrw != null ? (
                      <>
                        매입원가 <strong>₩{won(it.landedKrw)}</strong>
                        <span className="text-neutral-400">
                          {" "}
                          (관세 {((it.dutyRate ?? 0) * 100).toFixed(0)}% 포함 · {it.dutyLabel})
                        </span>
                        {it.vatPrepay != null && (
                          <>
                            {" + "}부가세 선납 ₩{won(it.vatPrepay)}
                            <span className="text-neutral-400"> (매입세액 공제로 회수)</span>
                          </>
                        )}
                        {it.shippingMissing && (
                          <span className="block text-amber-700 dark:text-amber-400">
                            배송비 미입력 — 실주문 실측 필요 (알리·테무 배송비 미공표)
                          </span>
                        )}
                      </>
                    ) : (
                      <>{it.landedReason}</>
                    )}
                  </p>
                )}
                {it.shippingNote && (
                  <p className="mt-0.5 pl-[52px] text-[11px] text-neutral-400">
                    배송: {it.shippingNote}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-xs text-neutral-500">
          해외 채널에서 이 키워드로 찾은 상품이 없습니다.
        </p>
      )}
    </div>
  );
}
