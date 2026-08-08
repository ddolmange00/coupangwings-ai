"use client";

import { useState } from "react";
import SupplyDetailPanel from "./SupplyPanel";

export interface KeywordRow {
  keyword: string;
  total_qc: number;
  pc_qc: number;
  mobile_qc: number;
  comp_idx: string;
  pl_avg_depth: number;
  seed: string;
  gap_score: number;
}

const COMP_STYLE: Record<string, string> = {
  높음: "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400",
  중간: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400",
  낮음: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
};

/**
 * 키워드 한 줄.
 *
 * PC/모바일 분리는 셀러 판단을 바꾸지 않으므로 열에서 뺐다(합계만 남긴다).
 * 대신 검색량을 막대로 함께 보여준다 — 숫자 나열보다 상대 크기가 먼저 읽힌다.
 */
export default function SourcingRow({ row, max }: { row: KeywordRow; max: number }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <tr
        onClick={() => setOpen((v) => !v)}
        className="cursor-pointer border-b border-neutral-100 last:border-0 hover:bg-neutral-50 dark:border-neutral-800/60 dark:hover:bg-neutral-800/40"
      >
        <td className="py-2.5 pl-4 pr-2">
          <div className="flex items-center gap-2">
            <span
              className={`text-neutral-400 transition-transform ${open ? "rotate-90" : ""}`}
              aria-hidden
            >
              ›
            </span>
            <span className="font-medium">{row.keyword}</span>
          </div>
        </td>
        <td className="w-[38%] py-2.5 pr-4">
          <div className="flex items-center gap-2.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
              <div
                className="h-full rounded-full bg-neutral-800 dark:bg-neutral-300"
                style={{ width: `${Math.max(3, (row.total_qc / max) * 100)}%` }}
              />
            </div>
            <span className="w-16 shrink-0 text-right text-sm font-medium tabular-nums">
              {row.total_qc.toLocaleString()}
            </span>
          </div>
        </td>
        <td className="py-2.5 pr-4 text-center">
          <span className={`rounded px-1.5 py-0.5 text-xs ${COMP_STYLE[row.comp_idx] ?? ""}`}>
            {row.comp_idx}
          </span>
        </td>
        <td className="py-2.5 pr-4 text-right text-xs text-neutral-400">{row.seed}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4} className="bg-neutral-50 px-4 pb-4 dark:bg-neutral-800/30">
            <SupplyDetailPanel keyword={row.keyword} />
          </td>
        </tr>
      )}
    </>
  );
}
