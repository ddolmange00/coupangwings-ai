"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import BrandMark from "./BrandMark";
import type { RecentWorker } from "@/lib/worker";

/**
 * 이름만 받는 접속 — 화면 쪽 절반.
 * 🔴 서버가 돌려준 거절 사유(reason)를 **그대로** 보여준다. 자체 문구로 바꾸거나 조용히 무시하지 않는다.
 */
interface SessionReply {
  ok: boolean;
  reason?: string;
  name?: string;
  logReason?: string | null;
}

async function saveName(name: string): Promise<SessionReply> {
  const res = await fetch("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return (await res.json()) as SessionReply;
}

/**
 * saving = 저장 요청 중 · entering = 저장은 끝났고 화면을 다시 그리는 중.
 * 🔴 저장이 끝나자마자 버튼을 원래대로 돌리면, 새 화면이 오기 전 한순간 "아무 일도 안 일어난" 것처럼 보인다.
 */
type Phase = "idle" | "saving" | "entering";

function useNameForm(onSaved: () => void) {
  const [value, setValue] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  /** 지금 처리 중인 이름과 어디서 눌렀나 — 누른 자리(최근 목록의 그 줄 / 입력칸 버튼)에만 진행 표시를 한다 */
  const [pending, setPending] = useState<{ name: string; from: "input" | "recent" } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(name = value, from: "input" | "recent" = "input") {
    setPhase("saving");
    setPending({ name, from });
    setError(null);
    setNotice(null);
    try {
      const reply = await saveName(name);
      if (!reply.ok) {
        setError(reply.reason ?? "이름을 저장하지 못했습니다");
        setPhase("idle");
        setPending(null);
        return;
      }
      // 🔴 이름은 저장됐는데 기록만 실패한 경우. 여기서 바로 화면을 넘기면 사유가 한 순간에
      //    사라져 삼킨 것과 같아진다 — 사람이 읽고 [계속]을 누를 때까지 세워 둔다.
      if (reply.logReason) {
        setNotice(`${reply.logReason} · 이름은 저장했습니다`);
        setPhase("idle");
        return;
      }
      setPhase("entering");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("idle");
      setPending(null);
    }
  }

  /** 기록 실패 사유를 읽었다 — 이제 화면을 넘긴다. */
  function acknowledge() {
    setNotice(null);
    setPhase("entering");
    onSaved();
  }

  return { value, setValue, phase, busy: phase !== "idle", pending, error, notice, submit, acknowledge };
}

/** 기록 실패 사유 + [계속] — 두 자리에서 같은 모양으로 쓴다. */
function LogNotice({ text, onContinue }: { text: string; onContinue: () => void }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-[var(--status-warning)]" role="alert">
      {text}
      <button type="button" onClick={onContinue} className="font-medium underline underline-offset-2">
        계속
      </button>
    </span>
  );
}

/** 이름 첫 글자 — 원 안에 넣어 사람을 알아보게 한다(아바타 사진은 없다). */
function Initial({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-full bg-[var(--accent-soft)] font-semibold text-[var(--accent-hover)]"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {[...name.trim()][0] ?? "?"}
    </span>
  );
}

function Spinner() {
  return (
    <span
      aria-hidden
      className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
    />
  );
}

/**
 * 이름이 없을 때 — 화면 대신 이것만 보여준다. 비밀번호도 계정도 없다(대표님 2026-09-22:
 * "최초 이름만 넣으면 화면 위에 누구누구 뜨면서 접속기록만 남게").
 * 둘이 쓰는 도구라 **최근 들어온 사람을 한 번에 고르게** 하고, 처음 쓰는 사람만 이름을 친다.
 */
