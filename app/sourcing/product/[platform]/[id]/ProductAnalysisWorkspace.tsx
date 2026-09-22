/* eslint-disable @next/next/no-img-element */
"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { calcMargin, type MarginResult } from "@/lib/margin";
import { PRODUCT_MARGIN_POLICY, minMarginRateFor } from "@/lib/sourcingPolicy";
import { SOURCE_LABEL, type MultiSourcePayload, type SourceItem } from "@/lib/multiSource";
import { productSimilarity } from "@/lib/productMatch";
import type { SupplyMatchRow, SupplyMatchVerdict } from "@/lib/supplyMatchInterpretation";
import {
  domesticRegistrationHref,
  retrievalChannelLabel,
  targetRegistrationHref,
} from "@/lib/sourcingLinks";

type Loadable<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; reason: string };

interface MarginView extends MarginResult {
  grade: "good" | "thin" | "loss";
}

interface DomesticResult {
  item: {
    no: string;
    title: string;
    seller: string;
    price: number;
    unitQty: number;
    shippingFee: number;
    shippingBearer: string;
    url: string;
    thumb: string;
  };
  detail: null | {
    priceDome: number;
    priceSupply: number;
    domeMoq: number;
    initialCapital: number;
    breakEvenSupply: number;
    breakEvenDome: number | null;
    countryName: string;
    manufacturer: string;
    optionCount: number;
  };
  consign: MarginView | null;
  purchase: MarginView | null;
  error: string | null;
}

interface DomesticPayload {
  keyword: string;
  queryUsed: string;
  queryAttempts?: string[];
  queryFailures?: { query: string; reason: string }[];
  supplyCount: number;
  sort: string;
  results: DomesticResult[];
  notes: { sellPriceSource: string; feeModel: string; returnRate: string; purchaseRisk: string };
}

interface GlobalItem {
  name: string;
  priceValue: number | null;
  currency: string | null;
  url: string | null;
  site: string | null;
  shippingNote: string | null;
  moq: string | null;
  krw: number | null;
  landedKrw: number | null;
  vatPrepay: number | null;
  dutyRate: number | null;
  dutyLabel: string | null;
  shippingMissing: boolean;
  landedReason: string | null;
}

interface GlobalPayload {
  ok: true;
  keyword: string;
  query: string;
  translated: boolean;
  translateNote: string | null;
  items: GlobalItem[];
  fx: { updatedAt: string | null; krwPerUsd: number | null } | null;
  fxReason: string | null;
  importRatesReady: boolean;
  cached: boolean;
}

interface MatchState {
  status: "loading" | "ready" | "error";
  rows: Record<string, SupplyMatchRow>;
  provider?: string;
  model?: string;
  reason?: string;
}

const won = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? `${Math.round(value).toLocaleString("ko-KR")}원` : "미확인";
const pct = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "미확인";

function siteLabel(item: GlobalItem): string {
  const raw = item.site || item.url || "";
  if (/1688/i.test(raw)) return "1688";
  if (/alibaba/i.test(raw)) return "Alibaba";
  if (/aliexpress/i.test(raw)) return "AliExpress";
  if (/temu/i.test(raw)) return "Temu";
  try {
    return new URL(raw).hostname.replace(/^www\./, "") || "해외 공급처";
  } catch {
    return "해외 공급처";
  }
}

function fallbackMatch(target: string, id: string, candidate: string): SupplyMatchRow {
  const similarity = productSimilarity(target, candidate);
  const verdict: SupplyMatchVerdict = similarity >= 0.85 ? "exact" : similarity >= 0.5 ? "similar" : "different";
  return {
    id,
    verdict,
    confidence: Math.round(similarity * 100),
    reason: verdict === "exact"
      ? "상품명 핵심 표현이 강하게 일치합니다"
      : verdict === "similar"
        ? "유사 상품이나 규격·구성 확인이 필요합니다"
        : "상품명 기준 동일 상품 근거가 부족합니다",
    missingSpecs: verdict === "similar" ? ["규격", "구성"] : [],
  };
}

