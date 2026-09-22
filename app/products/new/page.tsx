import { DatabaseSync } from "node:sqlite";
import { findPage, STATUS_LABEL, STATUS_STYLE } from "@/lib/nav";
import { dataPath } from "@/lib/paths";
import { listRegistrationDrafts, type ProductDraft } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import ProductRegistrar from "./ProductRegistrar";
import RegistrationDraftQueue from "./RegistrationDraftQueue";

export const dynamic = "force-dynamic";

function loadRegistrationDrafts(): ProductDraft[] {
  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    return listRegistrationDrafts(db, 500);
  } finally {
    db.close();
  }
}

export default async function Page({ searchParams }: { searchParams: Promise<{ draftId?: string }> }) {
  const p = findPage("/products/new")!;
  const params = await searchParams;
  const drafts = loadRegistrationDrafts();
  const selectedId = params.draftId?.trim() ?? "";
  const aiReviewed = drafts.filter((d) => d.status === "ai_reviewed").length;
  const approved = drafts.filter((d) => d.status === "approved").length;
  const detailed = drafts.filter((d) => (d.sections?.length ?? 0) > 0).length;
  const selected = Boolean(selectedId);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{p.label}</h1>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE.live}`}>
              {STATUS_LABEL.live}
            </span>
          </div>
          <p className="mt-1 text-sm text-neutral-500">자동 생성 초안을 고르고, 검수하고, 등록 준비 상태까지 한 흐름에서 처리합니다.</p>
        </div>
        <div className="ml-auto flex min-w-0 divide-x divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--surface)]">
          {[
            ["자동 초안", drafts.length],
            ["AI 검수", aiReviewed],
            ["승인됨", approved],
          ].map(([label, value]) => (
            <div key={String(label)} className="min-w-20 px-3 py-2 sm:min-w-24">
              <b className="block text-base tabular-nums">{value}</b>
              <span className="text-[10px] text-[var(--text-secondary)]">{label}</span>
            </div>
          ))}
        </div>
      </div>

      <section className="grid border-y border-[var(--border-subtle)] bg-[var(--surface)] sm:grid-cols-4 sm:divide-x sm:divide-[var(--border-subtle)]">
        {[
          ["1", "후보 선택", "자동 생성 초안", !selected],
          ["2", "상세 검수", detailed ? `상세페이지 ${detailed}건 준비` : "상세페이지 확인", selected],
          ["3", "등록정보", "카테고리·필수옵션", false],
          ["4", "제출", "임시저장 후 승인", false],
        ].map(([n, title, note, active]) => (
          <div
            key={String(n)}
            className={`border-b border-[var(--border-subtle)] px-3 py-2.5 last:border-b-0 sm:border-b-0 ${active ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]" : "text-[var(--text-secondary)]"}`}
          >
            <div className="flex items-center gap-2">
              <span className={`grid size-6 place-items-center text-[10px] font-bold ${active ? "border-b-2 border-[var(--accent)] text-[var(--accent)]" : "text-[var(--text-secondary)]"}`}>
                {n}
              </span>
              <div>
                <b className="block text-xs">{title}</b>
                <span className="text-[10px]">{note}</span>
              </div>
            </div>
          </div>
        ))}
      </section>

      <div className="grid items-start gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="xl:sticky xl:top-20">
          <RegistrationDraftQueue drafts={drafts} selectedId={selectedId} />
        </div>
        <ProductRegistrar />
      </div>
    </div>
  );
}
