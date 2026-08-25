"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 키워드 상세 진입 시 도매꾹 quick(공급) 자동조회 — 설계 A2.
 *
 * 🔴 "매입처는 이 화면을 열면 자동으로 조회합니다"가 문구로만 존재했다(MarketRefresh 와 같은 병).
 *    오늘 supply_daily 스냅샷이 이미 있으면 아무것도 하지 않는다 — 화면을 열 때마다
 *    외부 API를 때리지 않는다. quick(HTTP)만 자동이고 Chrome 크롤 full 은 수동 유지(D2).
 */
export default function SupplyAutoQuick({
  keyword,
  suppliedToday,
}: {
  keyword: string;
  suppliedToday: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "running" | "done" | "failed">("idle");
  const [note, setNote] = useState<string | null>(null);
  // React 18+ 개발 모드 이중 마운트로 요청이 두 번 나가지 않게 한다
  const started = useRef(false);

  useEffect(() => {
    if (suppliedToday || started.current) return;
    started.current = true;
    let alive = true;
    setState("running");

    void (async () => {
      try {
        const res = await fetch("/api/supply-refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keyword }),
        });
        const json = (await res.json()) as {
          ok: boolean;
          reason?: string;
        };
        if (!alive) return;
        if (!json.ok) {
          setState("failed");
          setNote(json.reason ?? "도매꾹 조회 실패");
          return;
        }
        setState("done");
        setNote("도매꾹 공급 스냅샷을 저장했습니다 — 아래 매입처 후보에서 실시간 값을 볼 수 있습니다");
        // 서버 컴포넌트가 방금 쓴 행을 다시 읽게 한다 — 쓰고도 화면이 안 바뀌면 안 한 것과 같다
        router.refresh();
      } catch (error) {
        if (alive) {
          setState("failed");
          setNote(`도매꾹 조회 요청 실패 — ${String(error)}`);
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [keyword, suppliedToday, router]);

  if (state === "idle") return null;

  if (state === "running") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-xs text-blue-900 dark:border-blue-800/50 dark:bg-blue-950/30 dark:text-blue-300">
        <span className="size-2 shrink-0 animate-pulse rounded-full bg-blue-500" />
        <span>오늘 매입처 조회가 없어 도매꾹을 지금 확인합니다 — 결과가 오면 아래 값이 채워집니다</span>
      </div>
    );
  }

  if (state === "failed") {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-400">
        매입처 자동 조회 실패 — {note}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
      방금 도매꾹을 조회해 저장했습니다 — {note}
    </div>
  );
}
