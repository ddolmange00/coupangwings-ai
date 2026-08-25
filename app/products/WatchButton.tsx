"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

interface WatchResult {
  ok: boolean;
  started: boolean;
  reason: string;
}

/**
 * [지금 재고 확인] — 등록 상품의 공급사 재고·가격을 즉시 1회 확인한다.
 * 결과 사유는 숨기지 않고 버튼 옆에 남긴다(조용한 성공/실패 금지).
 */
export default function WatchButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);

  const onClick = () => {
    setBusy(true);
    setMsg(null);
    fetch("/api/watch-refresh", { method: "POST" })
      .then((r) => r.json() as Promise<WatchResult>)
      .then((r) => {
        setMsg(r.reason);
        if (r.ok) startTransition(() => router.refresh());
      })
      .catch((e) => setMsg(`재고 확인 요청 실패 — ${String(e)}`))
      .finally(() => setBusy(false));
  };

  const working = busy || pending;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={working}
        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
      >
        {working ? "확인 중…" : "지금 재고 확인"}
      </button>
      {msg && <span className="text-xs text-neutral-500">{msg}</span>}
    </span>
  );
}
