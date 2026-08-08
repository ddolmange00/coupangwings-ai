"use client";

import { useState } from "react";

/**
 * AI 상담 진입점 — 체크 상태 + 메모 + 플레이북 요약을 컨텍스트로 넘긴다.
 *
 * 🔴 핵심은 버튼이 아니라 **데이터 구조**다(대표님 요구). /api/growth·/api/notes 가
 *    내려주는 JSON 을 그대로 프롬프트에 싣기 때문에, DIFY·로컬 LLM 으로 갈아끼워도
 *    같은 입력을 그대로 먹일 수 있다.
 */
export default function Consult({ hasKey }: { hasKey: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const ask = async () => {
    setBusy(true);
    setErr(null);
    try {
      // 상담 컨텍스트를 여기서 조립한다 — 화면 포맷이 아니라 의미 단위 그대로
      const [g, n] = await Promise.all([
        fetch("/api/growth").then((r) => r.json()),
        fetch("/api/notes").then((r) => r.json()),
      ]);
      const done = Object.entries((g?.checked ?? {}) as Record<string, boolean>)
        .filter(([, v]) => v)
        .map(([k]) => k);
      const memo = ((n?.notes ?? []) as { text: string; tag: string }[])
        .slice(0, 20)
        .map((x) => `- ${x.tag ? `[${x.tag}] ` : ""}${x.text}`)
        .join("\n");

      const q =
        `아래는 내 위탁판매 사업의 성장 로드맵 진행 상태와 메모다.\n\n` +
        `완료한 항목(${done.length}개): ${done.join(", ") || "없음"}\n\n` +
        `내 메모:\n${memo || "(없음)"}\n\n` +
        `이 상태에서 다음에 해야 할 일을 우선순위대로 3가지만, 각각 왜 지금인지와 함께 ` +
        `구체적으로 알려줘. <데이터>에 없는 것은 없다고 말하고 지어내지 마.`;

      const res = await fetch("/api/partner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: q }] }),
      });
      const raw = await res.text();
      if (!res.ok) {
        setErr(`상담 실패 (${res.status}) — ${raw.slice(0, 300)}`);
        return;
      }
      let out = raw;
      try {
        const j = JSON.parse(raw) as { text?: string; content?: string; reason?: string };
        out = j.text ?? j.content ?? j.reason ?? raw;
      } catch {
        /* 평문 그대로 */
      }
      setText(out);
    } catch (e) {
      setErr(`상담 실패 — ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="text-sm font-semibold">이 데이터로 상담하기</h2>
      <p className="mt-1 text-xs text-neutral-500">
        로드맵 체크 상태 · 내 메모 · 조사 요약을 컨텍스트로 넘겨 &ldquo;지금 뭘 할지&rdquo;를 묻습니다.
      </p>

      {!hasKey ? (
        <p className="mt-3 rounded-lg bg-neutral-100 px-3 py-2 text-xs leading-relaxed text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
          <code className="rounded bg-white px-1 dark:bg-neutral-900">ANTHROPIC_API_KEY</code> 를{" "}
          <code className="rounded bg-white px-1 dark:bg-neutral-900">.env</code> 에 넣으면
          활성화됩니다 — 추후 로컬 LLM 연결 예정입니다. 상담에 쓰는 데이터(체크 상태·메모)는
          이미 <code className="rounded bg-white px-1 dark:bg-neutral-900">data/growth.json</code> ·{" "}
          <code className="rounded bg-white px-1 dark:bg-neutral-900">data/notes.json</code> 에
          그대로 쌓이고 있어, 어떤 모델을 붙여도 같은 입력을 먹일 수 있습니다.
        </p>
      ) : (
        <>
          <button
            type="button"
            onClick={ask}
            disabled={busy}
            className="mt-3 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {busy ? "상담 중…" : "이 데이터로 상담하기"}
          </button>
          {err && (
            <p className="mt-2 break-words rounded bg-rose-50 px-2 py-1 font-mono text-[11px] text-rose-700 dark:bg-rose-950/40 dark:text-rose-400">
              {err}
            </p>
          )}
          {text && (
            <div className="mt-3 whitespace-pre-wrap rounded-lg bg-neutral-50 px-3 py-2 text-sm leading-relaxed text-neutral-700 dark:bg-neutral-800/50 dark:text-neutral-300">
              {text}
            </div>
          )}
        </>
      )}
    </section>
  );
}
