"use client";

import { useState } from "react";
import type { Note } from "@/lib/growth";

/** 내 메모 CRUD — 상담 컨텍스트로도 쓰이므로 태그를 같이 받는다 */
export default function Notes({ initial }: { initial: Note[] }) {
  const [notes, setNotes] = useState(initial);
  const [text, setText] = useState("");
  const [tag, setTag] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const call = async (body: Record<string, unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await r.json()) as { ok: boolean; notes?: Note[]; reason?: string };
      if (!j.ok) setErr(j.reason ?? "저장 실패");
      else setNotes(j.notes ?? []);
      return j.ok;
    } catch (e) {
      setErr(`저장 실패 — ${String(e)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && text.trim()) {
              void call({ text, tag }).then((ok) => ok && (setText(""), setTag("")));
            }
          }}
          placeholder="메모를 입력하고 Enter — 상담할 때 이 내용도 함께 씁니다"
          className="min-w-48 flex-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        />
        <input
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          placeholder="태그(선택)"
          className="w-28 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        />
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void call({ text, tag }).then((ok) => ok && (setText(""), setTag("")))}
          className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          추가
        </button>
      </div>

      {err && (
        <p className="mt-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-400">
          {err}
        </p>
      )}

      {notes.length === 0 ? (
        <p className="mt-3 text-xs text-neutral-500">
          아직 메모가 없습니다. 소싱하며 알게 된 것을 적어두면 상담에도 함께 쓰입니다.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {notes.map((n) => (
            <li
              key={n.id}
              className="rounded-lg border border-neutral-100 p-2.5 dark:border-neutral-800"
            >
              {editing === n.id ? (
                <div className="flex flex-wrap gap-2">
                  <input
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    autoFocus
                    className="min-w-40 flex-1 rounded border border-neutral-300 px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void call({ action: "update", id: n.id, text: editText }).then(
                        (ok) => ok && setEditing(null),
                      )
                    }
                    className="rounded bg-neutral-900 px-2 py-1 text-[11px] text-white dark:bg-white dark:text-neutral-900"
                  >
                    저장
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    className="rounded border border-neutral-300 px-2 py-1 text-[11px] text-neutral-500 dark:border-neutral-700"
                  >
                    취소
                  </button>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-pre-wrap text-sm">{n.text}</p>
                    <p className="mt-0.5 text-[10px] text-neutral-400">
                      {n.tag && (
                        <span className="mr-1.5 rounded bg-neutral-100 px-1 dark:bg-neutral-800">
                          {n.tag}
                        </span>
                      )}
                      {n.createdAt.slice(0, 16).replace("T", " ")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(n.id);
                      setEditText(n.text);
                    }}
                    className="shrink-0 text-[11px] text-neutral-500 underline"
                  >
                    수정
                  </button>
                  <button
                    type="button"
                    onClick={() => void call({ action: "delete", id: n.id })}
                    className="shrink-0 text-[11px] text-neutral-400 underline"
                  >
                    삭제
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
