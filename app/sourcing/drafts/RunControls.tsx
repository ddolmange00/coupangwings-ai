"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface Props {
  running: boolean;
  current: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  summary: string | null;
  /** 키워드·상품별 한 줄 결과 — 요약 숫자가 왜 그런지 여기서 본다 */
  details: string[];
  lastRun: { snapshotDate: string; startedAt: string; finishedAt: string | null; note: string | null } | null;
  approvalDir: string;
}

/**
 * 매일 소싱 실행 상태 + [지금 소싱 실행] + [폴더와 맞추기].
 * 실행 중이면 5초마다 상태를 다시 읽는다 — 수십 분짜리 작업이라 화면이 멈춘 것처럼 보이면 안 된다.
 */
export default function RunControls(props: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [live, setLive] = useState<{ running: boolean; current: string | null } | null>(null);

  useEffect(() => {
    if (!props.running && !live?.running) return;
    const timer = setInterval(async () => {
      try {
        const r = await fetch("/api/sourcing-run", { cache: "no-store" });
        const j = (await r.json()) as { state: { running: boolean; current: string | null } };
        setLive({ running: j.state.running, current: j.state.current });
        if (!j.state.running) {
          clearInterval(timer);
          router.refresh();
        }
      } catch {
        /* 다음 틱에 다시 */
      }
    }, 5_000);
    return () => clearInterval(timer);
  }, [props.running, live?.running, router]);

  async function post(url: string, body: unknown, label: string) {
    setBusy(label);
    setMsg(null);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json()) as { ok: boolean; started?: boolean; reason?: string; synced?: { approved: string[]; rejected: string[] }; exported?: { written: number; skipped: number } };
      if (j.synced) {
        setMsg(`폴더 동기화 — 승인 ${j.synced.approved.length} · 반려 ${j.synced.rejected.length} · md 출력 ${j.exported?.written ?? 0}건(이미 있음 ${j.exported?.skipped ?? 0})`);
      } else {
        setMsg(j.reason ?? (j.ok ? "완료" : "실패"));
        if (j.started) setLive({ running: true, current: null });
      }
      router.refresh();
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(null);
    }
  }

  const running = live?.running ?? props.running;
  const current = live?.current ?? props.current;

  return (
    <section className="rounded-xl border border-[var(--border-subtle)] bg-white p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">매일 소싱 실행</h2>
          {running ? (
            <p className="mt-1 text-[var(--text-secondary)]">
              실행 중 — {current ?? "준비"} · 시작 {props.startedAt?.slice(11, 16) ?? ""}
            </p>
          ) : props.summary ? (
            <p className="mt-1 text-[var(--text-secondary)]">
              이번 프로세스 마지막 실행: {props.summary}
              {props.finishedAt ? ` · 끝 ${props.finishedAt.slice(11, 16)}` : ""}
            </p>
          ) : props.lastRun ? (
            <p className="mt-1 text-[var(--text-secondary)]">
              마지막 실행 {props.lastRun.snapshotDate} {props.lastRun.startedAt.slice(11, 16)}
              {props.lastRun.finishedAt ? `~${props.lastRun.finishedAt.slice(11, 16)}` : " (진행 중 표시 — 앱 재시작으로 끊겼을 수 있음)"}
              {props.lastRun.note ? ` — ${props.lastRun.note}` : ""}
            </p>
          ) : (
            <p className="mt-1 text-[var(--text-secondary)]">아직 자동 실행 기록이 없습니다. 매일 수집이 끝나면 자동으로 이어집니다.</p>
          )}
          {props.error && <p className="mt-1 text-red-700 dark:text-red-400">{props.error}</p>}
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            승인 대기함 폴더: <code className="font-mono">{props.approvalDir}</code> — md 첫 줄의 <code className="font-mono">승인:</code> 을 고쳐도 같은 결과입니다.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy !== null || running}
            onClick={() => void post("/api/sourcing-run", { trigger: "manual", force: true }, "run")}
            className="min-h-11 rounded-lg bg-[var(--accent)] px-3 text-sm font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {busy === "run" ? "시작 중…" : "지금 소싱 실행"}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void post("/api/drafts/sync", {}, "sync")}
            className="min-h-11 rounded-lg border border-[var(--border-subtle)] px-3 text-sm hover:border-neutral-500 disabled:opacity-50"
          >
            {busy === "sync" ? "맞추는 중…" : "폴더와 맞추기"}
          </button>
        </div>
      </div>
      {msg && <p className="mt-2 text-xs text-[var(--text-secondary)]">{msg}</p>}
      {!running && props.details.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-[var(--text-secondary)]">상품별 결과 {props.details.length}줄 — 초안이 왜 그렇게 나왔는지</summary>
          <ul className="mt-2 space-y-0.5 text-xs text-[var(--text-secondary)]">
            {props.details.map((line, i) => (
              <li key={i} className={`whitespace-pre-wrap ${line.startsWith("[") ? "font-medium text-[var(--text-primary)]" : ""}`}>{line}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
