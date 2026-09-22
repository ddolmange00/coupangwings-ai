"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AUTO_CRITERIA,
  SEARCH_CRITERIA,
  applyCriteria,
  judge,
  type SourcingCriteria,
} from "@/lib/criteria";
import type { ExtractionProgress } from "@/lib/extractionRun";
import type { Grade } from "@/lib/grade";
import type { ProductCandidate } from "@/lib/productResolve";

/**
 * 소싱 조건 작업대 — 자동 추출과 검색이 **같은 잣대**를 쓴다.
 *
 * 🔴 판정은 lib/criteria.ts 의 judge 를 **그대로 부른다.** 화면용으로 규칙을 옮겨 적으면
 *    자동화가 뽑은 것과 화면이 보여주는 것이 조용히 갈라진다 — 그게 오늘 자동화에서
 *    실제로 났던 사고다(화면만 고치고 배치는 옛 매처를 쓰고 있었다).
 *    lib/criteria.ts 는 타입 import 만 있어 클라이언트에서 그대로 돈다.
 *
 * 화면의 요점은 "몇 건 통과"가 아니라 **"무엇이 막고 있고 그걸 풀면 몇 건이 느나"** 다.
 * 차단 건수만으로는 부족하다 — 여러 조건에 동시에 걸린 상품이 있어서 하나만 풀어도
 * 안 통과할 수 있다. 그래서 조건마다 한계 이득(풀면 +N)을 따로 계산한다.
 */

type Profile = "auto" | "search";

const won = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("ko-KR"));
const pct = (r: number | null | undefined) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);

/** 조건을 이 축으로 완전히 풀었을 때의 모습 — 한계 이득 계산에 쓴다. */
const RELAXERS: Record<string, (c: SourcingCriteria) => SourcingCriteria> = {
  minMarginRate: (c) => ({ ...c, minMarginRate: 0 }),
  minMarginRateDome: (c) => ({ ...c, minMarginRateDome: 0 }),
  cost: (c) => ({ ...c, cost: { min: null, max: null } }),
  evidence: (c) => ({ ...c, evidence: "any" }),
  minGrade: (c) => ({ ...c, minGrade: null }),
  moq: (c) => ({ ...c, maxMoq: null }),
  allow: (c) => ({ ...c, allow: { consign: true, purchase: true, overseas: true } }),
};

const FIELD_LABEL: Record<string, string> = {
  minMarginRate: "최소 마진율 — 위탁",
  minMarginRateDome: "최소 마진율 — 사입",
  resale: "공급사 최소 재판매가",
  cost: "매입가 범위",
  evidence: "근거 수준",
  minGrade: "최소 등급",
  moq: "최소주문 상한",
  allow: "매입 경로",
  capital: "초기 발주금",
  risk: "품절 위험",
};

const VIABILITY_LABEL: Record<string, string> = {
  strong: "강함",
  viable: "가능",
  watch: "관찰",
  uncompetitive: "가격경쟁 어려움",
  floor_only: "시세 부족",
};

const GRADE_CHIP: Record<string, string> = {
  A: "text-[var(--status-success)] border-[#a9d8c4] bg-[#e8f6ef]",
  B: "text-[var(--accent)] border-[var(--accent-line,#cfe6e1)] bg-[var(--accent-soft)]",
  C: "text-[var(--status-warning)] border-[#f0dcbb] bg-[#fdf3e3]",
  D: "text-[var(--text-secondary)] border-[var(--border-subtle)] bg-[var(--background)]",
};

