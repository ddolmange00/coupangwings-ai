"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type AddState =
  | { phase: "idle" }
  | { phase: "busy" }
  | { phase: "added"; status: string; reason?: string }
  | { phase: "error"; reason: string };

/**
 * 트렌드·직접검색 키워드를 후보로 직행시키는 버튼(설계 B1).
 *
 * 🔴 시드(settings.sourcingSeeds)로 넣으면 다음 전체 수집을 기다려야 한다. 이 버튼은
 *    수요 조회 → watchlist 등록 → 공급 단건 수집(백그라운드)까지 즉시 연결한다.
 * 추가가 끝나면 "심사" 링크로 바뀌어 다음 단계를 가리킨다 — 흐름이 끊기지 않게.
 */
export default function AddCandidateButton({
  keyword,
  size = "sm",
}: {
  keyword: string;
  size?: "sm" | "md";
}) {
  const router = useRouter();
  const [state, setState] = useState<AddState>({ phase: "idle" });
  const [, startTransition] = useTransition();

  const pad =
    size === "sm"
      ? "shrink-0 rounded-md border px-2 py-1 text-[11px] font-medium"
      : "rounded-lg border px-3 py-1.5 text-xs font-medium";

  async function add() {
    setState({ phase: "busy" });
    try {
      const res = await fetch("/api/watch-add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        status?: string;
        totalQc?: number | null;
        reason?: string;
      };
      if (json.ok) {
        setState({
          phase: "added",
          status: json.status ?? "candidate",
          reason:
            json.totalQc != null
              ? `월 노출 ${json.totalQc.toLocaleString("ko-KR")}회 · 공급 확인 중`
              : json.reason,
        });
        startTransition(() => router.refresh());
      } else {
        setState({ phase: "error", reason: json.reason ?? "추가하지 못했습니다" });
      }
    } catch (error) {
      setState({ phase: "error", reason: `요청 실패 — ${String(error)}` });
    }
  }

  if (state.phase === "added") {
    return (
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <Link
          href={`/sourcing/${encodeURIComponent(keyword)}`}
          className="rounded-md bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
        >
          {state.status === "excluded"
            ? "숨긴 키워드"
            : state.status === "existing"
              ? "이미 목록에 있음 · 심사 →"
              : "추가됨 · 심사 →"}
        </Link>
        {state.reason && (
          <span className="max-w-44 truncate text-[10px] text-neutral-400" title={state.reason}>
            {state.reason}
          </span>
        )}
      </span>
    );
  }

  if (state.phase === "error") {
    return (
      <span
        className="max-w-44 shrink-0 truncate text-[11px] text-red-600 dark:text-red-400"
        title={state.reason}
      >
        {state.reason}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void add()}
      disabled={state.phase === "busy"}
      title={`${keyword} — 수요 확인 후 내 후보 목록에 추가합니다`}
      className={`${pad} border-neutral-300 text-neutral-600 transition hover:border-neutral-500 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800`}
    >
      {state.phase === "busy" ? "추가 중…" : "＋ 후보"}
    </button>
  );
}
