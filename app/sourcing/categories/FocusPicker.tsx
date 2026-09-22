"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { CuratedMarketTree, CuratedTreeCorrection, CuratedTreeExclusion } from "@/lib/sourcingSeeds";

interface Payload {
  ok: boolean;
  reason?: string;
  markets?: CuratedMarketTree[];
  excluded?: CuratedTreeExclusion[];
  corrections?: CuratedTreeCorrection[];
  seedsTotal?: number;
  note?: string | null;
}

/**
 * 수집 시장 켜기/끄기 — 미리 정한 16개 시장(lib/sourcingSeeds.ts CURATED_MARKETS) 단위다.
 * 켠 시장의 상위 > 중위 > 하위 트리에서 나온 시드만 수집하고, 법무·조사 근거로 뺀 하위(제외)와
 * 규칙표에 걸렸지만 오탐으로 남긴 하위(보정)는 사유와 함께 그대로 보여 준다. 트리를 못 불러와도 켜고 끄기는 라벨 칩으로 계속 할 수 있다(사유 표시).
 */
export default function FocusPicker({
  current,
  labels,
}: {
  current: string[];
  labels: string[];
}) {
  const router = useRouter();
  const known = labels.filter((label) => current.includes(label));
  const unknown = current.filter((label) => !labels.includes(label));
  const [selected, setSelected] = useState<string[]>(known);
  const [markets, setMarkets] = useState<CuratedMarketTree[] | null>(null);
  const [excluded, setExcluded] = useState<CuratedTreeExclusion[]>([]);
  const [corrections, setCorrections] = useState<CuratedTreeCorrection[]>([]);
  const [treeNote, setTreeNote] = useState<string | null>(null);
  const [treeReason, setTreeReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/sourcing-categories")
      .then((r) => r.json() as Promise<Payload>)
      .then((j) => {
        if (!alive) return;
        if (j.ok && Array.isArray(j.markets) && Array.isArray(j.excluded) && Array.isArray(j.corrections)) {
          setMarkets(j.markets);
          setExcluded(j.excluded);
          setCorrections(j.corrections);
          setTreeNote(j.note ?? null);
        } else {
          setTreeReason(j.reason ?? "응답에 시장 트리가 없습니다");
        }
      })
      .catch((e) => alive && setTreeReason(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);

  const dirty = unknown.length > 0 || JSON.stringify([...selected].sort()) !== JSON.stringify([...known].sort());

  function toggle(label: string) {
    setSelected((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label]));
  }

  async function save() {
    setBusy(true);
    setMsg(null);
    const next = labels.filter((label) => selected.includes(label));
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcingFocus: next }),
      });
      const j = (await r.json()) as { ok: boolean; reason?: string };
      if (j.ok) {
        setMsg({
          ok: true,
          text: next.length
            ? `저장됨 — 다음 [최신 수집]부터 켜진 시장 ${next.length}개의 하위에서만 수집합니다`
            : "저장됨 — 켜진 시장이 없어 사용자 추가 시드만 수집합니다",
        });
        router.refresh();
      } else setMsg({ ok: false, text: j.reason ?? "저장 실패" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const toggleButton = (label: string) => {
    const on = selected.includes(label);
    return (
      <button
        key={label}
        onClick={() => toggle(label)}
        disabled={busy}
        aria-pressed={on}
        className={`shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium transition disabled:opacity-40 ${
          on
            ? "border-emerald-600 bg-emerald-50 text-emerald-700 dark:border-emerald-500 dark:bg-emerald-950/40 dark:text-emerald-400"
            : "border-neutral-300 text-neutral-500 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
        }`}
      >
        {on ? "✓ " : ""}
        {label}
      </button>
    );
  };

  return (
    <section className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">
          수집 시장{" "}
          <span className="ml-1 font-normal text-neutral-400">
            {selected.length}/{labels.length}개 켜짐
          </span>
        </h2>
        <span className="text-[11px] text-neutral-400">
          켠 시장의 상위 &gt; 중위 &gt; 하위 안에서만 키워드를 수집합니다
        </span>
      </div>

      {unknown.length > 0 && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
          저장된 설정에 알 수 없는 라벨 {unknown.length}개가 있어 수집에서 무시됩니다 — {unknown.join(", ")}.
          저장하면 지워집니다.
        </p>
      )}
      {selected.length === 0 && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
          켜진 시장이 없습니다 — 이대로 저장하면 설정 화면의 사용자 추가 시드만 수집합니다.
        </p>
      )}

      <div className="mt-3">
        {markets === null && !treeReason && (
          <p className="text-xs text-neutral-400">시장 트리 불러오는 중…</p>
        )}
        {treeReason && (
          <>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              쿠팡 카테고리 트리를 불러오지 못해 시장별 구조·제외 목록을 보여 줄 수 없습니다 — {treeReason}.
              켜고 끄기는 아래 칩으로 할 수 있습니다.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">{labels.map((label) => toggleButton(label))}</div>
          </>
        )}
        {markets && markets.length === 0 && (
          <p className="text-xs text-neutral-400">해석된 시장이 없습니다.</p>
        )}
        {markets && markets.length > 0 && (
          <div className="max-h-[32rem] space-y-1 overflow-y-auto rounded-lg border border-neutral-100 p-2 dark:border-neutral-800">
            {markets.map((market) => {
              const dropped = excluded.filter((item) => item.market === market.label);
              const corrected = corrections.filter((item) => item.market === market.label);
              return (
                <div key={market.label} className="flex flex-wrap items-start gap-2 rounded-md px-2 py-1.5 hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                  {toggleButton(market.label)}
                  <details className="group min-w-0 flex-1">
                    <summary className="cursor-pointer list-none text-[11px] text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300">
                      <span className="tabular-nums">
                        중위 {market.midCount} · 하위 {market.leafCount} · 시드 {market.seedCount}
                        {dropped.length > 0 ? ` · 제외 ${dropped.length}` : ""}
                        {corrected.length > 0 ? ` · 보정 ${corrected.length}` : ""}
                      </span>
                      <span className="ml-2 text-neutral-400">{market.note}</span>
                      <span className="ml-1 text-neutral-400 transition group-open:rotate-180">⌄</span>
                    </summary>
                    <div className="mt-2 space-y-2 text-[11px]">
                      {market.tops.map((top) => (
                        <div key={top.name}>
                          <div className="font-medium text-neutral-600 dark:text-neutral-300">상위 · {top.name}</div>
                          <ul className="ml-3 mt-1 space-y-1">
                            {top.mids.map((mid) => (
                              <li key={mid.name}>
                                <span className="text-neutral-500">중위 · {mid.name}</span>
                                <span className="ml-1 text-neutral-400">
                                  — {mid.leaves.map((leaf) => leaf.name).join(" · ")}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                      {market.tops.length === 0 && (
                        <p className="text-neutral-400">수집할 하위가 없습니다 — 아래 제외 사유를 확인하십시오.</p>
                      )}
                      {dropped.length > 0 && (
                        <div className="rounded-md bg-neutral-50 p-2 dark:bg-neutral-800/40">
                          <div className="font-medium text-neutral-600 dark:text-neutral-300">제외 {dropped.length}건</div>
                          <ul className="mt-1 space-y-0.5">
                            {dropped.map((item) => (
                              <li key={item.path} className="text-neutral-500">
                                {item.path} <span className="text-neutral-400">— {item.reason}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {corrected.length > 0 && (
                        <div className="rounded-md bg-neutral-50 p-2 dark:bg-neutral-800/40">
                          <div className="font-medium text-neutral-600 dark:text-neutral-300">
                            보정 {corrected.length}건 — 규칙표에 걸렸지만 오탐으로 남긴 하위
                          </div>
                          <ul className="mt-1 space-y-0.5">
                            {corrected.map((item) => (
                              <li key={item.path} className="text-neutral-500">
                                {item.path}{" "}
                                <span className="text-neutral-400">
                                  — 넘긴 규칙: {item.rules} · {item.kind === "keep" ? "하위 보정" : "시장 규칙 무시"}: {item.reason}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        )}
        {treeNote && <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-400">{treeNote}</p>}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        <button
          onClick={() => setSelected([...labels])}
          disabled={busy || selected.length === labels.length}
          className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs text-neutral-500 disabled:opacity-40 dark:border-neutral-700"
        >
          모두 켜기
        </button>
        <button
          onClick={() => void save()}
          disabled={busy || !dirty}
          className="rounded-lg bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
        >
          {busy ? "저장 중…" : "저장"}
        </button>
      </div>

      {msg && (
        <p className={`mt-2 text-xs ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
          {msg.text}
        </p>
      )}
    </section>
  );
}
