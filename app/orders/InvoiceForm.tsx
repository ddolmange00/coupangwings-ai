"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export interface InvoiceTarget {
  shipmentBoxId: number;
  orderId: number | null;
  vendorItemId: number | null;
  productName: string;
  qty: number;
  orderedAt: string | null;
}

/** 공식 택배사 코드표 중 주요 10곳 — lib/coupangOps.ts COURIER_CODES 와 같은 값(서버가 다시 검증한다). */
const COURIERS = [
  ["CJGLS", "CJ대한통운"],
  ["HANJIN", "한진택배"],
  ["HYUNDAI", "롯데택배"],
  ["EPOST", "우체국"],
  ["KGB", "로젠택배"],
  ["KDEXP", "경동택배"],
  ["DAESIN", "대신택배"],
  ["HDEXP", "합동택배"],
  ["ILYANG", "일양택배"],
  ["CVS", "CVS택배"],
] as const;

/**
 * 송장 등록 — 상품준비중 주문 한 건. 위탁이라 송장은 도매처(도매매 주문 내역)에서 받아 사람이 넣는다.
 * 🔴 6개월 안에 같은 번호를 다시 넣으면 쿠팡이 중복 오류를 낸다 — 확인 다이얼로그 뒤에만 보낸다.
 */
export default function InvoiceForm({ item }: { item: InvoiceTarget }) {
  const router = useRouter();
  const [courier, setCourier] = useState<string>("CJGLS");
  const [invoice, setInvoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit() {
    if (!item.orderId || !item.vendorItemId) return;
    const number = invoice.replace(/[\s-]/g, "");
    if (!/^\d{8,16}$/.test(number)) {
      setMsg("송장번호는 숫자 8~16자리여야 합니다");
      return;
    }
    if (!window.confirm(`주문 ${item.orderId} · ${item.productName.slice(0, 30)}\n${COURIERS.find(([c]) => c === courier)?.[1]} ${number}\n\n이 송장을 등록합니다. 같은 번호는 6개월 안에 다시 쓸 수 없습니다.`)) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/orders/invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipmentBoxId: item.shipmentBoxId, orderId: item.orderId, vendorItemId: item.vendorItemId, deliveryCompanyCode: courier, invoiceNumber: number }),
      });
      const j = (await r.json()) as { ok: boolean; reason?: string };
      setMsg(j.reason ?? (j.ok ? "등록됨" : "실패"));
      if (j.ok) {
        setDone(true);
        router.refresh();
      }
    } catch (error) {
      setMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const blocked = !item.orderId ? "주문번호 없음" : !item.vendorItemId ? "발주서에 옵션ID(vendorItemId)가 없어 API 로 올릴 수 없습니다 — Wing 에서 등록하십시오" : null;

  return (
    <tr>
      <td className="px-4 py-2.5">
        <div className="text-sm">{item.productName}</div>
        <div className="text-xs text-neutral-500">
          주문 {item.orderId ?? "—"} · 박스 {item.shipmentBoxId} · {item.qty}개 · {item.orderedAt?.replace("T", " ").slice(0, 16) ?? ""}
        </div>
      </td>
      <td className="px-4 py-2.5">
        {blocked ? (
          <span className="text-xs text-amber-700 dark:text-amber-400">{blocked}</span>
        ) : done ? (
          <span className="text-xs text-emerald-700 dark:text-emerald-400">{msg}</span>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <select value={courier} onChange={(e) => setCourier(e.target.value)} className="min-h-11 rounded border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900" aria-label="택배사">
              {COURIERS.map(([code, name]) => (
                <option key={code} value={code}>{name}</option>
              ))}
            </select>
            <input
              value={invoice}
              onChange={(e) => setInvoice(e.target.value)}
              placeholder="송장번호"
              inputMode="numeric"
              className="min-h-11 w-44 rounded border border-neutral-300 bg-white px-2 font-mono text-sm dark:border-neutral-700 dark:bg-neutral-900"
              aria-label="송장번호"
            />
            <button type="button" disabled={busy || !invoice.trim()} onClick={() => void submit()} className="min-h-11 rounded-lg bg-[var(--accent)] px-3 text-sm font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
              {busy ? "등록 중…" : "송장 등록"}
            </button>
            {msg && <span className="text-xs text-neutral-500">{msg}</span>}
          </div>
        )}
      </td>
    </tr>
  );
}
