"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export interface ConnectionField {
  key: string;
  label: string;
  masked: string | null;
  secret?: boolean;
}

export function ConnectionEditor({ fields }: { fields: ConnectionField[] }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    const changed = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));
    if (!Object.keys(changed).length) {
      setMessage("새로 입력한 값이 없습니다");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: changed }),
      });
      const json = (await res.json()) as { ok: boolean; reason?: string };
      if (!json.ok) throw new Error(json.reason ?? "저장 실패");
      setValues({});
      setMessage("저장했습니다");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {fields.map((field) => (
        <label key={field.key} className="grid gap-1 sm:grid-cols-[14rem_1fr] sm:items-center">
          <span className="text-sm text-neutral-600 dark:text-neutral-400">{field.label}</span>
          <input
            type={field.secret === false ? "text" : "password"}
            value={values[field.key] ?? ""}
            onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
            placeholder={field.masked ?? "미설정"}
            autoComplete="off"
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-white"
          />
        </label>
      ))}
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          {busy ? "저장 중…" : "입력한 연결 설정 저장"}
        </button>
        {message && <span className="text-xs text-neutral-500">{message}</span>}
      </div>
      <p className="text-[11px] text-neutral-400">빈 입력칸은 기존 값을 유지합니다.</p>
    </div>
  );
}

export function SourcingSeedsEditor({ initial }: { initial: string[] }) {
  const router = useRouter();
  const [value, setValue] = useState(initial.join(", "));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    const seeds = value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcingSeeds: seeds }),
      });
      const json = (await res.json()) as { ok: boolean; reason?: string };
      if (!json.ok) throw new Error(json.reason ?? "저장 실패");
      setMessage("저장했습니다. 다음 수집부터 적용됩니다.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <textarea
        value={value}
        onChange={(event) => setValue(event.target.value)}
        rows={3}
        placeholder="전체 카테고리에 덧붙일 상품군이 있을 때만 입력"
        className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-white"
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium disabled:opacity-50 dark:border-neutral-700"
        >
          {busy ? "저장 중…" : "추가 시드 저장"}
        </button>
        {message && <span className="text-xs text-neutral-500">{message}</span>}
      </div>
    </div>
  );
}

/**
 * LLM 분류 상한 — 한 번의 수집에서 상품성을 판정할 키워드 수.
 * 🔴 저장된 값이 코드 기본값을 이긴다. 이 칸이 없던 동안 settings.json 에 굳은 60 을
 *    바꿀 방법이 아예 없었고, 기본값을 300 으로 올려도 적용되지 않았다(실측 2026-09-02).
 */
export function ClassifyLimitEditor({ initial }: { initial: number }) {
  const router = useRouter();
  const [value, setValue] = useState(String(initial));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ llmClassifyLimit: Number(value) }),
      });
      const json = (await res.json()) as { ok: boolean; reason?: string };
      if (!json.ok) throw new Error(json.reason ?? "저장 실패");
      setMessage("저장했습니다. 다음 수집부터 적용됩니다.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={1}
          max={1000}
          step={10}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className="w-28 rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-white"
        />
        <span className="text-xs text-neutral-500">개 / 회</span>
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium disabled:opacity-50 dark:border-neutral-700"
        >
          {busy ? "저장 중…" : "저장"}
        </button>
      </div>
      {message && <p className="text-xs text-neutral-500">{message}</p>}
    </div>
  );
}
