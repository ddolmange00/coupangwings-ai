"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export interface DraftView {
  id: string;
  keyword: string;
  title: string;
  supplySource: string;
  supplyNo: string;
  supplyUrl: string;
  supplyCost: number;
  priceBasis: string;
  price: { low: number; mid: number; high: number; floor: number };
  marginRate: number | null;
  status: string;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
  matched: {
    title: string;
    price: number;
    url: string | null;
    basis: string;
    priceEvidence: string;
    reviewCount: number | null;
  } | null;
  band: {
    low: number;
    median: number;
    high: number;
    sampleN: number;
    soldSamples: number;
    samples: { title: string; price: number }[];
  } | null;
  competition: { sellerCount: number; coupangLowest: number | null } | null;
  marketQuality: { rating: number | null; reviewCount: number | null } | null;
  sections: { kind: string; heading: string; body: string; from: string }[];
  heroImage: string | null;
  /** 이 초안을 마지막으로 처리한 사람(access_log). 아무도 안 눌렀으면 null. */
  handledBy?: { name: string; at: string; action: string } | null;
}

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const BASIS: Record<string, string> = {
  confirmed: "같은 상품 확인",
  band: "동종 시세 밴드",
  pool: "키워드 표본(약함)",
  floor: "하한만(가장 약함)",
};
const proxied = (u: string) => `/api/img?u=${encodeURIComponent(u)}`;

/**
 * 초안 한 건 = 근거 + AI 재검증 + 버튼. 버튼은 SSOT(product_draft.status)에만 쓴다 — 등록은 등록 화면이 한다.
 */