function MatchBadge({ row, llmReady }: { row: SupplyMatchRow; llmReady: boolean }) {
  const label = row.verdict === "exact" ? "동일 가능" : row.verdict === "similar" ? "유사 후보" : "비교 제외";
  const tone = row.verdict === "exact"
    ? "text-[var(--status-success)]"
    : row.verdict === "similar"
      ? "text-[var(--status-warning)]"
      : "text-[var(--text-secondary)]";
  return (
    <span title={`${row.reason}${row.missingSpecs.length ? ` · 확인: ${row.missingSpecs.join(", ")}` : ""}`} className={`font-medium ${tone}`}>
      {label} · {row.confidence}%{llmReady ? "" : "*"}
    </span>
  );
}

/** 최소마진은 판매 방식별(위탁 10% · 사입·해외 15%). 초록은 최소선보다 한 단계 위 — 위탁은 우선검토 15%, 사입·해외는 강한 수익 20%. */
function MarginCells({ margin, verdict, minRate }: { margin: MarginResult | null; verdict: SupplyMatchVerdict; minRate: number }) {
  if (!margin) return <td colSpan={3} className="px-3 py-3 text-center text-[var(--text-secondary)]">계산 불가</td>;
  const goodRate = minRate >= PRODUCT_MARGIN_POLICY.priority ? PRODUCT_MARGIN_POLICY.strong : PRODUCT_MARGIN_POLICY.priority;
  const tone = verdict === "different"
    ? "text-[var(--text-secondary)]"
    : margin.marginRate >= goodRate
      ? "text-[var(--status-success)]"
      : margin.marginRate >= minRate
        ? "text-[var(--status-warning)]"
        : "text-[var(--status-error)]";
  const evidenceLabel = verdict === "exact" ? "동일 가능 기준" : verdict === "similar" ? "조건부 계산" : "타상품 단순 산술";
  return (
    <>
      <td className={`px-3 py-3 text-right font-semibold tabular-nums ${tone}`}>
        {won(margin.margin)}
        <span className="mt-1 block text-xs font-normal text-[var(--text-secondary)]">{evidenceLabel}</span>
      </td>
      <td className={`px-3 py-3 text-right font-semibold tabular-nums ${tone}`}>{pct(margin.marginRate)}</td>
      <td className="px-3 py-3 text-right tabular-nums">{won(margin.breakEvenPrice)}</td>
    </>
  );
}

