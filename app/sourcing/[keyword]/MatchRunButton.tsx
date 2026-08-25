"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * 키워드 1건의 상품단위 대조 실행(설계 A3).
 *
 * 🔴 배치 대조는 confirmed 상위 40개 LIMIT 이라 나머지는 영구 "대조 대기"였다.
 *    사용자가 보고 있는 키워드는 이 버튼으로 즉시 대조한다 — 도매꾹 1회+시장가 N회라
 *    보통 30~90초 걸린다. 완료 후 router.refresh() 로 대조표가 다시 읽힌다.
 */
export default function MatchRunButton({ keyword }: { keyword: string }) {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  async function run() {
    setRunning(true);
    setResult(null);
    try {
      const res = await fetch("/api/keyword-match-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        rowsWritten?: number;
        failed?: number;
        reason?: string;
      };
      if (!json.ok) {
        setResult(json.reason ?? "대조 실패");
      } else if ((json.rowsWritten ?? 0) > 0) {
        setResult(`대조 완료 · ${json.rowsWritten}행 저장`);
        startTransition(() => router.refresh());
      } else {
        setResult("짝지을 수 있는 결과가 없습니다 — 사유는 수집 기록에 남았습니다");
        startTransition(() => router.refresh());
      }
    } catch (error) {
      setResult(`요청 실패 — ${String(error)}`);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => void run()}
        disabled={running}
        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium transition hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
        title="이 키워드의 도매꾹 상품과 시장가를 지금 바로 짝짓는다 (보통 30~90초)"
      >
        {running ? (
          <span className="flex items-center gap-2">
            <span className="size-2 animate-pulse rounded-full bg-blue-500" />
            상품단위 대조 실행 중… (30~90초)
          </span>
        ) : (
          "상품단위 대조 실행"
        )}
      </button>
      {result && (
        <span
          className={`text-xs ${
            result.includes("완료")
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-amber-700 dark:text-amber-400"
          }`}
        >
          {result}
        </span>
      )}
    </div>
  );
}
