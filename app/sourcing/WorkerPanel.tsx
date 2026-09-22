"use client";

import { useEffect, useRef, useState } from "react";

/**
 * AI 일꾼 작업 현황 — 수집 파이프라인이 지금 무엇을 하고 있는지 실시간으로 보여준다
 * (대표님 2026-08-17: "얘가 지금 이거 하고 있구나, 이런 과정으로 진행중이구나 귀엽게").
 *
 * 데이터는 전부 /api/refresh GET 실측이다 — 단계·처리 중 키워드·최근 이력.
 * 수집 중이 아닐 때는 아무것도 그리지 않는다(빈 상자로 자리를 차지하지 않는다).
 */

const STATIONS = [
  { key: "keywords", emoji: "🔍", label: "수요 조사", desc: "네이버 검색량 수집" },
  { key: "category", emoji: "🧠", label: "상품성 분류", desc: "AI가 상품 키워드만 골라냄" },
  { key: "bids", emoji: "💰", label: "클릭단가 수집", desc: "광고주가 내는 클릭 단가" },
  { key: "watchlist", emoji: "🎯", label: "후보 선별", desc: "검색량·경쟁 게이트" },
  { key: "supply", emoji: "📦", label: "공급 확인", desc: "도매꾹 매입처 탐색" },
  { key: "market", emoji: "💹", label: "시장가 조사", desc: "실판매가 수집" },
  { key: "match", emoji: "⚖️", label: "마진 판정", desc: "매입가 vs 판매가 대조" },
  { key: "signals", emoji: "📈", label: "신호 계산", desc: "변화량 기록" },
  { key: "categoryPredict", emoji: "🗂️", label: "카테고리 판정", desc: "쿠팡이 본 실제 카테고리" },
] as const;

const PHASE_VERB: Record<string, string> = {
  keywords: "검색량을 세는 중",
  category: "상품 키워드를 고르는 중",
  bids: "광고 클릭단가를 재는 중",
  watchlist: "후보를 거르는 중",
  supply: "매입처를 찾는 중",
  market: "시장가를 재는 중",
  match: "마진을 재는 중",
  signals: "변화를 기록하는 중",
  categoryPredict: "키워드의 실제 카테고리를 확인하는 중",
};

interface Status {
  running: boolean;
  phase: string | null;
  unitsTotal: number;
  unitsDone: number;
  unitsFailed: number;
  rowsWritten: number;
  currentItem: string | null;
  events: { at: string; phase: string; item: string }[];
}

