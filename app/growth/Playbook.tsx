"use client";

import { useState } from "react";
import type { PlaybookCard } from "@/lib/growth";

const TAG_STYLE: Record<string, string> = {
  프레임: "bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300",
  "판정 기준": "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
  마진: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  함정: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300",
  합법성: "bg-purple-100 text-purple-800 dark:bg-purple-950/50 dark:text-purple-300",
  퍼널: "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
};

/** 조사 결과 카드 — 클릭하면 상세가 펼쳐진다. 출처를 항상 함께 띄운다. */
export default function Playbook({ cards, source }: { cards: PlaybookCard[]; source: string }) {
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        {cards.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setOpen(open === c.id ? null : c.id)}
            aria-expanded={open === c.id}
            className={`rounded-xl border p-4 text-left transition ${
              open === c.id
                ? "border-neutral-900 bg-white dark:border-white dark:bg-neutral-900"
                : "border-neutral-200 bg-white hover:border-neutral-400 dark:border-neutral-800 dark:bg-neutral-900"
            }`}
          >
            <div className="flex flex-wrap items-baseline gap-2">
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  TAG_STYLE[c.tag] ?? TAG_STYLE["퍼널"]
                }`}
              >
                {c.tag}
              </span>
              <span className="text-sm font-semibold">{c.title}</span>
            </div>
            <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">{c.summary}</p>
            <p className="mt-1 text-[10px] text-neutral-400">{c.evidence}</p>

            {open === c.id && (
              <ul className="mt-3 space-y-1.5 border-t border-neutral-100 pt-3 dark:border-neutral-800">
                {c.body.map((b, i) => (
                  <li key={i} className="text-[11px] leading-relaxed text-neutral-700 dark:text-neutral-300">
                    {b}
                  </li>
                ))}
              </ul>
            )}
          </button>
        ))}
      </div>
      {source && <p className="text-[10px] text-neutral-400">출처: {source}</p>}
    </div>
  );
}