export function NameGate({ recent, recentReason }: { recent: RecentWorker[]; recentReason: string | null }) {
  const router = useRouter();
  const form = useNameForm(() => router.refresh());
  const errorId = "name-gate-error";
  const helpId = "name-gate-help";
  const entering = form.phase === "entering";

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--background)] px-4 py-12">
      <div className="name-gate-rise w-full max-w-[400px]">
        <div className="mb-8 flex flex-col items-center text-center">
          <BrandMark size={52} />
          <p className="mt-4 text-[0.95rem] font-semibold tracking-tight text-[var(--foreground)]">
            <span className="font-extrabold tracking-[0.06em]">DDOL X</span>{" "}
            <span className="text-[var(--accent)]">윙스</span>
          </p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">쿠팡 셀러 운영 작업대</p>
        </div>

        <section
          aria-labelledby="name-gate-title"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-6 sm:p-8"
        >
          <h1 id="name-gate-title" className="text-2xl font-semibold tracking-tight text-[var(--foreground)]">
            누구로 시작할까요?
          </h1>
          <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)] [text-wrap:pretty]">
            비밀번호 없이 이름만 고르면 됩니다.
          </p>

          {recent.length > 0 && (
            <div className="mt-6">
              <p className="text-sm font-medium text-[var(--text-secondary)]">최근 들어온 사람</p>
              <ul className="mt-2 space-y-2">
                {recent.map((person) => {
                  const mine = form.busy && form.pending?.from === "recent" && form.pending.name === person.name;
                  return (
                    <li key={person.name}>
                      <button
                        type="button"
                        disabled={form.busy}
                        onClick={() => void form.submit(person.name, "recent")}
                        className="group flex min-h-14 w-full items-center gap-3 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-left transition-colors duration-150 hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:cursor-wait disabled:opacity-60"
                      >
                        <Initial name={person.name} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-base font-semibold text-[var(--foreground)]">
                            {person.name}
                          </span>
                          <span className="block text-sm text-[var(--text-secondary)]">
                            {mine ? (entering ? "들어가는 중…" : "확인 중…") : `마지막 접속 ${person.lastSeen}`}
                          </span>
                        </span>
                        {mine ? (
                          <span className="text-[var(--accent)]">
                            <Spinner />
                          </span>
                        ) : (
                          <svg
                            aria-hidden
                            viewBox="0 0 20 20"
                            className="size-5 text-[var(--text-secondary)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
                          >
                            <path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="my-6 flex items-center gap-3 text-sm text-[var(--text-secondary)]" aria-hidden>
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                또는 새 이름으로
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
              </div>
            </div>
          )}

          <form
            className={recent.length > 0 ? "" : "mt-6"}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void form.submit();
            }}
          >
            <label htmlFor="name-gate-input" className="text-sm font-medium text-[var(--foreground)]">
              이름
            </label>
            <input
              id="name-gate-input"
              autoFocus={recent.length === 0}
              autoComplete="name"
              maxLength={20}
              value={form.value}
              onChange={(event) => form.setValue(event.target.value)}
              placeholder="예: 이정민"
              aria-invalid={Boolean(form.error)}
              aria-describedby={form.error ? `${errorId} ${helpId}` : helpId}
              disabled={form.busy}
              className={`mt-2 block min-h-12 w-full rounded-lg border bg-[var(--surface)] px-3.5 text-base text-[var(--foreground)] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:ring-4 focus:ring-[var(--accent-soft)] disabled:opacity-60 ${
                form.error ? "border-[var(--status-error)]" : "border-[var(--border-subtle)]"
              }`}
            />
            <p id={helpId} className="mt-2 text-sm text-[var(--text-secondary)]">
              화면 위에 표시되고 작업 기록에 남습니다.
            </p>
            {form.error && (
              <p id={errorId} role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-[var(--status-error)]">
                <svg aria-hidden viewBox="0 0 20 20" className="mt-0.5 size-4 shrink-0">
                  <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M10 6v5M10 14h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                {form.error}
              </p>
            )}
            <button
              type="submit"
              disabled={form.busy || form.value.trim() === ""}
              className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-base font-semibold text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] active:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {form.busy && form.pending?.from === "input" ? <Spinner /> : null}
              {form.busy && form.pending?.from === "input" ? (entering ? "들어가는 중…" : "확인 중…") : "들어가기"}
            </button>
          </form>

          {form.notice && (
            <p className="mt-4 text-sm">
              <LogNotice text={form.notice} onContinue={form.acknowledge} />
            </p>
          )}
          {recentReason && (
            <p className="mt-4 text-sm text-[var(--status-warning)]" role="status">
              {recentReason}
            </p>
          )}
        </section>

        <p className="mt-6 text-center text-sm text-[var(--text-secondary)]">
          Tailscale 비공개 링크로만 열리는 작업대입니다.
        </p>
      </div>
    </div>
  );
}

/** 모든 화면 상단 — 이름 첫 글자·"OO 님"·이름 바꾸기. */
export function WorkerBadge({ name }: { name: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const form = useNameForm(() => {
    setEditing(false);
    router.refresh();
  });

  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <input
          autoFocus
          maxLength={20}
          value={form.value}
          onChange={(event) => form.setValue(event.target.value)}
          placeholder={name}
          aria-label="바꿀 이름"
          className="h-9 w-40 rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 text-sm outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)]"
        />
        <button
          type="submit"
          disabled={form.busy}
          className="h-9 rounded-md bg-[var(--accent)] px-3 text-sm font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
        >
          {form.busy ? "저장 중…" : "저장"}
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="h-9 px-2 text-sm text-[var(--text-secondary)] hover:text-[var(--foreground)]"
        >
          취소
        </button>
        {form.error && <span className="text-sm text-[var(--status-error)]">{form.error}</span>}
        {form.notice && (
          <span className="text-sm">
            <LogNotice text={form.notice} onContinue={form.acknowledge} />
          </span>
        )}
      </form>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Initial name={name} size={28} />
      <span className="text-sm font-medium text-[var(--foreground)]">{name} 님</span>
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="rounded-md px-2 py-1 text-sm text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-hover)]"
      >
        이름 바꾸기
      </button>
    </div>
  );
}
