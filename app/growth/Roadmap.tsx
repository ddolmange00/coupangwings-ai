"use client";

import { useState } from "react";
import Link from "next/link";
import { ROADMAP, currentStage } from "@/lib/roadmap";

/** 체크 토글 — 저장은 서버(data/growth.json), 실패는 사유를 그대로 띄운다 */
export default function Roadmap({ initial }: { initial: Record<string, boolean> }) {
  const [checked, setChecked] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const cur = currentStage(checked);

  const toggle = async (id: string, value: boolean) => {
    setBusy(id);
    setErr(null);
    const prev = checked;
    setChecked({ ...checked, [id]: value }); // 낙관적 반영
    try {
      const r = await fetch("/api/growth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, value }),
      });
      const j = (await r.json()) as { ok: boolean; reason?: string };
      if (!j.ok) {
        setChecked(prev); // 저장 실패 = 화면도 되돌린다(거짓 성공 금지)
        setErr(j.reason ?? "저장 실패");
      }
    } catch (e) {
      setChecked(prev);
      setErr(`저장 실패 — ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      {err && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-400">
          {err}
        </p>
      )}
      {ROADMAP.map((s) => {
        const required = s.items.filter((i) => !i.optional);
        const done = required.filter((i) => checked[i.id]).length;
        const isCurrent = s.id === cur.stage.id;
        return (
          <section
            key={s.id}
            className={`rounded-2xl border bg-white p-5 dark:bg-neutral-900 ${
              isCurrent
                ? "border-neutral-900 dark:border-white"
                : "border-neutral-200 dark:border-neutral-800"
            }`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {s.title}
                {isCurrent && (
                  <span className="ml-2 rounded-full bg-neutral-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-white dark:text-neutral-900">
                    지금 여기
                  </span>
                )}
              </h2>
              <span className="text-xs text-neutral-500">
                {s.range} · {done}/{required.length}
              </span>
            </div>

            <ul className="mt-3 space-y-2.5">
              {s.items.map((i) => (
                <li key={i.id} className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={Boolean(checked[i.id])}
                    disabled={busy === i.id}
                    onChange={(e) => toggle(i.id, e.target.checked)}
                    className="mt-1 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span
                        className={`text-sm ${
                          checked[i.id]
                            ? "text-neutral-400 line-through"
                            : "font-medium text-neutral-900 dark:text-neutral-100"
                        }`}
                      >
                        {i.label}
                      </span>
                      {i.optional && (
                        <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-500 dark:bg-neutral-800">
                          선택
                        </span>
                      )}
                      {i.href && (
                        <Link href={i.href} className="text-[11px] text-blue-600 underline dark:text-blue-400">
                          바로가기 →
                        </Link>
                      )}
                    </div>
                    {/* 왜 해야 하는가 — 근거 없는 체크리스트는 할 일 목록일 뿐이다 */}
                    <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-500">{i.why}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