export default function DraftRow({ draft }: { draft: DraftView }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function decide(decision: "approve" | "reject" | "reopen") {
    let note = "";
    if (decision === "reject") {
      const typed = window.prompt("반려 사유를 적어 주십시오 (비워도 됩니다)", "");
      if (typed === null) return;
      note = typed;
    }
    setBusy(decision);
    setMsg(null);
    try {
      const r = await fetch("/api/drafts/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: draft.id, decision, note }),
      });
      const j = (await r.json()) as { ok: boolean; reason?: string; status?: string; worker?: string | null; logReason?: string | null };
      if (!j.ok) setMsg(j.reason ?? "실패");
      else {
        // 판정은 됐는데 기록만 실패한 경우를 성공처럼 보이게 두지 않는다.
        setMsg(`상태 → ${j.status}${j.worker ? ` (${j.worker})` : ""}${j.logReason ? ` · ${j.logReason}` : ""}`);
        router.refresh();
      }
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function rebuild() {
    setBusy("rebuild");
    setMsg(null);
    try {
      const r = await fetch("/api/drafts/rebuild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: draft.id }),
      });
      const j = (await r.json()) as { ok: boolean; note?: string; reason?: string; failures?: string[] };
      setMsg(j.ok ? `다시 읽음 — ${j.note ?? ""}` : (j.reason ?? j.note ?? "실패"));
      if (j.failures?.length) setMsg((m) => `${m ?? ""} · ${j.failures!.join(" | ")}`);
      router.refresh();
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(null);
    }
  }

  const market = draft.supplySource === "도매꾹" ? "dome" : "supply";
  const registerHref =
    `/products/new?no=${encodeURIComponent(draft.supplyNo)}&market=${market}&draftId=${encodeURIComponent(draft.id)}` +
    `&keyword=${encodeURIComponent(draft.keyword)}&price=${draft.price.mid}`;
  const blockers = (draft.reviewNotes ?? "").split("\n").filter((l) => l.startsWith("🔴"));
  const warnings = (draft.reviewNotes ?? "").split("\n").filter((l) => l.startsWith("⚠️"));
  const hero = draft.sections.find((s) => s.kind === "hero")?.body ?? null;
  const seo = draft.sections.find((s) => s.kind === "seo")?.body ?? null;
  const spec = draft.sections.find((s) => s.kind === "spec")?.body ?? null;

  return (
    <article className="rounded-xl border border-[var(--border-subtle)] bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="grid gap-4 sm:grid-cols-[6rem_minmax(0,1fr)_auto]">
        <div className="flex size-24 items-center justify-center overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-neutral-50 dark:bg-neutral-800">
          {draft.heroImage ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={proxied(draft.heroImage)} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
          ) : (
            <span className="px-2 text-center text-xs text-[var(--text-secondary)]">사진 없음</span>
          )}
        </div>

        <div className="min-w-0">
          <p className="text-xs text-[var(--text-secondary)]">
            {draft.keyword} · {draft.supplySource} · {draft.createdAt.slice(0, 16).replace("T", " ")} · <code className="font-mono">{draft.id}</code>
          </p>
          {draft.handledBy && (
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {draft.handledBy.action}: <b>{draft.handledBy.name}</b> · {draft.handledBy.at.slice(0, 16).replace("T", " ")}
            </p>
          )}
          <h3 className="mt-1 text-base font-semibold leading-6">{draft.title}</h3>
          <p className="mt-1 text-sm tabular-nums">
            매입 <b>{won(draft.supplyCost)}</b> → 판매 <b>{won(draft.price.mid)}</b>
            <span className="text-[var(--text-secondary)]"> ({won(draft.price.low)}~{won(draft.price.high)} · 하한 {won(draft.price.floor)})</span>
            {" · "}마진 <b>{draft.marginRate == null ? "—" : `${(draft.marginRate * 100).toFixed(1)}%`}</b>
            {" · "}근거 {BASIS[draft.priceBasis] ?? draft.priceBasis}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {draft.matched
              ? `같은 상품: ${draft.matched.title.slice(0, 40)} ${won(draft.matched.price)} (${draft.matched.basis === "image" ? "사진 일치" : "제목 일치"} · ${
                  draft.matched.priceEvidence === "sold" ? `팔린 값, 리뷰 ${draft.matched.reviewCount ?? 0}` : draft.matched.priceEvidence === "listed" ? "리뷰 0 — 팔린 흔적 없음" : "판매 흔적 미확인"
                })`
              : draft.band
                ? `시세 밴드 ${draft.band.sampleN}건 ${won(draft.band.low)}~${won(draft.band.high)} · 팔린 흔적 ${draft.band.soldSamples}건`
                : "같은 상품도 비슷한 상품도 못 찾음"}
            {draft.competition ? ` · 판매처 ${draft.competition.sellerCount}곳${draft.competition.coupangLowest != null ? ` · 쿠팡 최저 ${won(draft.competition.coupangLowest)}` : ""}` : ""}
            {draft.marketQuality?.rating != null ? ` · 별점 ${draft.marketQuality.rating}` : ""}
          </p>
          {blockers.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs text-red-700 dark:text-red-400">
              {blockers.map((b, i) => <li key={i}>{b}</li>)}
            </ul>
          )}
          {warnings.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
              {warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="mt-2 text-xs text-[var(--accent-hover)] underline-offset-2 hover:underline"
          >
            {open ? "접기" : "상세페이지 조각 · AI 재검증 전문 보기"}
          </button>
          {open && (
            <div className="mt-2 space-y-2 rounded-lg bg-neutral-50 p-3 text-xs dark:bg-neutral-950/50">
              {hero && <p><b>소개</b> · {hero}</p>}
              {spec && <pre className="whitespace-pre-wrap">{spec}</pre>}
              {seo && <p><b>검색태그</b> · {seo}</p>}
              {draft.band && draft.band.samples.length > 0 && (
                <ul className="space-y-0.5 text-[var(--text-secondary)]">
                  {draft.band.samples.map((s, i) => <li key={i}>{won(s.price)} · {s.title.slice(0, 50)}</li>)}
                </ul>
              )}
              <pre className="whitespace-pre-wrap text-[var(--text-secondary)]">{draft.reviewNotes ?? "AI 재검증 기록 없음"}</pre>
              <p>
                매입 원문: <a href={draft.supplyUrl} target="_blank" rel="noopener noreferrer" className="underline">{draft.supplyUrl}</a>
                {draft.matched?.url && (
                  <> · 시장 원문: <a href={draft.matched.url} target="_blank" rel="noopener noreferrer" className="underline">열기</a></>
                )}
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-col items-stretch gap-2 sm:w-40">
          {(draft.status === "ai_reviewed" || draft.status === "draft") && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void decide("approve")}
              className="min-h-11 rounded-lg bg-[var(--accent)] px-3 text-sm font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {busy === "approve" ? "승인 중…" : "승인"}
            </button>
          )}
          {draft.status === "approved" && (
            <a
              href={registerHref}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--accent)] px-3 text-sm font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              등록 화면으로 →
            </a>
          )}
          {(draft.status === "ai_reviewed" || draft.status === "draft") && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void rebuild()}
              title="사진·사양 판독·문장·AI 재검증을 다시 만듭니다 (가격·근거는 그대로). 몇 분 걸립니다."
              className="min-h-11 rounded-lg border border-[var(--border-subtle)] px-3 text-sm hover:border-neutral-500 disabled:opacity-50"
            >
              {busy === "rebuild" ? "다시 읽는 중…" : "사진·사양 다시 읽기"}
            </button>
          )}
          {draft.status !== "dropped" && draft.status !== "listed" && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void decide("reject")}
              className="min-h-11 rounded-lg border border-[var(--border-subtle)] px-3 text-sm hover:border-red-400 hover:text-red-700 disabled:opacity-50"
            >
              {busy === "reject" ? "반려 중…" : "반려"}
            </button>
          )}
          {draft.status === "dropped" && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void decide("reopen")}
              className="min-h-11 rounded-lg border border-[var(--border-subtle)] px-3 text-sm hover:border-neutral-500 disabled:opacity-50"
            >
              {busy === "reopen" ? "여는 중…" : "다시 열기"}
            </button>
          )}
          {msg && <p className="text-xs text-[var(--text-secondary)]">{msg}</p>}
        </div>
      </div>
    </article>
  );
}
