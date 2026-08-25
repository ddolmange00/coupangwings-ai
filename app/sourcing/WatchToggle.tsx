"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

type WatchState = "starred" | "excluded";

/**
 * 사용자 판단(별표·숨김) 토글.
 *
 * 🔴 낙관적 업데이트를 하지 않는다 — 서버(db)가 SSOT 이고, 저장 결과는 router.refresh() 로
 *    서버 컴포넌트가 다시 읽게 만든다. 실패하면 사유를 그대로 보여준다(조용한 실패 금지).
 * starred 키워드는 다음 수집의 공급·대조 타깃에 포함되고, excluded 는 모든 타깃에서 배제된다.
 */
export default function WatchToggle({
  keyword,
  status,
  size = "md",
}: {
  keyword: string;
  /** 현재 watchlist.status — 없으면 아직 판단 없음 */
  status?: string | null;
  size?: "sm" | "md";
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<string | null>(null);

  const starred = status === "starred";
  const excluded = status === "excluded";
  const btn =
    size === "sm"
      ? "rounded px-1.5 py-0.5 text-[11px]"
      : "rounded-md px-2 py-1 text-xs";

  async function save(next: "starred" | "excluded" | "candidate") {
    setBusy(true);
    setReason(null);
    try {
      const res = await fetch("/api/watch-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword, status: next }),
      });
      const json = (await res.json()) as { ok: boolean; reason?: string };
      if (!json.ok) setReason(json.reason ?? "저장하지 못했습니다");
      else {
        setReason(null);
        startTransition(() => router.refresh());
      }
    } catch (error) {
      setReason(`저장 요청 실패 — ${String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      {!excluded && (
        <button
          type="button"
          disabled={busy || pending}
          onClick={() => void save(starred ? "candidate" : "starred")}
          aria-pressed={starred}
          title={starred ? "별표 해제" : "확정 후보로 별표 — 다음 수집에도 계속 추적합니다"}
          className={`${btn} font-medium transition disabled:opacity-50 ${
            starred
              ? "bg-amber-100 text-amber-800 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/60"
              : "border border-neutral-300 text-neutral-500 hover:border-neutral-400 dark:border-neutral-700 dark:text-neutral-400"
          }`}
        >
          ★ {starred ? "확정됨" : "별표"}
        </button>
      )}
      <button
        type="button"
        disabled={busy || pending}
        onClick={() => void save(excluded ? "candidate" : "excluded")}
        title={excluded ? "숨김 해제" : "이 키워드 숨기기 — 수집 대상에서 배제합니다"}
        className={`${btn} transition disabled:opacity-50 ${
          excluded
            ? "border border-neutral-400 text-neutral-600 dark:border-neutral-600 dark:text-neutral-300"
            : "text-neutral-400 underline-offset-2 hover:text-neutral-700 hover:underline dark:hover:text-neutral-300"
        }`}
      >
        {excluded ? "숨김 해제" : "숨기기"}
      </button>
      {reason && (
        <span className="max-w-40 truncate text-[10px] text-red-600 dark:text-red-400" title={reason}>
          {reason}
        </span>
      )}
    </span>
  );
}