function Section({
  field,
  label,
  hint,
  blocked,
  gain,
  value,
  children,
}: {
  field: string;
  label: string;
  hint: React.ReactNode;
  blocked: number;
  gain: number;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-b border-[var(--border-subtle)] px-3 py-2.5 last:border-b-0">
      <div className="mb-1.5 flex items-baseline gap-2">
        <span className="text-xs font-semibold">{label}</span>
        <span
          className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 text-[10px] ${
            blocked === 0
              ? "border-[var(--border-subtle)] bg-[var(--background)] text-[var(--text-secondary)] opacity-50"
              : gain > 0
                ? "border-[#f3c9c5] bg-[#fdeceb] font-semibold text-[var(--status-error)]"
                : "border-[var(--border-subtle)] bg-[var(--background)] text-[var(--text-secondary)]"
          }`}
          title={
            blocked === 0
              ? "이 조건에 걸리는 후보가 없습니다"
              : gain > 0
                ? `이 조건만 풀면 ${gain}건이 더 통과합니다`
                : "이 조건만 풀어서는 늘지 않습니다 — 다른 조건에도 걸려 있습니다"
          }
          data-field={field}
        >
          {blocked === 0 ? "막는 것 없음" : `${blocked}건 차단${gain > 0 ? ` · 풀면 +${gain}` : ""}`}
        </span>
        <span className="ml-auto text-xs font-bold tabular-nums">{value}</span>
      </div>
      {children}
      <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-secondary)]">{hint}</p>
    </div>
  );
}

export default function CriteriaWorkbench({ keywords }: { keywords: string[] }) {
  const [profile, setProfile] = useState<Profile>("auto");
  const [criteria, setCriteria] = useState<Record<Profile, SourcingCriteria>>({
    auto: AUTO_CRITERIA,
    search: SEARCH_CRITERIA,
  });
  const [defaults, setDefaults] = useState<Record<Profile, SourcingCriteria>>({
    auto: AUTO_CRITERIA,
    search: SEARCH_CRITERIA,
  });
  const [keyword, setKeyword] = useState(keywords[0] ?? "");
  const [rows, setRows] = useState<ProductCandidate[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [reason, setReason] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [run, setRun] = useState<ExtractionProgress | null>(null);

  const current = criteria[profile];

  useEffect(() => {
    fetch("/api/criteria", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok: boolean; auto: SourcingCriteria; search: SourcingCriteria; defaults: Record<Profile, SourcingCriteria> }) => {
        if (!j.ok) return;
        setCriteria({ auto: j.auto, search: j.search });
        setDefaults(j.defaults);
      })
      .catch(() => {
        // 저장된 조건을 못 읽어도 기본값으로 화면은 돈다.
      });
  }, []);

  const load = useCallback(async (kw: string) => {
    if (!kw) return;
    setStatus("loading");
    setReason(null);
    try {
      // 🔴 마진 하한을 0 으로 받는다 — 조건을 움직일 때마다 추천가가 흔들리면
      //    "조건만 바꿨는데 숫자가 달라진다"가 되어 비교가 안 된다.
      const r = await fetch(`/api/products/resolve?keyword=${encodeURIComponent(kw)}&minMarginRate=0`, {
        cache: "no-store",
      });
      const j = (await r.json()) as { ok: boolean; reason?: string; rows?: ProductCandidate[] };
      if (!j.ok) {
        setRows([]);
        setReason(j.reason ?? "후보를 가져오지 못했습니다");
        setStatus("error");
        return;
      }
      setRows(j.rows ?? []);
      setStatus("idle");
    } catch (error) {
      setRows([]);
      setReason(error instanceof Error ? error.message : String(error));
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void load(keyword);
  }, [keyword, load]);

  const { passed, rejected, blockedBy } = useMemo(
    () => applyCriteria(rows, current),
    [rows, current],
  );

  /** 이 조건만 풀면 몇 건이 더 통과하나. 0 이면 그것만 풀어선 소용없다는 뜻이다. */
  const gains = useMemo(() => {
    const base = passed.length;
    const out: Record<string, number> = {};
    for (const [field, relax] of Object.entries(RELAXERS)) {
      out[field] = rows.filter((row) => judge(row, relax(current)).pass).length - base;
    }
    return out;
  }, [rows, current, passed.length]);

  const update = (patch: Partial<SourcingCriteria>) =>
    setCriteria((prev) => ({ ...prev, [profile]: { ...prev[profile], ...patch } }));

  const save = async () => {
    setSaved(null);
    const r = await fetch(`/api/criteria?profile=${profile}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current),
    });
    const j = (await r.json()) as { ok: boolean; reason?: string; criteria?: SourcingCriteria };
    if (j.ok && j.criteria) {
      // 서버가 정규화한 값을 되받는다 — 화면과 저장분이 갈라지지 않게.
      setCriteria((prev) => ({ ...prev, [profile]: j.criteria! }));
      setSaved(`${profile === "auto" ? "자동 추출" : "검색"} 조건을 저장했습니다`);
    } else {
      setSaved(`저장 실패 — ${j.reason ?? "알 수 없는 오류"}`);
    }
  };

  /**
   * 저장된 **자동 조건**으로 S급 추출을 돌린다.
   *
   * 🔴 화면에서 만지던 값이 아니라 **저장된 값**으로 돈다. 자동화는 무인으로도 같은 조건으로
   *    돌아야 하므로, 만지다 만 값으로 돌리면 "화면에서 본 것과 자동화가 뽑은 것"이 갈라진다.
   *    그래서 저장하지 않은 변경이 있으면 먼저 저장하라고 말한다.
   */
  const startExtraction = async () => {
    setRun(null);
    const r = await fetch(`/api/products/extract?keyword=${encodeURIComponent(keyword)}&maxOpen=5`, {
      method: "POST",
    });
    const j = (await r.json()) as { ok: boolean; started?: boolean; reason?: string; progress?: ExtractionProgress };
    if (j.progress) setRun(j.progress);
    if (!j.ok) setSaved(`추출 실패 — ${j.reason ?? "알 수 없는 오류"}`);
  };

  // 돌고 있는 동안만 폴링한다 — 끝나면 멈춘다(빈 요청을 계속 쏘지 않게).
  useEffect(() => {
    if (!run?.running) return;
    const timer = setInterval(async () => {
      try {
        const r = await fetch(`/api/products/extract?keyword=${encodeURIComponent(run.keyword)}`, { cache: "no-store" });
        const j = (await r.json()) as { ok: boolean; progress: ExtractionProgress | null };
        if (j.progress) setRun(j.progress);
      } catch {
        // 폴링 실패는 실행 실패가 아니다 — 다음 주기에 다시 본다.
      }
    }, 2_000);
    return () => clearInterval(timer);
  }, [run?.running, run?.keyword]);

  /** 가장 많이 막는 조건 하나를 한 단계 푼다 — "왜 없나"에서 "이러면 되나"로. */
  const loosen = () => {
    const worst = Object.entries(blockedBy).sort((a, b) => b[1] - a[1])[0];
    if (!worst) return;
    const [field] = worst;
    if (field === "minMarginRate") update({ minMarginRate: Math.max(0, current.minMarginRate - 0.05) });
    else if (field === "minMarginRateDome") update({ minMarginRateDome: Math.max(0, current.minMarginRateDome - 0.05) });
    else if (field === "cost") update({ cost: { min: null, max: null } });
    else if (field === "evidence") update({ evidence: current.evidence === "image" ? "confirmed" : "any" });
    else if (field === "minGrade")
      update({ minGrade: current.minGrade === "A" ? "B" : current.minGrade === "B" ? "C" : null });
    else if (field === "moq") update({ maxMoq: null });
    else if (field === "allow") update({ allow: { consign: true, purchase: true, overseas: true } });
  };

  const maxBlocked = Math.max(1, ...Object.values(blockedBy));
  const avgMargin =
    passed.length === 0
      ? null
      : passed.reduce((sum, r) => sum + (r.margin?.rate ?? r.suggested?.marginRate ?? 0), 0) / passed.length;

  const seg = (active: boolean) =>
    `rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
      active
        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
        : "border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text-secondary)] hover:text-[var(--foreground)]"
    }`;

  return (
    <div className="grid items-start gap-2 xl:grid-cols-[30rem_minmax(0,1fr)]">
      {/* 조건 */}
      <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--background)] px-2 py-1.5">
          <div className="flex gap-0.5 rounded-md bg-[var(--border-subtle)] p-0.5" role="group" aria-label="조건 프로필">
            {(["auto", "search"] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={profile === p}
                onClick={() => setProfile(p)}
                className={`rounded px-3 py-0.5 text-[11.5px] font-semibold transition ${
                  profile === p ? "bg-[var(--surface)] text-[var(--accent)] shadow-sm" : "text-[var(--text-secondary)]"
                }`}
              >
                {p === "auto" ? "자동 추출" : "검색"}
              </button>
            ))}
          </div>
          <span className="ml-auto text-[10.5px] text-[var(--text-secondary)]">
            {profile === "auto" ? "무인으로 돕니다 — 잘못 뽑는 비용이 큽니다" : "사람이 보면서 고릅니다 — 넓게 봅니다"}
          </span>
        </div>

        <Section
          field="minMarginRate"
          label="최소 마진율 — 위탁"
          blocked={blockedBy.minMarginRate ?? 0}
          gain={gains.minMarginRate ?? 0}
          value={`${(current.minMarginRate * 100).toFixed(0)}%`}
          hint="위탁(도매매) 상품은 이 아래로 팔지 않습니다. 재고·초기자본이 0이라 회전으로 남깁니다. 등급의 0점 기준이기도 합니다."
        >
          <input
            type="range"
            min={0}
            max={70}
            step={1}
            value={Math.round(current.minMarginRate * 100)}
            onChange={(e) => update({ minMarginRate: Number(e.target.value) / 100 })}
            className="h-4 w-full accent-[var(--accent)]"
            aria-label="최소 마진율 — 위탁"
          />
        </Section>

        <Section
          field="minMarginRateDome"
          label="최소 마진율 — 사입"
          blocked={blockedBy.minMarginRateDome ?? 0}
          gain={gains.minMarginRateDome ?? 0}
          value={`${(current.minMarginRateDome * 100).toFixed(0)}%`}
          hint="사입(도매꾹) 상품은 이 아래로 팔지 않습니다. 최소주문×단가만큼 돈과 재고가 묶여 위탁보다 높게 둡니다."
        >
          <input
            type="range"
            min={0}
            max={70}
            step={1}
            value={Math.round(current.minMarginRateDome * 100)}
            onChange={(e) => update({ minMarginRateDome: Number(e.target.value) / 100 })}
            className="h-4 w-full accent-[var(--accent)]"
            aria-label="최소 마진율 — 사입"
          />
        </Section>

        <Section
          field="cost"
          label="매입가 범위"
          blocked={blockedBy.cost ?? 0}
          gain={gains.cost ?? 0}
          value={
            current.cost.min == null && current.cost.max == null
              ? "제한 없음"
              : `${current.cost.min == null ? "" : won(current.cost.min)}~${current.cost.max == null ? "" : won(current.cost.max)}`
          }
          hint={
            <>
              <b>상한</b>은 자본이 감당할 수 있는 선입니다 — 마진율이 좋아도 못 사면 소용없습니다.{" "}
              <b>하한</b>은 배송비·수수료에 먹히는 저가를 뺍니다.
            </>
          }
        >
          <div className="flex items-center gap-1.5">
            {(["min", "max"] as const).map((key, i) => (
              <span key={key} className="contents">
                <input
                  type="number"
                  value={current.cost[key] ?? ""}
                  placeholder={key === "min" ? "하한 없음" : "상한 없음"}
                  onChange={(e) =>
                    update({ cost: { ...current.cost, [key]: e.target.value === "" ? null : Number(e.target.value) } })
                  }
                  aria-label={key === "min" ? "매입가 하한" : "매입가 상한"}
                  className="min-h-8 w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2 text-xs tabular-nums outline-none focus:border-[var(--accent)]"
                />
                <span className="text-[11px] text-[var(--text-secondary)]">{i === 0 ? "~" : "원"}</span>
              </span>
            ))}
          </div>
        </Section>

        <Section
          field="evidence"
          label="근거 수준"
          blocked={blockedBy.evidence ?? 0}
          gain={gains.evidence ?? 0}
          value={{ image: "사진", confirmed: "확정", any: "전부" }[current.evidence]}
          hint={
            <>
              무엇을 근거로 인정할지입니다. <b>사진까지</b>가 가장 확실하지만 후보가 급감합니다 — 실측에서 칼꽂이
              60건 중 사진이 확인된 짝은 1건이었습니다.
            </>
          }
        >
          <div className="flex flex-wrap gap-1">
            {([["image", "사진까지 일치"], ["confirmed", "확정 짝"], ["any", "추천가도 허용"]] as const).map(([v, t]) => (
              <button key={v} type="button" onClick={() => update({ evidence: v })} className={seg(current.evidence === v)}>
                {t}
              </button>
            ))}
          </div>
        </Section>

        <Section
          field="minGrade"
          label="최소 등급"
          blocked={blockedBy.minGrade ?? 0}
          gain={gains.minGrade ?? 0}
          value={current.minGrade ?? "없음"}
          hint={
            <>
              목록 등급은 <b>추천가 기준</b>이라 상세를 열면 바뀔 수 있습니다(실측: A → B·D).
            </>
          }
        >
          <div className="flex flex-wrap gap-1">
            {([["A", "A"], ["B", "B↑"], ["C", "C↑"], ["", "제한 없음"]] as const).map(([v, t]) => (
              <button
                key={t}
                type="button"
                onClick={() => update({ minGrade: (v || null) as Grade | null })}
                className={seg((current.minGrade ?? "") === v)}
              >
                {t}
              </button>
            ))}
          </div>
        </Section>

        <Section
          field="moq"
          label="최소주문 상한"
          blocked={blockedBy.moq ?? 0}
          gain={gains.moq ?? 0}
          value={current.maxMoq == null ? "제한 없음" : `${current.maxMoq}개`}
          hint="1688은 1000件 단위가 흔한데 그건 못 받습니다. 200이면 제한 없음으로 봅니다."
        >
          <input
            type="range"
            min={1}
            max={200}
            step={1}
            value={current.maxMoq ?? 200}
            onChange={(e) => update({ maxMoq: Number(e.target.value) >= 200 ? null : Number(e.target.value) })}
            className="h-4 w-full accent-[var(--accent)]"
            aria-label="최소주문 상한"
          />
        </Section>

        <Section
          field="allow"
          label="매입 경로"
          blocked={blockedBy.allow ?? 0}
          gain={gains.allow ?? 0}
          value={
            [current.allow.consign && "위탁", current.allow.purchase && "사입", current.allow.overseas && "해외"]
              .filter(Boolean)
              .join("·") || "없음"
          }
          hint="위탁은 재고 부담이 없고, 사입은 초기 발주금이 묶입니다."
        >
          <div className="flex flex-wrap gap-3 text-[11.5px]">
            {([["consign", "위탁(도매매)"], ["purchase", "사입(도매꾹)"], ["overseas", "해외"]] as const).map(([k, t]) => (
              <label key={k} className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={current.allow[k]}
                  onChange={(e) => update({ allow: { ...current.allow, [k]: e.target.checked } })}
                  className="accent-[var(--accent)]"
                />
                {t}
              </label>
            ))}
          </div>
        </Section>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--background)] px-2 py-2">
          <button
            type="button"
            onClick={save}
            className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-[var(--accent-hover)]"
          >
            이 조건으로 저장
          </button>
          <button
            type="button"
            onClick={() => setCriteria((prev) => ({ ...prev, [profile]: defaults[profile] }))}
            className="rounded-md border border-[var(--border-strong,#c2cecb)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-semibold"
          >
            기본값으로
          </button>
          <button
            type="button"
            onClick={loosen}
            disabled={Object.keys(blockedBy).length === 0}
            className="rounded-md border border-[var(--border-strong,#c2cecb)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-semibold disabled:opacity-40"
          >
            막힌 조건 풀기
          </button>
          <button
            type="button"
            onClick={startExtraction}
            disabled={run?.running || !keyword}
            className="ml-auto rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--accent)] transition disabled:opacity-40"
            title="저장된 자동 조건으로 S급을 뽑습니다 — 조건을 만졌다면 먼저 저장하십시오"
          >
            {run?.running ? "추출 중…" : "자동 추출 실행"}
          </button>
          {saved && <span className="w-full text-[11px] text-[var(--text-secondary)]">{saved}</span>}
        </div>
      </div>

      {/* 결과 */}
      <div className="space-y-2">
      {run && (
        <div className="overflow-hidden rounded-lg border border-[var(--accent)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-baseline gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3 py-2">
            <b className="text-xs text-[var(--accent)]">자동 추출 · {run.keyword}</b>
            <span className="text-[11px] text-[var(--text-secondary)]">
              {run.phase}
              {run.running && run.current ? ` — ${run.current.slice(0, 28)}` : ""}
            </span>
            <span className="ml-auto text-[11px] tabular-nums text-[var(--text-secondary)]">
              훑음 {run.scanned} · 열음 {run.opened} · S급 <b className="text-[var(--foreground)]">{run.picked}</b>
              {run.result
                ? ` · 신규등록 ${run.result.newListings?.length ?? 0} · 관찰 ${run.result.watch?.length ?? 0} · ${(run.result.tookMs / 1000).toFixed(1)}초`
                : ""}
            </span>
          </div>

          {run.running && (
            <p className="m-0 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
              상세 한 건에 약 50초가 듭니다(다나와 요청 간격이 robots 규칙이라 줄일 수 없습니다).
              같은 상품을 다시 보면 캐시로 즉시입니다.
            </p>
          )}

          {run.reason && (
            <p className="m-0 px-3 py-2 text-[11px] text-[var(--status-error)]">{run.reason}</p>
          )}

          {run.result && (
            <>
              {run.result.picked.length === 0 ? (
                <p className="m-0 px-3 py-3 text-xs">
                  <b className="text-[var(--status-error)]">동일상품 S급이 없습니다.</b>{" "}
                  <span className="text-[var(--text-secondary)]">
                    {(run.result.newListings?.length ?? 0) > 0
                      ? `대신 신규등록 기회 ${run.result.newListings.length}건을 아래에 분리했습니다.`
                      : (run.result.watch?.length ?? 0) > 0
                        ? `신규등록 관찰 후보 ${run.result.watch.length}건이 있습니다. 표본/판매흔적이 더 쌓이면 strong·viable로 승격될 수 있습니다.`
                        : `${Object.entries(run.result.blockedBy)
                            .sort((a, b) => b[1] - a[1])
                            .map(([f, n]) => `${FIELD_LABEL[f] ?? f} ${n}건`)
                            .join(" · ")} — 조건을 풀거나 다른 키워드를 보십시오.`}
                  </span>
                </p>
              ) : (
                <div className="grid gap-2 p-2.5 sm:grid-cols-2">
                  {run.result.picked.map((p) => (
                    <div key={p.id} className="flex gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--background)] p-2">
                      {p.image ? (
                        <img src={p.image} alt="" className="h-14 w-14 shrink-0 rounded border border-[var(--border-subtle)] bg-white object-contain" />
                      ) : (
                        <div className="h-14 w-14 shrink-0 rounded bg-[var(--border-subtle)]" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-1.5">
                          <span className={`rounded-full border px-1.5 text-[11px] font-bold ${GRADE_CHIP[p.grade ?? "D"]}`}>
                            {p.grade ?? "—"}
                          </span>
                          <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">{p.score}</span>
                          {p.basis === "image" && (
                            <span className="rounded-full border border-[#a9d8c4] bg-[#e8f6ef] px-1.5 text-[10px] text-[var(--status-success)]">
                              사진 확인
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11.5px] font-semibold">{p.title}</div>
                        <div className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                          매입 {won(p.cost)} → {won(p.sellPrice)} · 마진{" "}
                          <b className="text-[var(--status-success)]">{pct(p.marginRate)}</b>
                          {p.sellerCount != null ? ` · 판매처 ${p.sellerCount}곳` : ""}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(run.result.newListings?.length ?? 0) > 0 && (
                <div className="border-t border-[var(--border-subtle)] bg-[var(--background)] p-2.5">
                  <div className="mb-2 flex items-baseline gap-2">
                    <b className="text-xs text-[var(--accent)]">신규등록 기회</b>
                    <span className="text-[10.5px] text-[var(--text-secondary)]">
                      동일상품은 없지만 유사상품 가격대와 최소마진으로 등록가를 계산했습니다.
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {run.result.newListings.map((p) => (
                      <div key={`new-${p.id}`} className="rounded-lg border border-[var(--accent-line,#cfe6e1)] bg-[var(--surface)] p-2">
                        <div className="flex items-baseline gap-1.5">
                          <span className="rounded-full border border-[var(--accent-line,#cfe6e1)] bg-[var(--accent-soft)] px-1.5 text-[10px] font-semibold text-[var(--accent)]">
                            {VIABILITY_LABEL[p.pricingViability ?? "watch"] ?? p.pricingViability ?? "관찰"}
                          </span>
                          <span className="text-[10px] text-[var(--text-secondary)]">신규등록가 추정</span>
                        </div>
                        <div className="mt-1 truncate text-[11.5px] font-semibold">{p.title}</div>
                        <div className="mt-0.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                          매입 {won(p.cost)} → 추천 {won(p.sellPrice)} · 예상마진{" "}
                          <b className="text-[var(--status-success)]">{pct(p.marginRate)}</b>
                        </div>
                        <div className="mt-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                          유사시장 중앙 {won(p.marketMedian)} · 75% {won(p.marketP75)} · 표본 {p.marketSampleN ?? 0}건 · 판매흔적 {p.soldSampleN ?? 0}건
                        </div>
                        {p.basis && <div className="mt-1 text-[10px] leading-4 text-[var(--text-secondary)]">{p.basis}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(run.result.watch?.length ?? 0) > 0 && (
                <details className="border-t border-[var(--border-subtle)] bg-[#fffaf0] dark:bg-transparent">
                  <summary className="cursor-pointer px-3 py-1.5 text-[11px] text-[var(--text-secondary)]">
                    관찰 후보 {run.result.watch.length}건 — 표본/판매흔적 부족
                  </summary>
                  <ul className="m-0 list-none space-y-0.5 px-3 pb-2 text-[10.5px] text-[var(--text-secondary)]">
                    {run.result.watch.slice(0, 12).map((r, i) => (
                      <li key={`watch-${r.title}-${i}`}>
                        <b>{r.title.slice(0, 24)}</b> — {r.why}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {run.result.rejected.length > 0 && (
                <details className="border-t border-[var(--border-subtle)]">
                  <summary className="cursor-pointer px-3 py-1.5 text-[11px] text-[var(--text-secondary)]">
                    열어보고 떨어진 것 {run.result.rejected.length}건 — 사유 보기
                  </summary>
                  <ul className="m-0 list-none space-y-0.5 px-3 pb-2 text-[10.5px] text-[var(--text-secondary)]">
                    {run.result.rejected.slice(0, 12).map((r, i) => (
                      <li key={`${r.title}-${i}`}>
                        <b>{r.title.slice(0, 24)}</b> — {r.why}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-baseline gap-2.5 border-b border-[var(--border-subtle)] px-3 py-2">
          <span className="text-3xl font-bold leading-none tracking-tight tabular-nums">{passed.length}</span>
          <span className="text-xs text-[var(--text-secondary)]">/ {rows.length}건 통과</span>
          <select
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            aria-label="시험할 키워드"
            className="min-h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2 text-xs"
          >
            {keywords.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          {status === "loading" && <span className="text-[11px] text-[var(--text-secondary)]">후보를 가져오는 중…</span>}
          {passed.length === 0 && status === "idle" && rows.length > 0 && (
            <span className="ml-auto rounded-full border border-[#f3c9c5] bg-[#fdeceb] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--status-error)]">
              조건에 맞는 상품이 없습니다
            </span>
          )}
          {passed.length > 0 && (
            <span className="ml-auto rounded-full border border-[#a9d8c4] bg-[#e8f6ef] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--status-success)]">
              평균 마진 {pct(avgMargin)}
            </span>
          )}
        </div>

        {status === "error" && <p className="p-6 text-center text-sm text-[var(--status-error)]">{reason}</p>}

        <div className="border-b border-[var(--border-subtle)] px-3 py-2">
          {Object.keys(blockedBy).length === 0 ? (
            <p className="m-0 text-[11px] text-[var(--text-secondary)]">막는 조건이 없습니다 — 후보 전부가 통과합니다.</p>
          ) : (
            Object.entries(blockedBy)
              .sort((a, b) => b[1] - a[1])
              .map(([field, count]) => (
                <div key={field} className="mb-1 grid grid-cols-[7.5rem_1fr_3rem] items-center gap-2 text-[11px] last:mb-0">
                  <span className="text-[var(--text-secondary)]">{FIELD_LABEL[field] ?? field}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-[var(--border-subtle)]">
                    <span
                      className="block h-full bg-[var(--status-error)] opacity-75"
                      style={{ width: `${((count / maxBlocked) * 100).toFixed(0)}%` }}
                    />
                  </span>
                  <span className="text-right font-semibold tabular-nums">{count}</span>
                </div>
              ))
          )}
        </div>

        <div className="max-h-[26rem] overflow-y-auto">
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr className="border-b border-[var(--border-strong,#c2cecb)] text-[10.5px] text-[var(--text-secondary)]">
                <th className="p-1.5 text-left font-semibold">상품</th>
                <th className="p-1.5 text-right font-semibold">등급</th>
                <th className="p-1.5 text-right font-semibold">매입</th>
                <th className="p-1.5 text-right font-semibold">판매</th>
                <th className="p-1.5 text-right font-semibold">마진</th>
                <th className="p-1.5 text-right font-semibold">MOQ</th>
              </tr>
            </thead>
            <tbody>
              {passed.slice(0, 12).map((row) => {
                const rate = row.margin?.rate ?? row.suggested?.marginRate ?? null;
                return (
                  <tr key={row.id} className="border-b border-[var(--border-subtle)] tabular-nums last:border-b-0">
                    <td className="p-1.5 text-left">{row.title.slice(0, 30)}</td>
                    <td className="p-1.5 text-right">
                      <span className={`inline-block rounded-full border px-1.5 text-[11px] font-bold ${GRADE_CHIP[row.grade ?? "D"]}`}>
                        {row.grade ?? "—"}
                      </span>
                    </td>
                    <td className="p-1.5 text-right">{won(row.supply?.price)}</td>
                    <td className="p-1.5 text-right">{won(row.sale?.price ?? row.suggested?.price)}</td>
                    <td
                      className={`p-1.5 text-right ${
                        (rate ?? 0) >= 0.3
                          ? "text-[var(--status-success)]"
                          : (rate ?? 0) < 0
                            ? "text-[var(--status-error)]"
                            : ""
                      }`}
                    >
                      {pct(rate)}
                    </td>
                    <td className="p-1.5 text-right">{row.supply?.moq ?? "—"}</td>
                  </tr>
                );
              })}
              {/* 🔴 떨어진 것을 버리지 않는다 — 조용히 사라지면 조건을 어디로 풀지 알 수 없다. */}
              {rejected.slice(0, 6).map(({ candidate, verdict }) => (
                <tr key={`x-${candidate.id}`} className="border-b border-[var(--border-subtle)] tabular-nums text-[var(--text-secondary)] last:border-b-0">
                  <td className="p-1.5 text-left">
                    {candidate.title.slice(0, 22)}{" "}
                    <span className="text-[10px]">— {verdict.failures[0]?.why}</span>
                  </td>
                  <td className="p-1.5 text-right">{candidate.grade ?? "—"}</td>
                  <td className="p-1.5 text-right">{won(candidate.supply?.price)}</td>
                  <td className="p-1.5 text-right">{won(candidate.sale?.price ?? candidate.suggested?.price)}</td>
                  <td className="p-1.5 text-right">{pct(candidate.margin?.rate ?? candidate.suggested?.marginRate)}</td>
                  <td className="p-1.5 text-right">{candidate.supply?.moq ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="m-0 border-t border-dashed border-[var(--border-subtle)] px-3 py-2 text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
          {passed.length === 0 ? (
            <>
              <b className="text-[var(--status-error)]">한 건도 안 남습니다.</b> 위 막대에서 가장 긴 조건을 풀어
              보십시오 — 조건 이름 옆의 <b>&quot;풀면 +N&quot;</b>이 그 조건만 풀었을 때 늘어나는 건수입니다.{" "}
              <b>0이면 그 조건만 풀어선 소용없다</b>는 뜻입니다(다른 조건에도 걸려 있습니다).
            </>
          ) : (
            <>
              아래 흐린 줄은 <b>떨어진 것</b>입니다 — 버리지 않고 사유와 함께 보여줍니다. 조용히 사라지면 조건을
              어디로 풀지 알 수 없기 때문입니다. 자동 추출은 여기서 통과한 것만 <b>상세까지 열어</b> 사진·재고를
              확인합니다(건당 약 50초, 재방문은 캐시로 즉시).
            </>
          )}
        </p>
      </div>
      </div>
    </div>
  );
}
