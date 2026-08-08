"use client";

import { useState } from "react";
import Link from "next/link";

const won = (n: number) => n.toLocaleString("ko-KR");

export interface RowData {
  keyword: string;
  cat_path: string | null;
  total_qc: number;
  pl_avg_depth: number;
  status: string | null;
  gate_note: string | null;
  match_n: number | null;
  match_margin: number | null;
}

interface Product {
  dome_no: string;
  market: string;
  name: string | null;
  cost: number | null;
  deli_fee: number | null;
  deli_who: string | null;
  market_name: string | null;
  market_price: number | null;
  similarity: number | null;
  verdict: string | null;
  verdict_note: string | null;
  margin: number | null;
  margin_rate: number | null;
}

const STATUS_LABEL: Record<string, string> = {
  confirmed: "소싱 가능",
  rejected: "제외됨",
  candidate: "확인 대기",
};
const STATUS_TONE: Record<string, string> = {
  confirmed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
  rejected: "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400",
  candidate: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
};
const VERDICT_LABEL: Record<string, string> = {
  matched: "동일 상품",
  ambiguous: "판정 보류",
  no_match: "다른 상품",
};

/**
 * 키워드 행 — 펼치면 **그 키워드의 상품들**이 나온다.
 *
 * 🔴 대표님 방향(2026-08-03): "카테고리 눌러서 세부 소주제 뜨고 그 안에서 상품 이름별로
 *    가지치기로 뻗어나가는" 구조. 키워드는 종착점이 아니라 상품으로 가는 가지다.
 */
export default function KeywordRow({ row }: { row: RowData }) {
  const [open, setOpen] = useState(false);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next || products || loading) return;
    setLoading(true);
    type Resp = { ok: boolean; products?: Product[]; reason?: string };
    fetch(`/api/keyword-products?keyword=${encodeURIComponent(row.keyword)}`)
      .then((r) => r.json() as Promise<Resp>)
      .catch((e): Resp => ({ ok: false, reason: `조회 실패 — ${String(e)}` }))
      .then((j) => {
        if (j.ok) setProducts(j.products ?? []);
        else setReason(j.reason ?? "조회 실패");
        setLoading(false);
      });
  };

  return (
    <>
      <tr className="transition hover:bg-neutral-50 dark:hover:bg-neutral-800/50">
        <td className="py-2 pl-2 pr-2">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            className="flex items-start gap-1.5 text-left"
          >
            <span
              aria-hidden
              className={`mt-0.5 inline-block w-3 shrink-0 text-neutral-400 transition-transform ${
                open ? "rotate-90" : ""
              }`}
            >
              ›
            </span>
            <span>
              <span className="font-medium">{row.keyword}</span>
              {row.cat_path && (
                <span className="ml-2 text-[11px] text-neutral-400">{row.cat_path}</span>
              )}
            </span>
          </button>
        </td>
        <td className="py-2 pr-4 text-right tabular-nums">{won(row.total_qc)}</td>
        <td className="py-2 pr-4 text-center tabular-nums text-neutral-500">
          {row.pl_avg_depth}
        </td>
        <td className="py-2 pr-4 text-center">
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              STATUS_TONE[row.status ?? "candidate"] ?? STATUS_TONE.candidate
            }`}
            title={row.gate_note ?? undefined}
          >
            {STATUS_LABEL[row.status ?? "candidate"] ?? row.status}
          </span>
        </td>
        <td className="py-2 pr-4 text-right tabular-nums">
          {row.match_n == null ? (
            <span className="text-neutral-400">미적재</span>
          ) : row.match_n === 0 ? (
            <span className="text-neutral-400">없음</span>
          ) : (
            <span
              className={
                row.match_margin != null && row.match_margin > 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-neutral-600 dark:text-neutral-400"
              }
            >
              {won(row.match_n)}건
            </span>
          )}
        </td>
        <td className="py-2 pr-4 text-right">
          <Link
            href={`/sourcing/${encodeURIComponent(row.keyword)}`}
            className="text-[11px] text-neutral-500 underline hover:text-neutral-900 dark:hover:text-white"
          >
            키워드 상세
          </Link>
        </td>
      </tr>

      {open && (
        <tr>
          <td colSpan={6} className="bg-neutral-50/60 px-4 py-2 dark:bg-neutral-800/30">
            {loading ? (
              <p className="flex items-center gap-2 text-xs text-neutral-500">
                <span className="size-2 animate-pulse rounded-full bg-blue-500" />
                상품 불러오는 중…
              </p>
            ) : reason ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">{reason}</p>
            ) : products && products.length > 0 ? (
              <ul className="space-y-1">
                {products.map((p) => (
                  <li key={p.dome_no}>
                    <Link
                      href={`/sourcing/item/${encodeURIComponent(p.market || "supply")}/${encodeURIComponent(p.dome_no)}`}
                      className="flex flex-wrap items-baseline gap-x-2 rounded px-1.5 py-1 text-xs transition hover:bg-white dark:hover:bg-neutral-800"
                    >
                      <span className="font-medium">{p.name ?? p.dome_no}</span>
                      {p.cost != null && (
                        <span className="tabular-nums text-neutral-500">
                          매입 {won(p.cost)}원
                        </span>
                      )}
                      {p.market_price != null && (
                        <span className="tabular-nums text-neutral-500">
                          시장 {won(p.market_price)}원
                        </span>
                      )}
                      {p.margin != null && (
                        <span
                          className={`font-semibold tabular-nums ${
                            p.margin > 0
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                          }`}
                        >
                          {p.margin > 0 ? "+" : ""}
                          {won(Math.round(p.margin))}원
                        </span>
                      )}
                      <span className="text-[11px] text-neutral-400">
                        {VERDICT_LABEL[p.verdict ?? ""] ?? p.verdict}
                        {p.similarity != null && ` · 유사도 ${(p.similarity * 100).toFixed(0)}%`}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              /* 🔴 빈 상태를 사유와 함께 — 무엇을 하면 채워지는지 말한다 */
              <p className="text-xs text-neutral-500">
                이 키워드의 상품 대조 결과가 아직 없습니다.{" "}
                <Link
                  href={`/sourcing/${encodeURIComponent(row.keyword)}`}
                  className="underline"
                >
                  키워드 상세
                </Link>
                에서 도매꾹 매입처를 지금 조회할 수 있습니다.
              </p>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
