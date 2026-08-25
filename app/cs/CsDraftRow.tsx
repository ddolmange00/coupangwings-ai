"use client";

import { useState } from "react";

interface DraftPayload {
  ok: boolean;
  draft?: string;
  needsReview?: boolean;
  warnings?: string[];
  provider?: "ollama" | "anthropic";
  model?: string;
  reason?: string;
}

export default function CsDraftRow({
  productName,
  inquiryText,
}: {
  productName: string;
  inquiryText: string;
}) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DraftPayload | null>(null);
  const [copied, setCopied] = useState(false);

  async function generate() {
    setLoading(true);
    setCopied(false);
    setResult(null);
    try {
      const response = await fetch("/api/cs-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productName, inquiryText }),
      });
      const payload = (await response.json()) as DraftPayload;
      setResult(payload.ok ? payload : { ok: false, reason: payload.reason ?? `초안 생성 실패 (${response.status})` });
    } catch (error) {
      setResult({ ok: false, reason: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  }

  async function copy() {
    if (!result?.draft) return;
    try {
      await navigator.clipboard.writeText(result.draft);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="min-w-32 text-right">
      <button
        type="button"
        onClick={() => void generate()}
        disabled={loading || !inquiryText.trim()}
        className="rounded bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
      >
        {loading ? "초안 생성 중…" : result?.ok ? "다시 생성" : "AI 초안"}
      </button>

      {result && (
        <div className="mt-2 w-[min(34rem,75vw)] rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-left dark:border-neutral-700 dark:bg-neutral-950/50">
          {result.ok && result.draft ? (
            <>
              <p className="whitespace-pre-wrap text-sm leading-relaxed">{result.draft}</p>
              {result.warnings && result.warnings.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-amber-700 dark:text-amber-400">
                  {result.warnings.map((warning, index) => <li key={`${warning}-${index}`}>· {warning}</li>)}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
                <span>
                  {result.needsReview ? "전송 전 사실 확인 필요" : "전송 전 문구 확인 필요"}
                  {result.provider ? ` · ${result.provider === "ollama" ? "로컬" : "Claude"} ${result.model ?? ""}` : ""}
                </span>
                <button type="button" onClick={() => void copy()} className="underline underline-offset-2">
                  {copied ? "복사됨" : "초안 복사"}
                </button>
              </div>
            </>
          ) : (
            <p className="text-xs text-red-700 dark:text-red-400">{result.reason ?? "초안을 만들지 못했습니다"}</p>
          )}
        </div>
      )}
    </div>
  );
}
