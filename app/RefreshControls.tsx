"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

interface RefreshResult {
  ok: boolean;
  started: boolean;
  reason: string;
  previousError?: string;
}

interface RunStatus {
  ok: boolean;
  running: boolean;
  finishedAt: string | null;
  tier: string | null;
  seedsTotal: number;
  seedsOk: number;
  phase: string | null;
  unitsTotal: number;
  unitsDone: number;
  unitsFailed: number;
  reason?: string;
  previousError?: string | null;
  refreshVersion?: number;
  scopeFocus?: string | null;
}

const TIER_KO: Record<string, string> = {
  keywords: "수요 키워드",
  keywords_branch: "선택 분기 수요",
  watchlist: "후보 선별",
  supply: "도매 공급",
  market: "시장가",
  category: "카테고리 분류",
  match: "상품 대조",
  signals: "변화 신호",
};

/**
 * 명시적으로 시작한 소싱 수집의 상태만 감시한다.
 * 페이지 진입이 광고 키워드 수집을 시작하면 탐색과 데이터 생성의 경계가 무너지고 API 호출도
 * 예고 없이 발생한다. 실행은 소싱 상단의 `최신 수집` 버튼에서만 시작한다.
 */
export function AutoRefresh() {
  const router = useRouter();
  const [note, setNote] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [tier, setTier] = useState<string | null>(null);
  const [scopeFocus, setScopeFocus] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let alive = true;
    let seenRefreshVersion = 0;
    let wasRunning = false;

    const poll = async () => {
      try {
        const s = (await (await fetch("/api/refresh")).json()) as RunStatus;
        if (!alive) return;
        setRunning(s.running);
        setTier(s.phase ?? s.tier);
        setScopeFocus(s.scopeFocus ?? null);
        setProgress(s.unitsTotal > 0 ? { done: s.unitsDone, total: s.unitsTotal } : null);
        if (s.previousError) setNote(s.previousError);
        if (s.running && (s.refreshVersion ?? 0) > seenRefreshVersion) {
          seenRefreshVersion = s.refreshVersion ?? 0;
          router.refresh();
        }
        if (!s.running) {
          // 이 화면이 실제로 실행 중 상태를 봤을 때만 완료 재렌더를 건다.
          if (wasRunning) router.refresh();
          return false;
        }
        wasRunning = true;
      } catch {
        /* 폴링 실패는 배너만 사라지게 두고 화면을 막지 않는다 */
      }
      return true;
    };

    const start = async () => {
      // 다른 화면에서 명시적으로 시작한 실행도 배너로 이어서 보여준다.
      if (await poll()) {
        const id = setInterval(async () => {
          if (!alive || !(await poll())) clearInterval(id);
        }, 15_000);
      }
    };
    void start();

    return () => {
      alive = false;
    };
  }, [router]);

  if (!note && !running) return null;

  return (
    <div className="mx-6 mt-2 space-y-1.5">
      {running && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs text-blue-900 dark:border-blue-800/50 dark:bg-blue-950/30 dark:text-blue-300">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-blue-500" />
          <span>
            {scopeFocus ? `‘${scopeFocus}’ 분기` : "명시적 갱신"} — 키워드·카테고리 신호 수집 중
            {tier ? ` (${TIER_KO[tier] ?? tier})` : ""}
            {progress ? ` · ${progress.done.toLocaleString()}/${progress.total.toLocaleString()}` : ""}
            {" "}· 상품 가격은 최종 키워드를 선택할 때 조회합니다
          </span>
          <Link href="/sourcing" className="ml-auto shrink-0 font-medium underline">
            진행 보기 →
          </Link>
        </div>
      )}
      {note && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-400">
          {note}
        </p>
      )}
    </div>
  );
}

/**
 * "최신" 버튼.
 *
 * mode="collect" — 전체 소싱 파이프라인을 강제 실행한다. /sourcing 전용.
 * mode="coupang" — 그 화면(scope)의 **쿠팡 캐시만** 비우고 다시 렌더한다.
 *
 * 🔴 mode="reload"(router.refresh 만 호출)는 없앴다. 캐시를 도입한 뒤로는
 *    재렌더만 해봤자 캐시가 그대로라 **아무것도 갱신되지 않기** 때문이다.
 *    반드시 무효화 → 재렌더 순서여야 한다.
 */
export function RefreshButton({
  mode,
  scope,
  label = "최신 정보 불러오기",
}: {
  mode: "collect" | "coupang";
  /** mode="coupang" 일 때 필수 — 무효화할 화면 단위 */
  scope?: string;
  label?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "collect" || !collecting) return;
    let alive = true;
    const poll = async () => {
      try {
        const status = (await (await fetch("/api/refresh")).json()) as RunStatus;
        if (!alive) return;
        if (!status.running) {
          setCollecting(false);
          setMsg(status.previousError || "전체 소싱 갱신이 끝났습니다");
          startTransition(() => router.refresh());
          return;
        }
        const phase = TIER_KO[status.phase ?? status.tier ?? ""] ?? status.phase ?? status.tier ?? "수집";
        setMsg(
          `${phase} ${status.unitsDone.toLocaleString()}/${status.unitsTotal.toLocaleString()}` +
            (status.unitsFailed ? ` · 실패 ${status.unitsFailed.toLocaleString()}` : ""),
        );
      } catch (error) {
        if (alive) setMsg(`진행 상태 확인 실패 — ${String(error)}`);
      }
    };
    void poll();
    const id = setInterval(poll, 5_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [collecting, mode, router]);

  const onClick = () => {
    setMsg(null);
    setBusy(true);

    if (mode === "coupang") {
      fetch(`/api/coupang-refresh?scope=${encodeURIComponent(scope ?? "")}`, { method: "POST" })
        .then((r) => r.json() as Promise<{ ok: boolean; reason?: string }>)
        .then((r) => {
          if (!r.ok) {
            // 무효화가 실패했으면 재렌더해봐야 옛 데이터다 — 조용히 넘어가지 않는다
            setMsg(r.reason ?? "갱신 실패");
            return;
          }
          startTransition(() => router.refresh());
        })
        .catch((e) => setMsg(`갱신 요청 실패 — ${String(e)}`))
        .finally(() => setBusy(false));
      return;
    }

    fetch("/api/refresh", { method: "POST" })
      .then((r) => r.json() as Promise<RefreshResult>)
      .then((r) => {
        setMsg(r.previousError ?? r.reason);
        if (r.ok) setCollecting(true);
        startTransition(() => router.refresh());
      })
      .catch((e) => setMsg(`갱신 요청 실패 — ${String(e)}`))
      .finally(() => setBusy(false));
  };

  const working = busy || pending || collecting;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={working}
        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
      >
        {working ? "갱신 중…" : label}
      </button>
      {msg && <span className="text-xs text-neutral-500">{msg}</span>}
    </span>
  );
}