export default function ProductAnalysisWorkspace({
  keyword,
  snapshot,
}: {
  keyword: string;
  snapshot: { item: SourceItem; firstSeen: string; lastSeen: string };
}) {
  const { item } = snapshot;
  const [domestic, setDomestic] = useState<Loadable<DomesticPayload>>({ status: "loading" });
  const [global, setGlobal] = useState<Loadable<GlobalPayload>>({ status: "loading" });
  const [live, setLive] = useState<Loadable<MultiSourcePayload> | null>(null);
  const [matches, setMatches] = useState<MatchState>({ status: "loading", rows: {} });

  useEffect(() => {
    const controller = new AbortController();
    setDomestic({ status: "loading" });
    setGlobal({ status: "loading" });
    void fetch(`/api/supply?keyword=${encodeURIComponent(item.title)}&contextKeyword=${encodeURIComponent(keyword)}&sellPrice=${Math.round(item.priceMin)}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = (await response.json()) as DomesticPayload & { error?: string };
        if (!response.ok || payload.error) throw new Error(payload.error ?? `국내 공급 조회 실패 (${response.status})`);
        setDomestic({ status: "ready", data: payload });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setDomestic({ status: "error", reason: error instanceof Error ? error.message : String(error) });
      });
    void fetch(`/api/global-sourcing?name=${encodeURIComponent(item.title)}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = (await response.json()) as GlobalPayload | { ok: false; reason: string };
        if (!response.ok || !payload.ok) throw new Error("reason" in payload ? payload.reason : `해외 공급 조회 실패 (${response.status})`);
        setGlobal({ status: "ready", data: payload });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setGlobal({ status: "error", reason: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [item.id, item.priceMin, item.title, keyword]);

  const matchCandidates = useMemo(() => {
    const rows: { id: string; source: string; title: string }[] = [];
    if (domestic.status === "ready") {
      for (const row of domestic.data.results) rows.push({ id: `dome:${row.item.no}`, source: "도매매·도매꾹", title: row.item.title });
    }
    if (global.status === "ready") {
      global.data.items.slice(0, 12).forEach((row, index) => rows.push({ id: `global:${index}`, source: siteLabel(row), title: row.name }));
    }
    if (live?.status === "ready") {
      live.data.items
        .filter((row) => ["1688", "temu", "aliexpress"].includes(row.platform) && row.matchStatus !== "excluded")
        .slice(0, 12)
        .forEach((row) => rows.push({ id: `live:${row.platform}:${row.id}`, source: SOURCE_LABEL[row.platform], title: row.title }));
    }
    return rows.slice(0, 24);
  }, [domestic, global, live]);
  const matchKey = matchCandidates.map((row) => `${row.id}\u0000${row.title}`).join("\u0001");

  useEffect(() => {
    if (domestic.status === "loading" || global.status === "loading" || !matchCandidates.length) return;
    const controller = new AbortController();
    setMatches({ status: "loading", rows: {} });
    void fetch("/api/supply-match", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetTitle: item.title, candidates: matchCandidates }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json()) as { ok: boolean; rows?: SupplyMatchRow[]; provider?: string; model?: string; reason?: string };
        if (!response.ok || !payload.ok) throw new Error(payload.reason ?? `LLM 대조 실패 (${response.status})`);
        setMatches({
          status: "ready",
          rows: Object.fromEntries((payload.rows ?? []).map((row) => [row.id, row])),
          provider: payload.provider,
          model: payload.model,
        });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setMatches({ status: "error", rows: {}, reason: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [domestic.status, global.status, item.title, matchKey]);

  const matchFor = (id: string, title: string) => matches.rows[id] ?? fallbackMatch(item.title, id, title);
  const llmReady = matches.status === "ready";

  const globalRows = global.status === "ready"
    ? global.data.items.slice(0, 12).map((row, index) => {
        const match = matchFor(`global:${index}`, row.name);
        const margin = row.landedKrw
          ? calcMargin({ sellPrice: item.priceMin, costPrice: row.landedKrw, shippingFee: 0, shippingBearer: "C" })
          : null;
        return { row, index, match, margin };
      })
    : [];

  const recommendations = useMemo(() => {
    const candidates: {
      source: string;
      title: string;
      cost: number;
      margin: MarginResult;
      provisional: boolean;
      verdict: Exclude<SupplyMatchVerdict, "different">;
      registrationHref: string | null;
    }[] = [];
    if (domestic.status === "ready") {
      for (const row of domestic.data.results) {
        const match = matches.rows[`dome:${row.item.no}`] ?? fallbackMatch(item.title, `dome:${row.item.no}`, row.item.title);
        if (match.verdict === "different") continue;
        if (row.consign && row.detail?.priceSupply) candidates.push({
          source: "도매매 위탁",
          title: row.item.title,
          cost: row.detail.priceSupply,
          margin: row.consign,
          provisional: false,
          verdict: match.verdict,
          registrationHref: domesticRegistrationHref({
            no: row.item.no,
            market: "supply",
            sellPrice: item.priceMin,
            keyword,
            target: item,
            sourceTitle: row.item.title,
            sourceUrl: row.item.url,
            sourceImage: row.item.thumb,
            matchVerdict: match.verdict,
            confidence: match.confidence,
          }),
        });
        if (row.purchase && row.detail?.priceDome) candidates.push({
          source: "도매꾹 사입",
          title: row.item.title,
          cost: row.detail.priceDome,
          margin: row.purchase,
          provisional: false,
          verdict: match.verdict,
          registrationHref: domesticRegistrationHref({
            no: row.item.no,
            market: "dome",
            sellPrice: item.priceMin,
            keyword,
            target: item,
            sourceTitle: row.item.title,
            sourceUrl: row.item.url,
            sourceImage: row.item.thumb,
            matchVerdict: match.verdict,
            confidence: match.confidence,
          }),
        });
      }
    }
    for (const value of globalRows) {
      if (value.match.verdict !== "different" && value.margin && value.row.landedKrw) {
        candidates.push({
          source: siteLabel(value.row),
          title: value.row.name,
          cost: value.row.landedKrw,
          margin: value.margin,
          provisional: value.row.shippingMissing,
          verdict: value.match.verdict,
          registrationHref: null,
        });
      }
    }
    const ranked = (rows: typeof candidates) => [...rows].sort((a, b) => {
      const aq = a.verdict === "exact" ? 0 : 1;
      const bq = b.verdict === "exact" ? 0 : 1;
      return aq !== bq ? aq - bq : b.margin.margin - a.margin.margin;
    });
    return {
      best: ranked(candidates)[0] ?? null,
      registration: ranked(candidates.filter((candidate) => candidate.registrationHref))[0] ?? null,
    };
  }, [domestic, globalRows, item.priceMin, item.title, keyword, matches.rows]);
  const best = recommendations.best;
  const registrationCandidate = recommendations.registration;
  const registrationHref = registrationCandidate?.registrationHref ?? targetRegistrationHref(item, keyword);

  const runLive = async () => {
    setLive({ status: "loading" });
    try {
      const response = await fetch("/api/multi-source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: item.title, mode: "full", refresh: true }),
      });
      const payload = (await response.json()) as MultiSourcePayload | { ok: false; reason: string };
      if (!response.ok || !("items" in payload)) throw new Error("reason" in payload ? payload.reason : `실시간 크롤링 실패 (${response.status})`);
      setLive({ status: "ready", data: payload });
    } catch (error) {
      setLive({ status: "error", reason: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <div className="space-y-4">
      <nav aria-label="현재 위치" className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]">
        <Link href={`/sourcing/keywords?q=${encodeURIComponent(keyword)}`} className="hover:text-[var(--accent-hover)]">“{keyword}” 실상품</Link>
        <span aria-hidden="true" className="text-neutral-300">/</span>
        <span className="font-semibold text-[var(--foreground)]">상품 분석</span>
      </nav>

      <header className="grid gap-5 rounded-xl border border-[var(--border-subtle)] bg-white p-5 md:grid-cols-[8rem_minmax(0,1fr)_15rem]">
        <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-neutral-100">
          {item.image ? <img src={item.image} alt="" referrerPolicy="no-referrer" className="size-full object-cover" /> : <span className="text-sm text-neutral-400">이미지 없음</span>}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-1 font-medium text-[var(--accent-hover)]">{retrievalChannelLabel(item)}</span>
            <span className="text-[var(--text-secondary)]">실제 판매처 {item.seller || "미표기"}</span>
          </div>
          <h1 className="mt-2 text-xl font-semibold leading-7 tracking-tight">{item.title}</h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{[item.brand, item.maker, item.category].filter(Boolean).join(" · ") || "브랜드·카테고리 미표기"}</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">마지막 확인 {new Date(snapshot.lastSeen).toLocaleString("ko-KR")}</p>
        </div>
        <div className="border-t border-[var(--border-subtle)] pt-4 md:border-l md:border-t-0 md:pl-5 md:pt-0">
          <p className="text-sm text-[var(--text-secondary)]">등록 판매가</p>
          <strong className="mt-1 block text-2xl font-semibold tabular-nums">{won(item.priceMin)}</strong>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">판매 배송비 {won(item.shippingPrice)}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {item.url && <a href={item.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-[var(--border-subtle)] px-3 text-sm font-medium hover:border-[var(--accent)] hover:text-[var(--accent-hover)]">판매처 원문 ↗</a>}
            <Link prefetch={false} href={registrationHref} className="inline-flex min-h-11 items-center rounded-md bg-[var(--accent)] px-3 text-sm font-semibold text-white hover:bg-[var(--accent-hover)]">
              {registrationCandidate ? "이 상품 등록" : "등록 준비"}
            </Link>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">
            {registrationCandidate
              ? `${registrationCandidate.source} 매입 후보가 등록 원천으로 함께 전달됩니다.`
              : domestic.status === "loading"
                ? "선택 상품 정보는 보존됩니다. 등록 화면에서 도매상품번호를 직접 지정할 수도 있습니다."
                : "확인된 국내 매입 후보가 없어 등록 화면에서 도매상품번호를 직접 지정해야 합니다."}
          </p>
        </div>
      </header>

      <section className="rounded-xl border border-[var(--border-subtle)] bg-white px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-[var(--accent-hover)]">현재 판정</p>
            <h2 className="mt-1 text-lg font-semibold">{best ? `${best.source} 후보가 현재 예상 이익 1위입니다` : "공급 후보를 대조하고 있습니다"}</h2>
          </div>
          {best && <div className="text-right"><span className="block text-sm text-[var(--text-secondary)]">매입 {won(best.cost)}</span><strong className="text-lg tabular-nums text-[var(--status-success)]">마진 {won(best.margin.margin)} · {pct(best.margin.marginRate)}</strong></div>}
        </div>
        <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">
          {best?.provisional
            ? "해외 배송비가 공표되지 않아 상품가·관세 기준 임시 계산입니다. 배송 견적 입력 전 확정 마진으로 사용하면 안 됩니다."
            : best
              ? "선택 상품의 수집 판매가를 기준으로 판매·결제 수수료와 공급 배송비를 반영했습니다. 동일 규격은 원문에서 최종 확인하십시오."
              : "국내·해외 공급처 결과, 동일도 판정, 원가 필드가 모두 있어야 마진 순위를 냅니다."}
        </p>
      </section>

      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-white">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div><p className="text-sm font-medium text-[var(--accent-hover)]">국내 매입</p><h2 className="mt-1 text-lg font-semibold">도매매 위탁 · 도매꾹 사입 비교</h2></div>
          {domestic.status === "ready" && <span className="text-sm text-[var(--text-secondary)]">“{domestic.data.queryUsed}” 공급 {domestic.data.supplyCount.toLocaleString("ko-KR")}건 · 상위 상세 {domestic.data.results.length}건</span>}
        </header>
        {domestic.status === "loading" && <p className="px-5 py-8 text-sm text-[var(--text-secondary)]">도매매·도매꾹 상세가와 최소주문수량을 확인하는 중…</p>}
        {domestic.status === "error" && <p className="border border-red-200 bg-red-50 px-5 py-3 text-sm text-red-800">국내 공급 조회 실패 — {domestic.reason}</p>}
        {domestic.status === "ready" && domestic.data.results.length === 0 && (
          <div className="px-5 py-8">
            <p className="font-medium">{domestic.data.queryFailures?.length ? "국내 공급 검색을 완전히 마치지 못했습니다." : "도매매·도매꾹에서 매입 후보를 찾지 못했습니다."}</p>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--text-secondary)]">
              {domestic.data.queryFailures?.length
                ? `실패 검색어: ${domestic.data.queryFailures.map((failure) => failure.query).join(", ")}. 성공한 검색 범위에서 후보가 없었으며 재시도가 필요합니다.`
                : "네이버 상품을 그대로 등록하지 않고, 아래 해외 후보를 확인하거나 이 상품을 보류합니다. 유사 도매상품은 별도 상품으로 시장가를 다시 대조해야 합니다."}
            </p>
          </div>
        )}
        {domestic.status === "ready" && domestic.data.results.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[70rem] border-collapse text-sm">
              <thead className="bg-neutral-50 text-xs font-medium text-[var(--text-secondary)]"><tr>
                <th scope="col" className="px-3 py-2.5 text-left">공급처·상품</th><th scope="col" className="px-3 py-2.5 text-left">동일도</th><th scope="col" className="px-3 py-2.5 text-right">매입가</th><th scope="col" className="px-3 py-2.5 text-right">MOQ/초기금</th><th scope="col" className="px-3 py-2.5 text-right">예상 마진</th><th scope="col" className="px-3 py-2.5 text-right">마진율</th><th scope="col" className="px-3 py-2.5 text-right">손익분기</th><th scope="col" className="px-3 py-2.5 text-center">원문·등록</th>
              </tr></thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {domestic.data.results.flatMap((result) => {
                  const match = matchFor(`dome:${result.item.no}`, result.item.title);
                  const base = [
                    { key: "supply", source: "도매매 위탁", cost: result.detail?.priceSupply ?? null, moq: 1, capital: result.detail?.priceSupply ?? null, margin: result.consign },
                    { key: "dome", source: "도매꾹 사입", cost: result.detail?.priceDome ?? null, moq: result.detail?.domeMoq ?? null, capital: result.detail?.initialCapital ?? null, margin: result.purchase },
                  ];
                  return base.map((channel, index) => {
                    const registrationHref = match.verdict === "different" || !channel.cost || !result.detail
                      ? null
                      : domesticRegistrationHref({
                          no: result.item.no,
                          market: channel.key === "dome" ? "dome" : "supply",
                          sellPrice: item.priceMin,
                          keyword,
                          target: item,
                          sourceTitle: result.item.title,
                          sourceUrl: result.item.url,
                          sourceImage: result.item.thumb,
                          matchVerdict: match.verdict,
                          confidence: match.confidence,
                        });
                    return (
                    <tr key={`${result.item.no}-${channel.key}`} className="align-top hover:bg-neutral-50">
                      <td className="max-w-80 px-3 py-3"><strong className="block">{channel.source}</strong><span className="mt-0.5 block line-clamp-2 text-[var(--text-secondary)]">{result.item.title}</span>{result.error && <span className="mt-1 block text-xs text-[var(--status-error)]">상세 실패: {result.error}</span>}</td>
                      <td className="px-3 py-3"><MatchBadge row={match} llmReady={llmReady} />{index === 0 && <span className="mt-1 block max-w-48 text-xs leading-5 text-[var(--text-secondary)]">{match.reason}</span>}</td>
                      <td className="px-3 py-3 text-right font-medium tabular-nums">{won(channel.cost)}<span className="mt-1 block text-xs font-normal text-[var(--text-secondary)]">배송 {won(result.item.shippingFee)}</span></td>
                      <td className="px-3 py-3 text-right tabular-nums">{channel.moq == null ? "미확인" : `${channel.moq}개`}<span className="mt-1 block text-xs text-[var(--text-secondary)]">{won(channel.capital)}</span></td>
                      <MarginCells margin={channel.margin} verdict={match.verdict} minRate={minMarginRateFor(channel.key === "dome" ? "dome" : "supply")} />
                      <td className="px-3 py-3 text-center">
                        <div className="flex min-w-28 flex-col items-stretch gap-2">
                          <a href={result.item.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center justify-center font-medium text-[var(--accent-hover)] hover:underline">원문 ↗</a>
                          {registrationHref ? (
                            <Link prefetch={false} href={registrationHref} className="inline-flex min-h-10 items-center justify-center rounded-md border border-[var(--accent)] px-2 font-semibold text-[var(--accent-hover)] hover:bg-[var(--accent-soft)]">이 상품 등록</Link>
                          ) : match.verdict === "different" ? (
                            <Link prefetch={false} href={`/sourcing/keywords?q=${encodeURIComponent(result.item.title)}`} className="inline-flex min-h-10 items-center justify-center rounded-md border border-[var(--border-subtle)] px-2 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-hover)]">별도 상품 분석</Link>
                          ) : (
                            <span title="동일·유사 상품 근거와 매입가가 있어야 등록할 수 있습니다" className="inline-flex min-h-10 items-center justify-center text-xs text-[var(--text-secondary)]">등록 보류</span>
                          )}
                        </div>
                      </td>
                    </tr>
                    );
                  });
                })}
              </tbody>
            </table>
          </div>
        )}
        {domestic.status === "ready" && <p className="border-t border-[var(--border-subtle)] px-5 py-3 text-xs leading-5 text-[var(--text-secondary)]">{domestic.data.notes.sellPriceSource} · {domestic.data.notes.feeModel} · 반품률은 실측 전 0으로 계산했습니다.</p>}
      </section>

      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-white">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div><p className="text-sm font-medium text-[var(--accent-hover)]">해외 매입</p><h2 className="mt-1 text-lg font-semibold">1688 · Alibaba · Temu · AliExpress</h2></div>
          <button type="button" onClick={() => void runLive()} disabled={live?.status === "loading"} className="min-h-10 rounded-md border border-[var(--border-subtle)] px-3 text-sm font-medium hover:border-[var(--accent)] hover:text-[var(--accent-hover)] disabled:cursor-wait disabled:opacity-60">{live?.status === "loading" ? "브라우저 교차 확인 중…" : "실시간 크롤링으로 교차 확인"}</button>
        </header>
        {global.status === "loading" && <p className="px-5 py-8 text-sm text-[var(--text-secondary)]">상품명 번역과 해외 리스팅의 표기 가격을 읽는 중…</p>}
        {global.status === "error" && <p className="border border-red-200 bg-red-50 px-5 py-3 text-sm text-red-800">해외 공급 조회 실패 — {global.reason}</p>}
        {global.status === "ready" && (
          <>
            <div className="overflow-x-auto"><table className="w-full min-w-[72rem] border-collapse text-sm">
              <thead className="bg-neutral-50 text-xs font-medium text-[var(--text-secondary)]"><tr><th scope="col" className="px-3 py-2.5 text-left">공급처·상품</th><th scope="col" className="px-3 py-2.5 text-left">동일도</th><th scope="col" className="px-3 py-2.5 text-right">현지가/환산</th><th scope="col" className="px-3 py-2.5 text-right">관세 반영 원가</th><th scope="col" className="px-3 py-2.5 text-right">예상 마진</th><th scope="col" className="px-3 py-2.5 text-right">마진율</th><th scope="col" className="px-3 py-2.5 text-right">손익분기</th><th scope="col" className="px-3 py-2.5 text-center">원문</th></tr></thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {globalRows.map(({ row, index, match, margin }) => {
                  return <tr key={row.url ?? `${row.name}-${index}`} className="align-top hover:bg-neutral-50">
                    <td className="max-w-80 px-3 py-3"><strong className="block">{siteLabel(row)}</strong><span className="mt-0.5 block line-clamp-2 text-[var(--text-secondary)]">{row.name}</span><span className="mt-1 block text-xs text-[var(--text-secondary)]">MOQ {row.moq || "미표기"} · 배송 {row.shippingNote || "미표기"}</span></td>
                    <td className="px-3 py-3"><MatchBadge row={match} llmReady={llmReady} /><span className="mt-1 block max-w-48 text-xs leading-5 text-[var(--text-secondary)]">{match.reason}</span></td>
                    <td className="px-3 py-3 text-right tabular-nums">{row.priceValue == null ? "미확인" : `${row.currency || ""} ${row.priceValue.toLocaleString()}`}<span className="mt-1 block text-xs text-[var(--text-secondary)]">{won(row.krw)}</span></td>
                    <td className="px-3 py-3 text-right font-medium tabular-nums">{won(row.landedKrw)}<span className="mt-1 block text-xs text-[var(--status-warning)]">{row.shippingMissing ? "해외배송비 미포함" : row.dutyLabel || "관세 확인"}</span></td>
                    <MarginCells margin={margin} verdict={match.verdict} minRate={minMarginRateFor("overseas")} />
                    <td className="px-3 py-3 text-center">{row.url ? <a href={row.url} target="_blank" rel="noopener noreferrer" className="font-medium text-[var(--accent-hover)] hover:underline">열기 ↗</a> : "—"}</td>
                  </tr>;
                })}
              </tbody>
            </table></div>
            <p className="border-t border-[var(--border-subtle)] px-5 py-3 text-xs leading-5 text-[var(--text-secondary)]">검색어 “{global.data.query}” · 환율 {global.data.fx?.updatedAt || "시점 미확인"} · 관세 반영 원가는 수입부가세를 매입세액으로 보고 제외합니다. 해외 배송비 미표기 행의 마진은 임시값이며, 이미지 사용권·인증·실배송 견적이 없어 즉시 등록 대상으로 사용하지 않습니다.</p>
          </>
        )}
        {live?.status === "error" && <p className="border-t border-[var(--border-subtle)] bg-amber-50 px-5 py-3 text-sm text-amber-900">실시간 크롤링 일부 또는 전체 실패 — {live.reason}</p>}
        {live?.status === "ready" && (
          <div className="border-t border-[var(--border-subtle)] px-5 py-4">
            <h3 className="font-semibold">브라우저 교차 확인 결과</h3>
            <div className="mt-2 grid gap-2 text-sm md:grid-cols-2">
              {live.data.attempts.filter((attempt) => ["1688", "temu", "aliexpress"].includes(attempt.platform)).map((attempt, index) => <div key={`${attempt.platform}-${index}`} className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] py-2"><span>{attempt.platform}</span><span className={attempt.ok ? "text-[var(--status-success)]" : "text-[var(--status-error)]"}>{attempt.ok ? `${attempt.itemCount}건` : attempt.reason || "실패"}</span></div>)}
            </div>
            <p className="mt-2 text-xs text-[var(--text-secondary)]">크롤러 결과는 공급처 존재와 표기 가격 교차 확인용입니다. 배송·관세가 완성되지 않은 값에는 확정 마진을 붙이지 않습니다.</p>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[var(--border-subtle)] bg-white px-5 py-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">판정·계산 근거</h2><span className="text-[var(--text-secondary)]">{matches.status === "ready" ? `LLM ${matches.provider}/${matches.model}` : matches.status === "loading" ? "LLM 동일도 판정 중" : "문자열 1차 판정"}</span></div>
        {matches.status === "error" && <p className="mt-2 text-[var(--status-warning)]">LLM 판정 실패 — {matches.reason}. 별표(*) 행은 상품명 유사도 1차 판정입니다.</p>}
        <ul className="mt-3 grid gap-2 text-[var(--text-secondary)] md:grid-cols-2">
          <li>· 가격은 공급처 구조화 필드만 사용하며 LLM이 만들거나 수정하지 않습니다.</li>
          <li>· ‘동일 가능’도 옵션·규격·세트 수량은 원문 최종 확인이 필요합니다.</li>
          <li>· 국내 마진은 선택 판매가와 보수적 수수료 상한을 기준으로 계산합니다.</li>
          <li>· 다른 상품으로 판정된 행도 산술값은 보이지만 등록·추천 근거로 사용하지 않습니다.</li>
          <li>· 배송비·환율·관세가 빠진 해외 행은 확정값이 아니라 조건부 계산입니다.</li>
        </ul>
      </section>
    </div>
  );
}