export default function WorkerPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  // ETA 샘플 — 폴링 사이 처리량으로 남은 시간을 추정한다(설계 A4).
  // 🔴 샘플 3개 미만이면 말하지 않는다 — 첫 두 값으로 지어내면 "곧 끝나요"의 무한 반복이 된다.
  const samplesRef = useRef<{ at: number; phase: string; done: number }[]>([]);
  const [etaText, setEtaText] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const r = await fetch("/api/refresh", { cache: "no-store" });
        const j = (await r.json()) as Status;
        if (!alive) return;
        setStatus(j);

        const samples = samplesRef.current;
        if (j.running && j.unitsTotal > j.unitsDone) {
          const last = samples.at(-1);
          if (!last || last.phase !== j.phase || j.unitsDone < last.done) {
            samples.push({ at: Date.now(), phase: j.phase ?? "", done: j.unitsDone });
          }
          if (samples.length > 6) samples.shift();
        } else {
          samples.length = 0;
        }
        if (samples.length >= 3 && j.running) {
          const first = samples[0];
          const last = samples.at(-1)!;
          const rate = (last.done - first.done) / Math.max(1, (last.at - first.at) / 1000);
          setEtaText(
            rate > 0
              ? `예상 남은 시간 약 ${Math.max(1, Math.round((j.unitsTotal - j.unitsDone) / rate / 60))}분`
              : "예상 시간 계산 중…",
          );
        } else {
          setEtaText(j.running ? "예상 시간 계산 중…" : null);
        }

        // 돌고 있을 때만 촘촘히 — 안 돌면 느긋하게(30초) 확인만 한다
        timer = setTimeout(tick, j.running ? 2_500 : 30_000);
      } catch {
        if (alive) timer = setTimeout(tick, 30_000);
      }
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  // 수집 중이 아니면 그리지 않는다 — 이 패널은 "일하는 모습"만 담당한다
  if (!status?.running) return null;

  const activeIndex = STATIONS.findIndex((s) => s.key === status.phase);
  const pct =
    status.unitsTotal > 0
      ? Math.min(100, Math.round((status.unitsDone / status.unitsTotal) * 100))
      : 0;
  const verb = PHASE_VERB[status.phase ?? ""] ?? "일하는 중";

  return (
    <section className="overflow-hidden rounded-xl border border-blue-200 bg-blue-50/50 dark:border-blue-900/50 dark:bg-blue-950/20">
      {/* 말풍선 — 지금 뭘 하는지 한 문장 */}
      <div className="flex items-center gap-3 px-4 pt-3.5">
        <span className="animate-bounce text-2xl" aria-hidden>
          🤖
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {status.currentItem ? (
              <>
                지금 <b className="text-blue-700 dark:text-blue-300">&ldquo;{status.currentItem}&rdquo;</b>
                {" "}{verb}…
              </>
            ) : (
              <>{verb}…</>
            )}
          </p>
          <p className="text-[11px] text-neutral-500">
            {status.unitsDone.toLocaleString()}/{status.unitsTotal.toLocaleString()}개 처리
            {status.unitsFailed > 0 && ` · 실패 ${status.unitsFailed}`}
            {status.rowsWritten > 0 && ` · 적재 ${status.rowsWritten.toLocaleString()}행`}
            {etaText && ` · ${etaText}`}
          </p>
        </div>
      </div>

      {/* 정거장 — 어느 단계까지 왔는지 */}
      <div className="mt-3 flex items-stretch gap-1 overflow-x-auto px-4">
        {STATIONS.map((s, i) => {
          const isActive = i === activeIndex;
          const isDone = activeIndex >= 0 && i < activeIndex;
          return (
            <div
              key={s.key}
              title={s.desc}
              className={`flex min-w-16 flex-1 flex-col items-center rounded-lg px-1.5 py-2 text-center transition ${
                isActive
                  ? "bg-white shadow-sm ring-2 ring-blue-400 dark:bg-neutral-900 dark:ring-blue-500"
                  : isDone
                    ? "opacity-80"
                    : "opacity-40"
              }`}
            >
              <span className={`text-lg ${isActive ? "animate-pulse" : ""}`} aria-hidden>
                {isDone ? "✅" : s.emoji}
              </span>
              <span className="mt-0.5 text-[10px] font-medium leading-tight">{s.label}</span>
            </div>
          );
        })}
      </div>

      {/* 현 단계 진행 막대 */}
      <div className="mx-4 mt-2.5 h-1.5 overflow-hidden rounded-full bg-blue-100 dark:bg-blue-950/60">
        <div
          className="h-full rounded-full bg-blue-500 transition-all duration-700"
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>

      {/* 최근 처리 피드 — 방금 지나간 키워드들 */}
      {status.events.length > 0 && (
        <div className="mt-2.5 border-t border-blue-100 px-4 py-2 dark:border-blue-900/40">
          <div className="flex flex-wrap gap-1.5">
            {status.events
              .slice()
              .reverse()
              .map((e, i) => (
                <span
                  key={`${e.at}-${e.item}`}
                  className={`rounded-full bg-white px-2 py-0.5 text-[10px] text-neutral-500 dark:bg-neutral-900 ${
                    i === 0 ? "font-medium text-blue-700 dark:text-blue-300" : ""
                  }`}
                >
                  {e.item}
                </span>
              ))}
          </div>
        </div>
      )}
    </section>
  );
}
