"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const won = (n: number) => n.toLocaleString("ko-KR");

export interface ReviewItem {
  shipmentBoxId: number;
  orderId: number | null;
  orderedAt: string | null;
  ordererName: string | null;
  productName: string;
  /** 원가 장부 키 — vendorItemId 문자열 */
  costKey: string | null;
  qty: number;
  salesPrice: number;
  /** 내 상품 목록에서 찾은 상태(판매중·승인대기 등). null = 매칭 실패 */
  productStatus: string | null;
  /** 예상 수익(원). null = 원가 미입력이라 **계산하지 않음** */
  margin: number | null;
  marginRate: number | null;
  cost: number | null;
  /** 승인 버튼을 막는 사유. null 이면 누를 수 있다 */
  blockedReason: string | null;
  snapshot: unknown;
}

/**
 * 주문 한 건 = 검토 데이터 + 승인 버튼.
 *
 * 🔴 자동 접수 금지(대표님 2026-08-03). 셀러가 **내 상품 상태와 예상 수익을 보고**
 *    누르는 순간에만 전환한다. 적자 주문을 모르고 접수하는 것을 막는 것이 이 화면의 목적이다.
 */
export default function ApprovalRow({ item }: { item: ReviewItem }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [editCost, setEditCost] = useState(false);
  const [costVal, setCostVal] = useState("");
  const [shipVal, setShipVal] = useState("0");

  const approve = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/orders/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shipmentBoxId: item.shipmentBoxId,
          orderId: item.orderId,
          snapshot: item.snapshot,
        }),
      });
      const j = (await res.json()) as { ok: boolean; reason?: string };
      setMsg(j.reason ?? (j.ok ? "전환 완료" : "전환 실패"));
      if (j.ok) {
        setDone(true);
        router.refresh();
      }
    } catch (e) {
      setMsg(`요청 실패 — ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const saveCost = async () => {
    if (!item.costKey) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/costs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: item.costKey,
          cost: Number(costVal),
          shipping: Number(shipVal),
          name: item.productName,
        }),
      });
      const j = (await res.json()) as { ok: boolean; reason?: string };
      if (!j.ok) setMsg(j.reason ?? "저장 실패");
      else {
        setEditCost(false);
        router.refresh();
      }
    } catch (e) {
      setMsg(`저장 실패 — ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr className={done ? "opacity-50" : ""}>
      <td className="px-4 py-3 align-top">
        <div className="max-w-64 truncate text-sm font-medium" title={item.productName}>
          {item.productName}
        </div>
        <div className="mt-0.5 text-[11px] text-neutral-400">
          {item.orderId ?? "—"} · {item.orderedAt?.replace("T", " ").slice(0, 16) ?? "—"} ·{" "}
          {item.ordererName ?? "—"}
        </div>
      </td>

      <td className="px-4 py-3 text-right align-top tabular-nums">
        {item.qty}개
        <div className="text-[11px] text-neutral-500">{won(item.salesPrice)}원</div>
      </td>

      {/* 내 상품 상태 — 재고 0·판매중지 주문을 모르고 받는 것을 막는다 */}
      <td className="px-4 py-3 text-center align-top">
        {item.productStatus ? (
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
            {item.productStatus}
          </span>
        ) : (
          <span
            className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-500 dark:bg-neutral-800"
            title="상품 목록 50건 안에서 못 찾았습니다"
          >
            매칭 안 됨
          </span>
        )}
      </td>

      {/* 예상 수익 — 원가가 없으면 지어내지 않는다 */}
      <td className="px-4 py-3 text-right align-top">
        {item.margin != null ? (
          <>
            <span
              className={`font-semibold tabular-nums ${
                item.margin > 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-rose-600 dark:text-rose-400"
              }`}
            >
              {item.margin > 0 ? "+" : ""}
              {won(item.margin)}원
            </span>
            <div className="text-[11px] text-neutral-500">
              {item.marginRate != null && `${(item.marginRate * 100).toFixed(0)}%`} · 원가{" "}
              {won(item.cost ?? 0)}원
            </div>
          </>
        ) : editCost ? (
          <div className="flex flex-col items-end gap-1">
            <div className="flex items-center gap-1">
              <input
                type="number"
                value={costVal}
                onChange={(e) => setCostVal(e.target.value)}
                placeholder="매입가"
                autoFocus
                className="w-20 rounded border border-neutral-300 px-1.5 py-0.5 text-right text-xs tabular-nums dark:border-neutral-700 dark:bg-neutral-950"
              />
              <input
                type="number"
                value={shipVal}
                onChange={(e) => setShipVal(e.target.value)}
                placeholder="배송비"
                className="w-16 rounded border border-neutral-300 px-1.5 py-0.5 text-right text-xs tabular-nums dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={saveCost}
                disabled={busy}
                className="rounded bg-neutral-900 px-2 py-0.5 text-[11px] text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
              >
                저장
              </button>
              <button
                type="button"
                onClick={() => setEditCost(false)}
                className="rounded border border-neutral-300 px-2 py-0.5 text-[11px] text-neutral-500 dark:border-neutral-700"
              >
                취소
              </button>
            </div>
          </div>
        ) : (
          <div className="text-right">
            <span className="text-[11px] text-neutral-500">원가 미입력 — 계산 불가</span>
            {item.costKey && (
              <button
                type="button"
                onClick={() => setEditCost(true)}
                className="ml-1 rounded px-1 text-[11px] text-blue-600 underline dark:text-blue-400"
              >
                입력
              </button>
            )}
          </div>
        )}
      </td>

      <td className="px-4 py-3 text-right align-top">
        <button
          type="button"
          onClick={approve}
          disabled={busy || done || Boolean(item.blockedReason)}
          title={item.blockedReason ?? "상품준비중으로 전환합니다"}
          className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-40 dark:bg-white dark:text-neutral-900"
        >
          {done ? "전환됨" : busy ? "처리 중…" : "승인"}
        </button>
        {(msg || item.blockedReason) && (
          <p className="mt-1 max-w-48 break-words text-right text-[11px] leading-snug text-amber-700 dark:text-amber-400">
            {msg ?? item.blockedReason}
          </p>
        )}
      </td>
    </tr>
  );
}
