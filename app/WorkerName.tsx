"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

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

function useNameForm(onSaved: () => void) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const reply = await saveName(value);
      if (!reply.ok) {
        setError(reply.reason ?? "이름을 저장하지 못했습니다");
        return;
      }
      setValue("");
      // 🔴 이름은 저장됐는데 기록만 실패한 경우. 여기서 바로 화면을 넘기면 사유가 한 순간에
      //    사라져 삼킨 것과 같아진다 — 사람이 읽고 [계속]을 누를 때까지 세워 둔다.
      if (reply.logReason) {
        setNotice(`${reply.logReason} · 이름은 저장했습니다`);
        return;
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** 기록 실패 사유를 읽었다 — 이제 화면을 넘긴다. */
  function acknowledge() {
    setNotice(null);
    onSaved();
  }

  return { value, setValue, busy, error, notice, submit, acknowledge };
}

/** 기록 실패 사유 + [계속] — 두 자리에서 같은 모양으로 쓴다. */
function LogNotice({ text, onContinue }: { text: string; onContinue: () => void }) {
  return (
    <span className="inline-flex items-center gap-2 text-amber-700 dark:text-amber-400" role="alert">
      {text}
      <button type="button" onClick={onContinue} className="font-medium underline underline-offset-2">
        계속
      </button>
    </span>
  );
}

/** 이름이 없을 때 — 화면 대신 이것만 보여준다. 비밀번호도 계정도 없다. */
export function NameGate() {
  const router = useRouter();
  const form = useNameForm(() => router.refresh());

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6">
      <h1 className="text-xl font-semibold tracking-tight">DDOL X 윙스</h1>
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
        이름을 넣어 주십시오. 화면 위에 표시되고, 누가 무엇을 처리했는지 기록에 남습니다.
        비밀번호는 없고 두 사람 모두 같은 권한으로 씁니다.
      </p>
      <form
        className="mt-5 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <input
          autoFocus
          value={form.value}
          onChange={(event) => form.setValue(event.target.value)}
          placeholder="이름 (20자 이하)"
          aria-label="이름"
          className="min-h-11 flex-1 rounded-lg border border-neutral-300 bg-white px-3 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-white"
        />
        <button
          type="submit"
          disabled={form.busy}
          className="min-h-11 shrink-0 rounded-lg bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          {form.busy ? "저장 중…" : "시작"}
        </button>
      </form>
      {form.error && (
        <p className="mt-2 text-sm text-red-700 dark:text-red-400" role="alert">
          {form.error}
        </p>
      )}
      {form.notice && (
        <p className="mt-2 text-sm">
          <LogNotice text={form.notice} onContinue={form.acknowledge} />
        </p>
      )}
    </div>
  );
}

/** 모든 화면 상단 — "OO 님" 과 이름 바꾸기. */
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
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <input
          autoFocus
          value={form.value}
          onChange={(event) => form.setValue(event.target.value)}
          placeholder={name}
          aria-label="바꿀 이름"
          className="h-8 w-40 rounded-md border border-neutral-300 bg-white px-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-white"
        />
        <button type="submit" disabled={form.busy} className="text-xs font-medium underline-offset-2 hover:underline disabled:opacity-50">
          {form.busy ? "저장 중…" : "저장"}
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="text-xs text-neutral-500 underline-offset-2 hover:underline"
        >
          취소
        </button>
        {form.error && <span className="text-xs text-red-700 dark:text-red-400">{form.error}</span>}
        {form.notice && (
          <span className="text-xs">
            <LogNotice text={form.notice} onContinue={form.acknowledge} />
          </span>
        )}
      </form>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <span className="text-sm font-medium">{name} 님</span>
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="text-xs text-neutral-500 underline-offset-2 hover:underline"
      >
        이름 바꾸기
      </button>
    </div>
  );
}
