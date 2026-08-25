"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface Branch {
  name: string;
  children: { name: string; children: string[] }[];
}

/**
 * 집중 수집 카테고리 선택 — 쿠팡 실제 카테고리 트리(대분류 → 중분류 → 소분류)에서 고른다.
 * 선택값은 이름 문자열이고 수집 필터가 경로 부분일치로 매칭하므로,
 * 대분류를 고르면 그 가지 전체·중분류면 그 아래·소분류면 그 잎만 걸린다.
 * 트리를 못 불러오면(키 없음 등) 추천 목록 칩으로 폴백한다.
 */
export default function FocusPicker({
  current,
  recommended,
}: {
  current: string[];
  recommended: string[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>(current);
  const [tree, setTree] = useState<Branch[] | null>(null);
  const [treeReason, setTreeReason] = useState<string | null>(null);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/sourcing-categories")
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j.ok) setTree(j.roots);
        else setTreeReason(j.reason ?? "카테고리 트리를 불러오지 못했습니다");
      })
      .catch((e) => alive && setTreeReason(String(e)));
    return () => {
      alive = false;
    };
  }, []);

  const dirty = JSON.stringify([...selected].sort()) !== JSON.stringify([...current].sort());

  function toggle(name: string) {
    setSelected((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name].slice(0, 30),
    );
  }

  function addCustom() {
    const name = custom.trim();
    if (!name) return;
    setSelected((prev) => (prev.includes(name) ? prev : [...prev, name].slice(0, 30)));
    setCustom("");
  }

  async function save(next: string[]) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcingFocus: next }),
      });
      const j = await r.json();
      if (j.ok) {
        setSelected(j.sourcingFocus ?? next);
        setMsg(
          next.length
            ? `저장됨 — 다음 [최신 수집]부터 선택 ${next.length}개 범위만 수집합니다`
            : "저장됨 — 전체 카테고리 수집으로 돌아갑니다(60~90분)",
        );
        router.refresh();
      } else setMsg(j.reason ?? "저장 실패");
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  const chip = (name: string, size: "md" | "sm" = "md") => {
    const on = selected.includes(name);
    return (
      <button
        key={name}
        onClick={() => toggle(name)}
        disabled={busy}
        className={`rounded-md border font-medium transition disabled:opacity-40 ${
          size === "md" ? "px-2.5 py-1 text-xs" : "px-2 py-0.5 text-[11px]"
        } ${
          on
            ? "border-emerald-600 bg-emerald-50 text-emerald-700 dark:border-emerald-500 dark:bg-emerald-950/40 dark:text-emerald-400"
            : "border-neutral-300 text-neutral-500 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
        }`}
      >
        {on ? "✓ " : ""}
        {name}
      </button>
    );
  };

  return (
    <section className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">
          수집 범위{" "}
          <span className="ml-1 font-normal text-neutral-400">
            {selected.length ? `${selected.length}개 선택 — 이 범위만 수집` : "전체 수집(60~90분)"}
          </span>
        </h2>
        <span className="text-[11px] text-neutral-400">
          대분류 = 시장 통째 · 중분류 = 그 아래만 — 좁힐수록 수집이 빨라집니다
        </span>
      </div>

      {/* 현재 선택 요약 — 트리 어디서 골랐든 여기서 한눈에 빼기 가능 */}
      {selected.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5 rounded-lg bg-neutral-50 p-2 dark:bg-neutral-800/40">
          {selected.map((name) => chip(name))}
        </div>
      )}

      {/* 쿠팡 실트리 — 대분류 아코디언 → 중분류 칩 → 소분류(펼침) */}
      <div className="mt-3">
        {tree === null && !treeReason && (
          <p className="text-xs text-neutral-400">쿠팡 카테고리 트리 불러오는 중…</p>
        )}
        {treeReason && (
          <>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              쿠팡 카테고리 트리를 불러오지 못해 추천 목록으로 대신합니다 — {treeReason}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[...new Set([...recommended, ...selected])].map((name) => chip(name))}
            </div>
          </>
        )}
        {tree && (
          <div className="max-h-96 space-y-1 overflow-y-auto rounded-lg border border-neutral-100 p-2 dark:border-neutral-800">
            {tree.map((d1) => (
              <details key={d1.name} className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                  <span className="text-neutral-400 transition group-open:rotate-90">▸</span>
                  {chip(d1.name)}
                  <span className="text-[11px] text-neutral-400">
                    중분류 {d1.children.length}개
                  </span>
                </summary>
                <div className="ml-6 space-y-1.5 py-1.5">
                  {d1.children.map((d2) => (
                    <div key={d2.name} className="flex flex-wrap items-center gap-1.5">
                      {chip(d2.name, "sm")}
                      {d2.children.length > 0 && (
                        <details className="inline">
                          <summary className="inline cursor-pointer list-none text-[10px] text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300">
                            소분류 {d2.children.length} ⌄
                          </summary>
                          <span className="ml-1 inline-flex flex-wrap gap-1">
                            {d2.children.map((d3) => chip(d3, "sm"))}
                          </span>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            ))}
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addCustom()}
          placeholder="직접 추가 — 예: 골프용품"
          className="w-48 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900"
        />
        <button
          onClick={addCustom}
          disabled={busy || !custom.trim()}
          className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs disabled:opacity-40 dark:border-neutral-700"
        >
          추가
        </button>
        <span className="flex-1" />
        <button
          onClick={() => save([])}
          disabled={busy || selected.length === 0}
          className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs text-neutral-500 disabled:opacity-40 dark:border-neutral-700"
        >
          전체 수집으로
        </button>
        <button
          onClick={() => save(selected)}
          disabled={busy || !dirty}
          className="rounded-lg bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
        >
          {busy ? "저장 중…" : "저장"}
        </button>
      </div>

      {msg && <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">{msg}</p>}
    </section>
  );
}
