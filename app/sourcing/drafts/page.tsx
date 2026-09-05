import { DatabaseSync } from "node:sqlite";
import SourcingChrome from "../SourcingTabs";
import DraftRow, { type DraftView } from "./DraftRow";
import RunControls from "./RunControls";
import { approvalDir } from "@/lib/approvalQueue";
import { dailySourcingState, runDetails } from "@/lib/dailySourcing";
import { dataPath } from "@/lib/paths";
import { listDrafts, type DraftStatus } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";

export const dynamic = "force-dynamic";

const TABS: { key: DraftStatus; label: string; hint: string }[] = [
  { key: "ai_reviewed", label: "사람이 볼 차례", hint: "AI 가 다시 조회해 대조한 초안 — 승인하면 등록할 수 있습니다" },
  { key: "approved", label: "승인됨", hint: "등록 화면으로 보내면 검수한 그 내용이 그대로 올라갑니다" },
  { key: "draft", label: "검수 전", hint: "만들어졌지만 AI 재검증이 아직 안 됐거나 실패한 것" },
  { key: "dropped", label: "접음", hint: "AI 또는 사람이 접은 것 — 다시 열 수 있습니다" },
  { key: "listed", label: "등록됨", hint: "쿠팡에 올라간 것" },
];

interface LastRun {
  snapshotDate: string;
  startedAt: string;
  finishedAt: string | null;
  note: string | null;
}

function loadPage(status: DraftStatus): { drafts: DraftView[]; lastRun: LastRun | null; counts: Record<string, number> } {
  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const drafts = listDrafts(db, status, 200).map<DraftView>((d) => ({
      id: d.id,
      keyword: d.keyword,
      title: d.title,
      supplySource: d.supplySource,
      supplyNo: d.supplyNo,
      supplyUrl: d.supplyUrl,
      supplyCost: d.supplyCost,
      priceBasis: d.priceBasis,
      price: d.price,
      marginRate: d.marginRate,
      status: d.status,
      reviewNotes: d.reviewNotes,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      matched: d.evidence.matched
        ? {
            title: d.evidence.matched.title,
            price: d.evidence.matched.price,
            url: d.evidence.matched.url,
            basis: d.evidence.matched.basis,
            priceEvidence: d.evidence.matched.priceEvidence,
            reviewCount: d.evidence.matched.reviewCount,
          }
        : null,
      band: d.evidence.band
        ? {
            low: d.evidence.band.low,
            median: d.evidence.band.median,
            high: d.evidence.band.high,
            sampleN: d.evidence.band.sampleN,
            soldSamples: d.evidence.band.soldSamples,
            samples: d.evidence.band.samples.slice(0, 5),
          }
        : null,
      competition: d.evidence.competition,
      marketQuality: d.evidence.marketQuality,
      sections: (d.sections ?? []).map((s) => ({ kind: s.kind, heading: s.heading, body: s.body, from: s.from })),
      heroImage: (d.sections ?? []).find((s) => s.kind === "image" && s.heading === "대표이미지")?.body ?? null,
    }));
    const counts: Record<string, number> = {};
    for (const row of db.prepare("SELECT status, COUNT(*) n FROM product_draft GROUP BY status").all() as { status: string; n: number }[]) {
      counts[row.status] = row.n;
    }
    const last = db
      .prepare(
        "SELECT snapshot_date, started_at, finished_at, error_text FROM collect_run WHERE tier='sourcing' ORDER BY run_id DESC LIMIT 1",
      )
      .get() as { snapshot_date: string; started_at: string; finished_at: string | null; error_text: string | null } | undefined;
    return {
      drafts,
      counts,
      lastRun: last ? { snapshotDate: last.snapshot_date, startedAt: last.started_at, finishedAt: last.finished_at, note: last.error_text } : null,
    };
  } finally {
    db.close();
  }
}

/**
 * 승인 대기 — **3층 사람 승인**이 일어나는 자리. 폴더(승인대기/…md)와 같은 SSOT(product_draft.status)를 본다.
 * 매일 자동 소싱이 만든 초안을 AI 재검증 결과와 함께 보여주고, 승인·반려·등록 화면 이동만 한다.
 * 등록은 여기서 하지 않는다 — 승인된 초안을 등록 화면이 읽어 사람이 마지막으로 누른다.
 */
export default async function DraftsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const params = await searchParams;
  const status = (TABS.find((t) => t.key === params.status)?.key ?? "ai_reviewed") as DraftStatus;
  const { drafts, lastRun, counts } = loadPage(status);
  const state = dailySourcingState();
  const tab = TABS.find((t) => t.key === status)!;

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="drafts"
        subtitle="매일 자동 소싱이 만든 상세페이지 초안입니다. AI 가 다시 조회해 대조한 뒤, 사람이 승인한 것만 등록됩니다."
      />

      <RunControls
        running={state.running}
        current={state.current}
        startedAt={state.startedAt}
        finishedAt={state.finishedAt}
        error={state.error}
        summary={
          state.result
            ? `키워드 ${state.result.runs.length}개 · 초안 ${state.result.drafted}건 · 등록준비 ${state.result.ready}건 · 접음 ${state.result.dropped}건 · 승인대기 출력 ${state.result.exported.length}건`
            : null
        }
        details={state.result ? runDetails(state.result) : []}
        lastRun={lastRun}
        approvalDir={approvalDir()}
      />

      <nav aria-label="초안 상태" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <a
            key={t.key}
            href={`/sourcing/drafts?status=${t.key}`}
            className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-sm ${
              t.key === status
                ? "border-[var(--accent)] bg-[var(--surface-selected,#E7F4F1)] font-semibold text-[var(--accent-hover)] dark:bg-teal-950/30"
                : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-neutral-400"
            }`}
          >
            {t.label} <span className="ml-1 tabular-nums text-xs">{counts[t.key] ?? 0}</span>
          </a>
        ))}
      </nav>
      <p className="text-sm text-[var(--text-secondary)]">{tab.hint}</p>

      {drafts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 p-6 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-400">
          이 상태의 초안이 없습니다.
          {status === "ai_reviewed" && (
            <span> 매일 수집이 끝나면 자동으로 생기고, 위의 [지금 소싱 실행]으로 바로 만들 수도 있습니다.</span>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {drafts.map((d) => (
            <DraftRow key={d.id} draft={d} />
          ))}
        </div>
      )}
    </div>
  );
}
