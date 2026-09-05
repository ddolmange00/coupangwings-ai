"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface DraftPayload {
  ok: boolean;
  draft?: string;
  needsReview?: boolean;
  warnings?: string[];
  provider?: "ollama" | "anthropic";
  model?: string;
  reason?: string;
}

/**
 * 문의 한 건 = AI 초안 → 사람이 고침 → [쿠팡에 전송].
 *
 * 🔴 전송은 **사람이 마지막으로 읽고 누른 문장**만 나간다. AI 초안을 자동으로 보내는 경로는 없다 —
 *    답변은 한 문의에 1회뿐이고 되돌릴 수 없다(공식 명세). needsReview 가 켜진 초안은 전송 전 확인 문구를 한 번 더 띄운다.
 */
export default function CsDraftRow({
  inquiryId,
  productName,
  inquiryText,
}: {
  inquiryId: number | string | null;
  productName: string;
  inquiryText: string;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DraftPayload | null>(null);
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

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
      const next = payload.ok ? payload : { ok: false, reason: payload.reason ?? `초안 생성 실패 (${response.status})` };
      setResult(next);
      if (next.ok && next.draft) setText(next.draft);
    } catch (error) {
      setResult({ ok: false, reason: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  }

  async function copy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function send() {
    if (!inquiryId || !text.trim()) return;
    const warn = result?.needsReview ? "\n\n⚠️ AI 가 '사실 확인 필요'로 표시한 초안입니다. 재고·배송일·환불 여부를 직접 확인했습니까?" : "";
    if (!window.confirm(`이 문장을 쿠팡 고객문의에 답변으로 전송합니다. 한 번 보내면 되돌릴 수 없습니다.${warn}\n\n${text.slice(0, 300)}`)) return;
    setSending(true);
    setSent(null);
    try {
      const r = await fetch("/api/cs/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inquiryId, content: text }),
      });
      const j = (await r.json()) as { ok: boolean; reason?: string };
      setSent(j.reason ?? (j.ok ? "전송됨" : "전송 실패"));
      if (j.ok) router.refresh();
    } catch (error) {
      setSent(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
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
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={5}
                className="w-full rounded border border-neutral-300 bg-white p-2 text-sm leading-relaxed dark:border-neutral-700 dark:bg-neutral-900"
                aria-label="답변 내용 — 고쳐서 보낼 수 있습니다"
              />
              {result.warnings && result.warnings.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-amber-700 dark:text-amber-400">
                  {result.warnings.map((warning, index) => (
                    <li key={`${warning}-${index}`}>· {warning}</li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
                <span>
                  {result.needsReview ? "전송 전 사실 확인 필요" : "전송 전 문구 확인 필요"}
                  {result.provider ? ` · ${result.provider === "ollama" ? "로컬" : "Claude"} ${result.model ?? ""}` : ""}
                </span>
                <span className="flex items-center gap-3">
                  <button type="button" onClick={() => void copy()} className="underline underline-offset-2">
                    {copied ? "복사됨" : "복사"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void send()}
                    disabled={sending || !inquiryId || !text.trim()}
                    title={inquiryId ? "사람이 확인한 이 문장을 쿠팡에 답변으로 보냅니다" : "문의 ID 가 없어 전송할 수 없습니다"}
                    className="rounded bg-[var(--accent)] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    {sending ? "전송 중…" : "쿠팡에 전송"}
                  </button>
                </span>
              </div>
              {sent && <p className="mt-2 text-xs text-neutral-600 dark:text-neutral-300">{sent}</p>}
            </>
          ) : (
            <p className="text-xs text-red-700 dark:text-red-400">{result.reason ?? "초안을 만들지 못했습니다"}</p>
          )}
        </div>
      )}
    </div>
  );
}
