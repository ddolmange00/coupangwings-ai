"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Item {
  vendorItemId: number | null;
  itemName: string;
  salePrice: number | null;
  maximumBuyCount: number | null;
  modelNo: string | null;
}

/**
 * 상품 한 건의 옵션(vendorItemId) 단위 관리 — 가격·재고·판매중지/재개.
 * 옵션ID 는 상품 조회 API 에서만 나오므로 펼칠 때 한 번 읽는다(목록 응답에는 없다 — 실측).
 * 🔴 전부 실계정 변경이다. 확인 다이얼로그를 거쳐 /api/products/item 이 장부(approvals.log)에 남기고 실행한다.
 */
export default function ItemActions({ sellerProductId }: { sellerProductId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    setOpen(true);
    if (items) return;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/products/item?sellerProductId=${encodeURIComponent(sellerProductId)}`, { cache: "no-store" });
      const j = (await r.json()) as { ok: boolean; reason?: string; statusName?: string | null; items?: Item[] };
      if (!j.ok) setError(j.reason ?? "조회 실패");
      else {
        setItems(j.items ?? []);
        setStatus(j.statusName ?? null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  async function act(item: Item, action: "price" | "quantity" | "stop" | "resume") {
    if (!item.vendorItemId) return;
    const body: Record<string, unknown> = { vendorItemId: item.vendorItemId, action };
    let question = "";
    if (action === "price") {
      const raw = window.prompt(`${item.itemName} — 새 판매가(10원 단위)`, String(item.salePrice ?? ""));
      if (raw === null) return;
      const price = Number(raw.replace(/[^\d]/g, ""));
      if (!Number.isFinite(price) || price <= 0) return;
      body.price = price;
      const drop = item.salePrice ? Math.round(((item.salePrice - price) / item.salePrice) * 100) : 0;
      body.force = drop > 50 || drop < -50 ? window.confirm("변경 폭이 50%를 넘습니다. 비율 제한 없이 강제 변경합니까?") : false;
      question = `판매가를 ${(item.salePrice ?? 0).toLocaleString("ko-KR")}원 → ${price.toLocaleString("ko-KR")}원으로 바꿉니다.`;
    } else if (action === "quantity") {
      const raw = window.prompt(`${item.itemName} — 새 재고 수량`, String(item.maximumBuyCount ?? ""));
      if (raw === null) return;
      const quantity = Number(raw.replace(/[^\d]/g, ""));
      if (!Number.isInteger(quantity) || quantity < 0) return;
      body.quantity = quantity;
      question = `재고를 ${quantity}개로 바꿉니다.`;
    } else {
      question = action === "stop" ? `${item.itemName} 판매를 중지합니다. 구매자가 더 이상 살 수 없습니다.` : `${item.itemName} 판매를 재개합니다.`;
    }
    if (!window.confirm(question)) return;
    setBusy(`${item.vendorItemId}:${action}`);
    setMsg(null);
    try {
      const r = await fetch("/api/products/item", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json()) as { ok: boolean; reason?: string };
      setMsg(j.reason ?? (j.ok ? "완료" : "실패"));
      if (j.ok) {
        setItems(null);
        await load();
        router.refresh();
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => void load()} className="text-xs text-[var(--accent-hover)] underline-offset-2 hover:underline">
        옵션 관리
      </button>
    );
  }
  return (
    <div className="mt-1 rounded-lg border border-neutral-200 bg-neutral-50 p-2 text-xs dark:border-neutral-700 dark:bg-neutral-950/50">
      <div className="flex items-center justify-between">
        <span className="font-medium">옵션 {items ? items.length : ""} {status ? `· ${status}` : ""}</span>
        <button type="button" onClick={() => setOpen(false)} className="text-neutral-500 underline-offset-2 hover:underline">접기</button>
      </div>
      {loading && <p className="mt-1 text-neutral-500">불러오는 중…</p>}
      {error && <p className="mt-1 text-red-700 dark:text-red-400">{error}</p>}
      {items && items.length === 0 && <p className="mt-1 text-neutral-500">옵션이 없습니다</p>}
      {items && items.length > 0 && (
        <ul className="mt-1 space-y-1">
          {items.map((it) => (
            <li key={`${it.vendorItemId}-${it.itemName}`} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{it.itemName || "(옵션명 없음)"}{it.modelNo ? ` · ${it.modelNo}` : ""}</span>
              <span className="tabular-nums">{it.salePrice != null ? `${it.salePrice.toLocaleString("ko-KR")}원` : "—"} · 재고 {it.maximumBuyCount ?? "—"}</span>
              {it.vendorItemId ? (
                <span className="flex gap-1">
                  {(["price", "quantity", "stop", "resume"] as const).map((action) => (
                    <button
                      key={action}
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void act(it, action)}
                      className="rounded border border-neutral-300 px-2 py-1 hover:border-neutral-500 disabled:opacity-50 dark:border-neutral-700"
                    >
                      {{ price: "가격", quantity: "재고", stop: "판매중지", resume: "판매재개" }[action]}
                    </button>
                  ))}
                </span>
              ) : (
                <span className="text-neutral-400">옵션ID 없음(임시저장)</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {msg && <p className="mt-1 text-neutral-600 dark:text-neutral-300">{msg}</p>}
    </div>
  );
}
