"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { marketSourceLabel } from "@/lib/marketSources";

interface RefreshOut {
  ok: boolean;
  keyword?: string;
  snapshotDate?: string;
  source?: string | null;
  sampleN?: number;
  median?: number | null;
  low?: number | null;
  high?: number | null;
  segments?: number;
  joined?: boolean;
  reason?: string;
}

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * 키워드 상세 진입 시 시장가 자동 수집.
 *
 * 🔴 화면은 오래전부터 "시장가는 이 화면을 열 때 자동으로 조회합니다"라고 말했지만
 *    그런 코드는 없었다(문구만 있고 동작이 없던 자리). 이 컴포넌트가 그 문구를 참으로 만든다.
 *
 * 오늘 스냅샷이 이미 있으면(marketFresh) 아무것도 하지 않는다 — 화면을 열 때마다
 * 외부 시장가 공급자를 때리지 않는다. 판정은 서버(page.tsx)가 DB 를 보고 한다.
 */
export default function MarketRefresh({
  keyword,
  marketFresh,
}: {
  keyword: string;
  marketFresh: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [note, setNote] = useState<string | null>(null);
  // React 18+ 개발 모드의 이중 마운트로 요청이 두 번 나가지 않게 한다
  const started = useRef(false);

  useEffect(() => {
    if (marketFresh || started.current) return;
    started.current = true;
    let alive = true;
    setState("running");

    void (async () => {
      try {
        const res = await fetch("/api/market-refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keyword }),
        });
        const json = (await res.json()) as RefreshOut;
        if (!alive) return;
        if (!json.ok) {
          setState("failed");
          setNote(json.reason ?? "시장가 수집 실패");
          return;
        }
        setState("done");
        setNote(
          `${marketSourceLabel(json.source ?? "시장가")} · 표본 ${won(json.sampleN ?? 0)}건` +
            (json.median != null ? ` · 중앙 ${won(json.median)}원` : ""),
        );
        // 서버 컴포넌트가 방금 쓴 행을 다시 읽게 한다 — 쓰고도 화면이 안 바뀌면 안 한 것과 같다
        router.refresh();
      } catch (error) {
        if (alive) {
          setState("failed");
          setNote(`시장가 수집 요청 실패 — ${String(error)}`);
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [keyword, marketFresh, router]);

  // marketFresh 면 effect 가 돌지 않아 idle 로 남는다 → 아무것도 그리지 않는다.
  // 수집 후 router.refresh() 로 서버가 fresh 로 바뀌어도 이 상태는 남아 결과를 계속 말해준다.
  if (state === "idle") return null;

  if (state === "running") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-xs text-blue-900 dark:border-blue-800/50 dark:bg-blue-950/30 dark:text-blue-300">
        <span className="size-2 shrink-0 animate-pulse rounded-full bg-blue-500" />
        <span>오늘 시장가가 아직 없어 지금 조회하고 있습니다 — 결과가 오면 아래 값이 채워집니다</span>
      </div>
    );
  }

  if (state === "failed") {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-400">
        시장가 자동 조회 실패 — {note}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
      오늘 시장가를 방금 수집해 저장했습니다 — {note}
    </div>
  );
}
