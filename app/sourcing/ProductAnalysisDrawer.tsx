"use client";

import { useEffect, useState } from "react";
import {
  isOverseasDiscoveryPlatform,
  type SourceItem,
} from "@/lib/multiSource";
import ProductAnalysisWorkspace from "./product/[platform]/[id]/ProductAnalysisWorkspace";
import OverseasDiscoveryWorkspace from "./product/[platform]/[id]/OverseasDiscoveryWorkspace";

type Snapshot = {
  item: SourceItem;
  firstSeen: string;
  lastSeen: string;
};

type State =
  | { status: "loading" }
  | { status: "ready"; snapshot: Snapshot }
  | { status: "error"; reason: string };

export default function ProductAnalysisDrawer({
  keyword,
  item,
  onClose,
}: {
  keyword: string;
  item: SourceItem;
  onClose: () => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      keyword,
      platform: item.platform,
      id: item.id,
    });
    setState({ status: "loading" });
    void fetch(`/api/source-product?${params}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json()) as
          | { ok: true; snapshot: Snapshot }
          | { ok: false; reason: string };
        if (!response.ok || !payload.ok) {
          throw new Error("reason" in payload ? payload.reason : `조회 실패 (${response.status})`);
        }
        setState({ status: "ready", snapshot: payload.snapshot });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            status: "error",
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => controller.abort();
  }, [item.id, item.platform, keyword]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  return (
    <aside
      role="dialog"
      aria-modal="true"
      aria-label="상품 분석"
      className="fixed inset-y-0 right-0 z-[70] w-full overscroll-contain overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--background)] shadow-[-18px_0_50px_rgba(15,35,30,0.12)] md:max-w-[72rem]"
    >
      <div className="sticky top-0 z-20 flex min-h-14 items-center justify-between border-b border-[var(--border-subtle)] bg-white/95 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur dark:bg-neutral-950/95">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--accent)]">
            PRODUCT ANALYSIS
          </p>
          <p className="truncate text-xs text-[var(--text-secondary)]">
            {keyword} › {item.title}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="grid size-11 shrink-0 place-items-center border-l border-[var(--border-subtle)] text-xl text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--foreground)]"
          aria-label="상품 분석 닫기"
        >
          ×
        </button>
      </div>

      <div className="mx-auto w-full max-w-7xl p-4 sm:p-6">
        {state.status === "loading" && (
          <p className="py-16 text-center text-sm text-[var(--text-secondary)]">
            상품 분석을 불러오고 있습니다…
          </p>
        )}
        {state.status === "error" && (
          <div className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {state.reason}
          </div>
        )}
        {state.status === "ready" &&
          (isOverseasDiscoveryPlatform(state.snapshot.item.platform) ? (
            <OverseasDiscoveryWorkspace keyword={keyword} snapshot={state.snapshot} />
          ) : (
            <ProductAnalysisWorkspace keyword={keyword} snapshot={state.snapshot} />
          ))}
      </div>
    </aside>
  );
}
