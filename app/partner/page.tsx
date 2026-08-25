"use client";

import { useEffect, useRef, useState } from "react";

interface Msg {
  role: "user" | "assistant";
  content: string;
}

const SUGGESTIONS = [
  "지금 내 상황에서 제일 먼저 뭘 해야 할까?",
  "적재된 키워드 중에 뭐부터 파보는 게 좋을까?",
  "앞으로 이 사업 어떻게 키워나가면 좋을지 방향 좀 잡아줘",
  "지금 데이터로 판단하기 어려운 게 뭐야?",
];

export default function Partner() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState("연결 확인 중…");
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/llm-status")
      .then((res) => res.json())
      .then((status: { provider: string; model: string | null; reason: string | null }) => {
        setEngine(
          status.provider === "ollama"
            ? `로컬 · ${status.model}`
            : status.provider === "anthropic"
              ? `Claude 폴백 · ${status.model}`
              : status.reason ?? "LLM 연결 안 됨",
        );
      })
      .catch((error) => setEngine(`연결 확인 실패 — ${String(error)}`));
  }, []);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    const next: Msg[] = [...messages, { role: "user", content: text }];
    setMessages([...next, { role: "assistant", content: "" }]);
    setInput("");
    setBusy(true);

    try {
      const res = await fetch("/api/partner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next }),
      });
      if (!res.ok) {
        const detail = await res.text();
        setMessages([...next, { role: "assistant", content: `[상담 실패 ${res.status}] ${detail}` }]);
        return;
      }
      const provider = res.headers.get("X-Kaibra-Provider");
      const model = res.headers.get("X-Kaibra-Model");
      if (provider && model) setEngine(`${provider === "ollama" ? "로컬" : "Claude 폴백"} · ${model}`);
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setMessages([...next, { role: "assistant", content: acc }]);
        boxRef.current?.scrollTo({ top: boxRef.current.scrollHeight });
      }
    } catch (err) {
      setMessages([
        ...next,
        { role: "assistant", content: `[통신 오류] ${String(err)}` },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-[calc(100vh-9rem)] flex-col">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">AI 파트너</h1>
        <p className="mt-1 text-sm text-neutral-500">
          지금 계정에 실제로 있는 데이터를 보고 답합니다. 없는 건 없다고 말합니다.
        </p>
        </div>
        <span className="rounded-full bg-neutral-100 px-2.5 py-1 font-mono text-[11px] text-neutral-500 dark:bg-neutral-800">{engine}</span>
      </div>

      <div
        ref={boxRef}
        className="flex-1 space-y-4 overflow-y-auto rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900"
      >
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
            <p className="max-w-sm text-sm text-neutral-500">
              운영 방향이나 지금 뭘 해야 할지 물어보십시오.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="rounded-full border border-neutral-300 px-3 py-1.5 text-xs text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            className={m.role === "user" ? "flex justify-end" : "flex justify-start"}
          >
            <div
              className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                m.role === "user"
                  ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                  : "bg-neutral-100 dark:bg-neutral-800"
              }`}
            >
              {m.content || (
                <span className="inline-flex gap-1">
                  <span className="size-1.5 animate-bounce rounded-full bg-neutral-400" />
                  <span className="size-1.5 animate-bounce rounded-full bg-neutral-400 [animation-delay:0.15s]" />
                  <span className="size-1.5 animate-bounce rounded-full bg-neutral-400 [animation-delay:0.3s]" />
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="mt-3 flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="무엇이든 물어보십시오"
          disabled={busy}
          className="flex-1 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-neutral-900 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-white"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="rounded-lg bg-neutral-900 px-5 text-sm font-medium text-white transition disabled:opacity-40 dark:bg-white dark:text-neutral-900"
        >
          {busy ? "생각 중" : "보내기"}
        </button>
      </form>
    </div>
  );
}
