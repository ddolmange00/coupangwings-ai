"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const manwon = (n: number) =>
  n >= 100_000_000
    ? `${(n / 100_000_000).toFixed(n % 100_000_000 === 0 ? 0 : 1)}억`
    : `${Math.round(n / 10_000).toLocaleString("ko-KR")}만`;

/**
 * 이번달 목표 매출 — 대표님이 직접 정한다.
 *
 * 🔴 예전엔 1,000만원이 코드에 박혀 있었다. 목표는 달마다 바뀌는 대표님의 결정이지
 *    앱이 가진 상수가 아니다. 값은 data/settings.json 에 저장한다(DB 읽기전용 계약 유지).
 */
export default function GoalEditor({
  initial,
  isSet,
}: {
  initial: number;
  isSet: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(Math.round(initial / 10_000)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyTarget: Number(value) * 10_000 }),
      });
      const j = (await res.json()) as { ok: boolean; reason?: string };
      if (!j.ok) {
        setErr(j.reason ?? "저장 실패");
        return;
      }
      setEditing(false);
      router.refresh();
    } catch (e) {
      setErr(`저장 실패 — ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <h2 className="flex flex-wrap items-baseline gap-2 text-base font-semibold">
        이번달 목표 {manwon(initial)}원까지
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="rounded px-1.5 py-0.5 text-xs font-normal text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-white"
          aria-label="목표 매출 수정"
          title="목표 매출 수정"
        >
          ✎ 수정
        </button>
        {!isSet && (
          <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-normal text-neutral-500 dark:bg-neutral-800">
            아직 안 정함 · 기본값
          </span>
        )}
      </h2>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-base font-semibold" htmlFor="goal-input">
        이번달 목표
      </label>
      <input
        id="goal-input"
        type="number"
        inputMode="numeric"
        value={value}
        autoFocus
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
          if (e.key === "Escape") setEditing(false);
        }}
        className="w-28 rounded-md border border-neutral-300 bg-white px-2 py-1 text-right text-sm tabular-nums dark:border-neutral-700 dark:bg-neutral-950"
      />
      <span className="text-sm text-neutral-500">만원</span>
      <button
        type="button"
        onClick={save}
        disabled={busy}
        className="rounded-md bg-neutral-900 px-3 py-1 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
      >
        {busy ? "저장 중…" : "저장"}
      </button>
      <button
        type="button"
        onClick={() => setEditing(false)}
        className="rounded-md border border-neutral-300 px-3 py-1 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-400"
      >
        취소
      </button>
      {err && <span className="text-xs text-rose-600 dark:text-rose-400">{err}</span>}
    </div>
  );
}

/**
 * AI 전략 피드백 — 목표 대비 현황과 소싱 후보를 근거로 "지금 뭘 할지"를 받는다.
 * 🔴 키가 없으면 사유를 그대로 말한다. 조용히 버튼만 죽여두지 않는다.
 */
export function StrategyButton({
  hasKey,
  target,
  sales,
  gap,
  daysLeft,
}: {
  hasKey: boolean;
  target: number;
  sales: number | null;
  gap: number;
  daysLeft: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!hasKey) {
    return (
      <p className="text-xs text-neutral-500">
        <strong className="text-neutral-600 dark:text-neutral-400">AI 전략 피드백</strong> —{" "}
        <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">ANTHROPIC_API_KEY</code>{" "}
        가 <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">.env</code> 에 없어
        사용할 수 없습니다.
      </p>
    );
  }

  const ask = async () => {
    setBusy(true);
    setErr(null);
    try {
      const q =
        `이번달 목표 매출은 ${target.toLocaleString("ko-KR")}원이고, ` +
        `최근 30일 실매출은 ${sales == null ? "조회 실패로 미확인" : `${sales.toLocaleString("ko-KR")}원`}입니다. ` +
        `남은 거리 ${gap.toLocaleString("ko-KR")}원, 이번달 ${daysLeft}일 남았습니다. ` +
        `<데이터>의 소싱 후보와 연결 상태를 근거로, 목표에 닿기 위해 지금 당장 해야 할 일을 ` +
        `우선순위대로 3가지만 구체적으로 제시하십시오. 데이터에 없는 것은 없다고 말하고 지어내지 마십시오.`;
      const res = await fetch("/api/partner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: q }] }),
      });
      const raw = await res.text();
      if (!res.ok) {
        setErr(`전략 생성 실패 (${res.status}) — ${raw.slice(0, 300)}`);
        return;
      }
      // /api/partner 는 JSON 또는 평문을 돌려줄 수 있다 — 둘 다 받아낸다
      let out = raw;
      try {
        const j = JSON.parse(raw) as { text?: string; content?: string; reason?: string };
        out = j.text ?? j.content ?? j.reason ?? raw;
      } catch {
        /* 평문 그대로 */
      }
      setText(out);
    } catch (e) {
      setErr(`전략 생성 실패 — ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={ask}
        disabled={busy}
        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
      >
        {busy ? "전략 생성 중…" : "AI 전략 피드백"}
      </button>
      {err && (
        <p className="break-words rounded bg-rose-50 px-2 py-1 font-mono text-[11px] text-rose-700 dark:bg-rose-950/40 dark:text-rose-400">
          {err}
        </p>
      )}
      {text && (
        <div className="whitespace-pre-wrap rounded-lg bg-neutral-50 px-3 py-2 text-sm leading-relaxed text-neutral-700 dark:bg-neutral-800/50 dark:text-neutral-300">
          {text}
        </div>
      )}
    </div>
  );
}
