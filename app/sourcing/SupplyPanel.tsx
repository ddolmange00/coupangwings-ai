"use client";

import { useSupply } from "./supplyClient";
import Link from "next/link";
import { wholesaleRegistrationHref } from "@/lib/sourcingLinks";

interface MarginData {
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

interface Row {
  item: {
    no: string;
    title: string;
    price: number;
    unitQty: number;
    shippingFee: number;
    shippingBearer: string;
    url: string;
    thumb: string;
  };
  detail: {
    priceDome: number;
    priceSupply: number;
    /** 수량별 계단가 — 사입은 많이 살수록 싸진다. 비어 있으면 단일가 */
    priceDomeTiers?: { qty: number; price: number }[];
    /** 손익분기 판매가 — 판매가를 몰라도 항상 계산된다 */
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
  } | null;
  consign: MarginData | null;
  purchase: MarginData | null;
  error: string | null;
  /** 이 후보가 키워드의 시장 대역과 같은 급인지 — 걸러내지 않고 라벨로 말한다 */
  band: BandFit | null;
  /** 가격 급 배정. null = 세그먼트 미적재이거나 어느 급에도 안 들어감 */
  segment: SegFit | null;
  /** 상품단위 매칭 결과(dome_no 기준). null = 아직 대조 안 함 */
  match: {
    market_name: string | null;
    market_price: number | null;
    verdict: string;
    similarity: number | null;
    verdict_note: string | null;
    matched_date: string;
  } | null;
}

type BandFit =
  | { fit: "in" | "low" | "below"; label: string; detail: string }
  | { fit: "unknown"; label: null; detail: string };

interface SegFit {
  seg: number;
  label: string;
  median: number;
  low: number;
  high: number;
  far: boolean;
  detail: string;
}

interface SegSummary {
  seg: number;
  label: string;
  median: number;
  candidates: number;
  bestTitle: string;
  breakEven: number;
  margin: number;
}

interface Payload {
  keyword: string;
  supplyCount: number;
  segments: { seg: number; label: string | null; low: number; high: number; median: number; n: number }[];
  segmentsReason: string | null;
  segmentSummary: SegSummary[];
  /** 서버가 실제로 적용한 정렬 — 라벨을 하드코딩하지 않는다 */
  sort?: string;
  marketBand: { median: number; p25: number; p75: number; low: number; high: number } | null;
  results: Row[];
  notes: Record<string, string>;
}

const GRADE_STYLE = {
  good: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-400",
  thin: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-400",
  loss: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-400",
} as const;
const GRADE_LABEL = { good: "양호", thin: "박함", loss: "적자" } as const;

function MarginBlock({
  label,
  sub,
  m,
  best,
}: {
  label: string;
  sub: string;
  m: MarginData | null;
  best: boolean;
}) {
  if (!m)
    return (
      <div className="rounded-md border border-dashed border-neutral-300 p-2 text-[11px] text-neutral-400 dark:border-neutral-700">
        {label} — 계산 불가
      </div>
    );
  return (
    <div
      className={`rounded-md border p-2 ${
        best
          ? "border-neutral-900 dark:border-white"
          : "border-neutral-200 dark:border-neutral-700"
      }`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-semibold">
          {label}
          {best && <span className="ml-1 text-emerald-600 dark:text-emerald-400">▲유리</span>}
        </span>
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${GRADE_STYLE[m.grade]}`}>
          {GRADE_LABEL[m.grade]} {(m.marginRate * 100).toFixed(1)}%
        </span>
      </div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className="text-base font-bold tabular-nums">
          {m.margin.toLocaleString()}원
        </span>
        <span className="text-[11px] text-neutral-500">개당</span>
      </div>
      <div className="mt-0.5 text-[11px] text-neutral-500">
        매입 {m.costPrice.toLocaleString()} · 수수료 {m.totalFee.toLocaleString()} ·{" "}
        {sub}
      </div>
    </div>
  );
}

export default function SupplyDetailPanel({ keyword }: { keyword: string }) {
  // 🔴 요약 블록·결론과 **같은 조회 결과**를 쓴다(중복 호출 방지 + 화면 일관성)
  const { data, error: err, loading } = useSupply(keyword);

  if (loading) return <p className="py-3 text-xs text-neutral-500">도매꾹 조회 중…</p>;
  if (err)
    return (
      <p className="my-2 rounded-md bg-red-50 px-2 py-1.5 font-mono text-xs text-red-700 dark:bg-red-950/40 dark:text-red-400">
        {err}
      </p>
    );
  if (!data) return null;

  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-xs">
        <span className="font-semibold">
          도매매 공급 {data.supplyCount.toLocaleString()}건
        </span>
        {/* 🔴 라벨을 하드코딩하지 않는다 — 실제 적용된 정렬을 그대로 말한다 */}
        <span className="text-neutral-500">
          {data.sort ?? "도매꾹 관련도순"} · 상위 {data.results.length}건
        </span>
        {data.marketBand && (
          <span className="text-neutral-400">
            시장 대역 {data.marketBand.low.toLocaleString()}~
            {data.marketBand.high.toLocaleString()}원
          </span>
        )}
      </div>

      {/* ── 급별 수익 요약 ─────────────────────────────────────
          "이 급에서 팔면 얼마" — 대표님이 말한 '상품 수익'을 급 단위로 낸다. */}
      {data.segmentSummary?.length > 0 && (
        <div className="mb-2 space-y-1 rounded-md border border-neutral-200 p-2 dark:border-neutral-700">
          <div className="text-[11px] font-semibold text-neutral-600 dark:text-neutral-300">
            급별 수익 <span className="font-normal text-neutral-400">[계산]</span>
          </div>
          {data.segmentSummary.map((g) => (
            <div key={g.seg} className="flex flex-wrap items-baseline gap-x-2 text-[11px]">
              <span className="font-medium">{g.label}</span>
              <span className="text-neutral-500">
                중앙 {g.median.toLocaleString()}원 − 최저 원가구성 {g.breakEven.toLocaleString()}원 =
              </span>
              <span
                className={
                  g.margin > 0
                    ? "font-semibold text-emerald-600 dark:text-emerald-400"
                    : "font-semibold text-rose-600 dark:text-rose-400"
                }
              >
                {g.margin > 0 ? "+" : ""}
                {g.margin.toLocaleString()}원/개
              </span>
              <span className="text-neutral-400">후보 {g.candidates}건</span>
            </div>
          ))}
          <p className="text-[10px] leading-snug text-neutral-400">
            그 가격에 팔린다는 보장이 아니라, 팔린다면의 산수입니다.
          </p>
        </div>
      )}

      <div className="space-y-2">
        {data.results.map((r) => {
          const cM = r.consign?.margin ?? -Infinity;
          const pM = r.purchase?.margin ?? -Infinity;
          // 등록기로 넘길 판매가 = **소싱이 실제로 마진 계산에 쓴 값**(도매꾹 최소 재판매가).
          // 없으면 파라미터를 빼고 넘긴다 — 없는 판매가를 지어내지 않는다(data.notes 참조).
          const assumedSell = r.consign?.sellPrice ?? r.purchase?.sellPrice ?? 0;
          const newProductHref = wholesaleRegistrationHref({
            no: r.item.no,
            market: "supply",
            sellPrice: assumedSell,
            keyword,
            sourceTitle: r.item.title,
            sourceUrl: r.item.url,
            sourceImage: r.item.thumb,
          });
          return (
            <div
              key={r.item.no}
              className="rounded-md border border-neutral-200 p-2.5 dark:border-neutral-700"
            >
              <div className="flex items-start justify-between gap-3">
                <a
                  href={r.item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 text-xs font-medium hover:underline"
                >
                  {r.item.title}
                </a>
                <div className="flex shrink-0 items-center gap-2">
                  {r.detail && r.detail.resaleMinimum > 0 && (
                    <span className="text-[11px] text-neutral-500">
                      최소판매 {r.detail.resaleMinimum.toLocaleString()}원
                    </span>
                  )}
                  {/* 상품 상세 — 소싱의 종착점으로 보낸다 */}
                  <Link
                    href={`/sourcing/item/supply/${encodeURIComponent(r.item.no)}`}
                    className="rounded-md border border-neutral-300 px-2 py-1 text-[11px] font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
                  >
                    상품 상세
                  </Link>
                  {/* 등록을 막지는 않는다 — 다만 급이 다르면 그 사실을 옆에 붙인다 */}
                  {r.band?.fit === "below" && (
                    <span
                      className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
                      title={r.band.detail}
                    >
                      위 시장가와 다른 급
                    </span>
                  )}
                  {/* 상품번호·판매가 가정값·키워드를 손으로 옮겨적지 않게 등록기로 바로 넘긴다 */}
                  <Link
                    href={newProductHref}
                    className="rounded-md bg-neutral-900 px-2 py-1 text-[11px] font-medium text-white transition hover:opacity-80 dark:bg-white dark:text-neutral-900"
                  >
                    이 상품 등록 →
                  </Link>
                </div>
              </div>

              {/* ── 급 판정 + 상품단위 매칭 ─────────────────────────────
                  🔴 걸러내지 않고 라벨로 말한다. 소모품도 팔 수는 있는 물건이지만
                     위에 뜬 시장가와 다른 급이면 그 사실을 화면이 밝혀야 한다. */}
              {r.segment ? (
                <p className="mt-1.5 rounded bg-blue-50 px-2 py-1 text-[11px] leading-snug text-blue-900 dark:bg-blue-950/30 dark:text-blue-300">
                  <strong>{r.segment.label}</strong> 급 — 중앙{" "}
                  {r.segment.median.toLocaleString()}원 · 이 급 범위{" "}
                  {r.segment.low.toLocaleString()}~{r.segment.high.toLocaleString()}원
                  {r.segment.far && (
                    <span className="block text-neutral-500 dark:text-neutral-400">
                      이 급 중앙값과 차이가 커서 급별 수익 계산에서는 제외했습니다
                    </span>
                  )}
                </p>
              ) : (
                r.band && (
                <p
                  className={`mt-1.5 rounded px-2 py-1 text-[11px] leading-snug ${
                    r.band.fit === "below"
                      ? "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-400"
                      : r.band.fit === "low"
                        ? "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                        : r.band.fit === "in"
                          ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-400"
                          : "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400"
                  }`}
                >
                  {r.band.label && <strong>{r.band.label}</strong>}
                  {r.band.label ? " — " : ""}
                  {r.band.detail}
                </p>
                )
              )}

              {r.match ? (
                <p className="mt-1 text-[11px] leading-snug text-neutral-600 dark:text-neutral-400">
                  {r.match.verdict === "matched" ? (
                    <>
                      이 상품의 시장 매칭:{" "}
                      <strong>{r.match.market_name ?? "이름 없음"}</strong>
                      {r.match.market_price != null &&
                        ` ${r.match.market_price.toLocaleString()}원`}
                      {r.match.similarity != null &&
                        ` (유사도 ${(r.match.similarity * 100).toFixed(0)}%)`}
                    </>
                  ) : (
                    <>
                      매칭 실패 — {r.match.verdict_note ?? r.match.verdict}
                    </>
                  )}
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-neutral-400">
                  상품단위 대조 안 됨 — 다음 수집 대상
                </p>
              )}

              {r.consign || r.purchase ? (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <MarginBlock
                    label="위탁 (도매매)"
                    sub="재고 부담 없음"
                    m={r.consign}
                    best={cM > pM}
                  />
                  <MarginBlock
                    label="사입 (도매꾹)"
                    sub={
                      r.detail
                        ? `최소 ${r.detail.domeMoq}개 · 초기 ${r.detail.initialCapital.toLocaleString()}원`
                        : ""
                    }
                    m={r.purchase}
                    best={pM > cM}
                  />
                </div>
              ) : r.error ? (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{r.error}</p>
              ) : (
                /* 판매가를 몰라도 손익분기가는 나온다 — 빈칸으로 두지 않는다 */
                <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-md bg-neutral-50 px-2.5 py-2 dark:bg-neutral-800/50">
                  <span className="text-[11px] text-neutral-500">최소 판매가</span>
                  <span className="text-base font-semibold tabular-nums">
                    {r.detail?.breakEvenSupply.toLocaleString()}원
                  </span>
                  <span className="text-[11px] text-neutral-500">위탁 기준</span>
                  {r.detail?.breakEvenDome != null &&
                    r.detail.breakEvenDome < r.detail.breakEvenSupply && (
                      <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                        사입하면 {r.detail.breakEvenDome.toLocaleString()}원까지 내려감
                      </span>
                    )}
                </div>
              )}

              {r.detail && (
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 border-t border-neutral-100 pt-1.5 text-[11px] text-neutral-500 dark:border-neutral-800">
                  <span>재고 {r.detail.inventory.toLocaleString()}</span>
                  <span>
                    배송{" "}
                    {r.item.shippingBearer === "P" ? (
                      <b className="text-red-600 dark:text-red-400">
                        선불 {r.item.shippingFee.toLocaleString()}원
                      </b>
                    ) : (
                      "착불"
                    )}
                  </span>
                  {r.detail.costSaving > 0 && (
                    <span className="text-emerald-600 dark:text-emerald-400">
                      사입 시 개당 {r.detail.costSaving.toLocaleString()}원 저렴
                    </span>
                  )}
                  {/* 계단가는 사입 판단의 핵심 — 마진은 최소수량 구간(가장 비싼 쪽)으로 잡았다 */}
                  {(r.detail.priceDomeTiers?.length ?? 0) > 1 && (
                    <span className="text-neutral-600 dark:text-neutral-400">
                      계단가{" "}
                      {r.detail
                        .priceDomeTiers!.map((t) => `${t.qty}개+ ${t.price.toLocaleString()}원`)
                        .join(" · ")}
                    </span>
                  )}
                  <span>{r.detail.country}</span>
                  <span>{r.detail.hasSafetyCert ? "KC 있음" : "KC 없음"}</span>
                  <span className={r.detail.modelUsable ? "" : "text-amber-600 dark:text-amber-500"}>
                    모델 {r.detail.modelUsable ? r.detail.model : "❌ 없음 (GTIN 막힘)"}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ul className="mt-2 space-y-0.5 text-[11px] text-neutral-500">
        {Object.values(data.notes).map((n) => (
          <li key={n}>· {n}</li>
        ))}
      </ul>
    </div>
  );
}
