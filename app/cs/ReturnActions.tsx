"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 반품 한 건의 다음 행동 — 상태에 따라 하나만 보인다.
 *   RETURNS_UNCHECKED(반품접수)      → [입고 확인]
 *   VENDOR_WAREHOUSE_CONFIRM(입고완료) → [승인(환불)]  🔴 되돌릴 수 없다 — 확인 다이얼로그 뒤에만
 * 자동 승인 규칙은 없다. 실반품 표본이 0건이라 근거 없는 자동 환불이 된다.
 */
export default function ReturnActions({
  receiptId,
  receiptStatus,
  count,
}: {
  receiptId: number | null;
  receiptStatus: string | null;
  count: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function act(action: "confirm" | "approve") {
    if (!receiptId) return;
    const question =
      action === "confirm"
        ? `접수번호 ${receiptId} — 반품 상품이 실제로 입고됐습니까? 입고 확인 처리합니다.`
        : `접수번호 ${receiptId} — ${count}개 반품을 승인하면 쿠팡이 환불을 진행합니다. 되돌릴 수 없습니다. 진행합니까?`;
    if (!window.confirm(question)) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/returns/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receiptId, action, cancelCount: count }),
      });
      const j = (await r.json()) as { ok: boolean; reason?: string };
      setMsg(j.reason ?? (j.ok ? "완료" : "실패"));
      if (j.ok) router.refresh();
    } catch (error) {
      setMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!receiptId) return <span className="text-xs text-neutral-400">접수번호 없음</span>;
  return (
    <div className="text-right">
      {receiptStatus === "RETURNS_UNCHECKED" && (
        <button type="button" disabled={busy} onClick={() => void act("confirm")} className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs hover:border-neutral-500 disabled:opacity-50 dark:border-neutral-700">
          {busy ? "처리 중…" : "입고 확인"}
        </button>
      )}
      {receiptStatus === "VENDOR_WAREHOUSE_CONFIRM" && (
        <button type="button" disabled={busy} onClick={() => void act("approve")} className="rounded bg-red-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50">
          {busy ? "승인 중…" : `승인(환불) ${count}개`}
        </button>
      )}
      {receiptStatus !== "RETURNS_UNCHECKED" && receiptStatus !== "VENDOR_WAREHOUSE_CONFIRM" && (
        <span className="text-xs text-neutral-400">처리할 것 없음</span>
      )}
      {msg && <p className="mt-1 text-[11px] text-neutral-500">{msg}</p>}
    </div>
  );
}
