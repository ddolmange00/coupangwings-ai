"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { OpsSnapshotResult } from "@/lib/opsLedger";

type Reply = ({ ok: true; joined: boolean } & OpsSnapshotResult) | { ok: false; reason: string };

/**
 * [지금 적재] — 쿠팡 주문·반품·매출을 지금 조회해 원장에 쌓는다(POST /api/ops/snapshot).
 * 조회만 하는 호출이라 확인 다이얼로그는 두지 않는다. 결과(적재 행 수·실패 수)를 버튼 옆에 남기고 화면을 새로 그린다.
 */
export default function SnapshotButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/ops/snapshot", { method: "POST" });
      const reply = (await res.json()) as Reply;
      if (!reply.ok) {
        setMsg({ tone: "error", text: reply.reason });
        return;
      }
      const failed = reply.failures.length;
      const { orders, returns, revenue } = reply.windows;
      setMsg({
        tone: failed > 0 || reply.gaps.length > 0 ? "warn" : "ok",
        text:
          `주문 ${reply.ordersUpserted} · 반품·취소 ${reply.returnsUpserted} · 매출 ${reply.revenueUpserted}행 적재` +
          ` (조회 주문 ${orders}일 · 반품·취소 ${returns}일 · 매출 ${revenue}일)` +
          (failed > 0 ? ` · 실패·잘림 ${failed}건(아래 사유)` : "") +
          (reply.gaps.length > 0 ? ` · 못 메운 구간 ${reply.gaps.length}건` : "") +
          (reply.joined ? " · 진행 중이던 적재 결과" : ""),
      });
      router.refresh();
    } catch (error) {
      setMsg({ tone: "error", text: `적재 요청 실패 — ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setBusy(false);
    }
  }

  const tone = {
    ok: "text-neutral-600 dark:text-neutral-400",
    warn: "text-amber-700 dark:text-amber-400",
    error: "text-red-700 dark:text-red-400",
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        aria-busy={busy}
        className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
      >
        {busy ? "적재 중…" : "지금 적재"}
      </button>
      {msg && (
        <p role="status" className={`max-w-80 text-right text-xs ${tone[msg.tone]}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
