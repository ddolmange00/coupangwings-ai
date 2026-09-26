import type { DatabaseSync } from "node:sqlite";
import type {
  DraftDetail,
  DraftEditState,
  DraftListRow,
  DraftPreview,
  DraftSaleView,
  DraftStatus,
  Handled,
  HistoryRow,
  LastRun,
  ReviewLine,
} from "@/ui/src/lib/api/contract/drafts";
import { applyDraftEdit, draftImagePool, draftSpecValues, type DraftEdit } from "../../../../lib/draftEdit.ts";
import { renderDraft, searchTags } from "../../../../lib/draftRender.ts";
import { draftCounts, draftNeighbors, judgeDraftSale, readDraft, searchDrafts, type ProductDraft } from "../../../../lib/productDraft.ts";
import { lastAccessByTarget } from "../../../../lib/worker.ts";
import type { SaleDecision } from "../../../../lib/margin.ts";
import { draftMarketEvidence } from "./marketEvidence.ts";

/**
 * S7·S8 어댑터 모양(#28·#29·#34) — 순수 변환 + 읽기 전용 질의. 쓰기는 라우트가 한다.
 * 🔴 미리보기는 renderDraft 한 함수(쿠팡 등록 /api/products/create 와 같은 것) — 편집 중 미리보기도 편집을 적용한 복사본으로 같은 함수를 부른다.
 */

export const DRAFT_STATUSES: readonly DraftStatus[] = ["ai_reviewed", "approved", "draft", "dropped", "listed"];

/** access_log action → 화면 말. 모르는 값은 그대로(빈칸으로 숨기지 않는다) — app/sourcing/drafts/page.tsx ACTION_LABEL 계승 */
const ACTION_LABEL: Record<string, string> = {
  "draft-approve": "승인",
  "draft-reject": "반려",
  "draft-reopen": "다시 열기",
  "draft-edit": "편집",
  "draft-rebuild": "다시 읽기",
  "draft-create": "초안 만들기",
  register: "쿠팡 등록",
  "register-fail": "등록 실패",
};
export const actionLabel = (action: string) => ACTION_LABEL[action] ?? action;

/** review_notes → 상태어 줄. lib/draftReview.ts reviewNote 의 표식(🔴 ⚠️ · → ?)과 화면 판정 기록(✅ ⛔ ↩)을 읽는다 */
export function reviewLines(notes: string | null): ReviewLine[] {
  const out: ReviewLine[] = [];
  for (const raw of (notes ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const strip = (mark: string) => line.slice(mark.length).trim();
    if (line.startsWith("🔴")) out.push({ level: "block", text: strip("🔴") });
    else if (line.startsWith("⚠️")) out.push({ level: "warn", text: strip("⚠️") });
    else if (line.startsWith("⚠")) out.push({ level: "warn", text: strip("⚠") });
    else if (line.startsWith("·")) out.push({ level: "note", text: strip("·") });
    else if (line.startsWith("→")) out.push({ level: "price", text: strip("→") });
    else if (line.startsWith("?")) out.push({ level: "unknown", text: strip("?").replace(/^확인 못 함\s*—\s*/, "") });
    else if (line.startsWith("✅")) out.push({ level: "decision", text: strip("✅") });
    else if (line.startsWith("⛔")) out.push({ level: "decision", text: strip("⛔") });
    else if (line.startsWith("↩")) out.push({ level: "decision", text: strip("↩") });
    else if (line.startsWith("📦")) out.push({ level: "decision", text: strip("📦") });
    else out.push({ level: "text", text: line });
  }
  return out;
}

const heroOf = (d: ProductDraft) => draftImagePool(d).hero;

function handledOf(map: Map<string, { name: string; at: string; action: string }>, id: string): Handled | null {
  const row = map.get(id);
  return row ? { name: row.name, at: row.at, action: actionLabel(row.action) } : null;
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

export function listRow(d: ProductDraft, handled: Handled | null): DraftListRow {
  const lines = reviewLines(d.reviewNotes);
  return {
    id: d.id,
    keyword: d.keyword,
    title: d.title,
    supplySource: d.supplySource,
    supplyNo: d.supplyNo,
    supplyCost: d.supplyCost,
    price: d.price,
    marginRate: d.marginRate,
    priceBasis: d.priceBasis,
    status: d.status,
    heroImage: heroOf(d),
    blockers: lines.filter((l) => l.level === "block").length,
    warnings: lines.filter((l) => l.level === "warn").length,
    handled,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

/** #28 — 표가 없으면(초안 0) 빈 목록. 목록 한도 500 */
export function buildDraftList(
  db: DatabaseSync,
  status: DraftStatus,
  q: string | null,
): { counts: Record<DraftStatus, number>; rows: DraftListRow[]; total: number; truncated: boolean; lastRun: LastRun | null } {
  const empty = { draft: 0, ai_reviewed: 0, approved: 0, listed: 0, dropped: 0 };
  if (!hasTable(db, "product_draft")) return { counts: empty, rows: [], total: 0, truncated: false, lastRun: null };
  const LIMIT = 500;
  const { drafts, total } = searchDrafts(db, { status, q, limit: LIMIT });
  const handled = hasTable(db, "access_log") ? lastAccessByTarget(db, drafts.map((d) => d.id)) : new Map();
  const rows = drafts.map((d) => listRow(d, handledOf(handled, d.id)));
  let lastRun: LastRun | null = null;
  if (hasTable(db, "collect_run")) {
    const last = db
      .prepare("SELECT snapshot_date, started_at, finished_at, error_text FROM collect_run WHERE tier='sourcing' ORDER BY run_id DESC LIMIT 1")
      .get() as { snapshot_date: string; started_at: string; finished_at: string | null; error_text: string | null } | undefined;
    if (last) lastRun = { snapshotDate: last.snapshot_date, startedAt: last.started_at, finishedAt: last.finished_at, note: last.error_text };
  }
  return { counts: draftCounts(db), rows, total, truncated: total > rows.length, lastRun };
}

export function previewOf(draft: ProductDraft): DraftPreview {
  const r = renderDraft(draft);
  return {
    html: r.html,
    heroImage: r.heroImage,
    detailImages: r.detailImages,
    spec: r.spec,
    summary: r.summary,
    highlights: r.highlights,
    missing: r.missing,
    overriddenSpec: r.overriddenSpec,
  };
}

export function editStateOf(draft: ProductDraft): DraftEditState {
  const pool = draftImagePool(draft);
  const sections = draft.sections ?? [];
  const highlight = sections.find((s) => s.kind === "highlight");
  const r = renderDraft(draft);
  return {
    summary: sections.find((s) => s.kind === "hero")?.body ?? null,
    highlights: highlight ? highlight.body.split("\n").map((l) => l.trim()).filter(Boolean) : r.highlights,
    spec: draftSpecValues(draft),
    hero: pool.hero,
    images: pool.detail,
    pool: pool.all,
  };
}

/** 편집을 적용한 복사본(저장하지 않는다) — #34 미리보기와 #32 저장이 같은 적용 함수를 쓴다 */
export function withEdit(draft: ProductDraft, edit: DraftEdit): { ok: true; draft: ProductDraft; changed: string[] } | { ok: false; reason: string } {
  const r = applyDraftEdit(draft, edit);
  if (!r.ok) return r;
  return { ok: true, draft: { ...draft, sections: r.sections }, changed: r.changed };
}

/** 검수 화면의 판정 — 초안의 실질원가(supplyCost, 배송비 포함 · 배송 0)로 judgeDraftSale */
function draftDecision(d: ProductDraft): SaleDecision {
  return judgeDraftSale(d, { cost: d.supplyCost, costNote: null, shippingFee: 0, shippingBearer: "C" });
}

/**
 * 초안의 원가·판매가·판정 — 초안의 실질원가(supplyCost = 원가 + 셀러 부담 배송비)로 judgeSale(lib/productDraft.ts judgeDraftSale).
 * 원가 분해는 2026-09-24 이후 초안에만 있다(evidence.cost) — 옛 초안은 실질원가만 보인다.
 */
export function draftSaleOf(d: ProductDraft, decision: SaleDecision = draftDecision(d)): DraftSaleView {
  // 초안 가격 자체가 판매가 근거가 아닌 경우(floor 최소마진가 임시 기입 · pool 옛 키워드 표본가)만 그 사실을 말한다.
  // 그 밖의 판매가 미상(예: 옛 confirmed 초안의 리뷰 0 등록가)은 judgeSale 의 근거 문구가 정확한 사유다 — 덮지 않는다.
  const draftPriceWhy =
    d.priceBasis === "pool"
      ? "판매가 미상 — 이 초안 가격은 옛 규칙의 키워드 전체 표본가입니다(같은 종류 판매가 예측 아님)"
      : d.priceBasis === "floor"
        ? "판매가 미상 — 이 초안 가격은 최소마진가를 임시로 적은 값입니다(판매가 근거 아님)"
        : null;
  return {
    costUnit: d.evidence.cost?.unit ?? null,
    shipBorne: d.evidence.cost?.shipBorne ?? null,
    realCost: d.supplyCost,
    basis: decision.basis,
    basisLabel: decision.basis === "unknown" && draftPriceWhy ? draftPriceWhy : decision.basisLabel,
    price: d.price.mid,
    minMarginPrice: decision.minMarginPrice,
    judgement: decision.judgement,
    reason: decision.reason,
  };
}

export function detailOf(d: ProductDraft): DraftDetail {
  const decision = draftDecision(d);
  const sale = draftSaleOf(d, decision);
  return {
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
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    reviewedAt: d.reviewedAt,
    evidence: d.evidence,
    review: reviewLines(d.reviewNotes),
    sections: (d.sections ?? []).map((s) => ({ kind: s.kind, heading: s.heading, body: s.body, from: s.from })),
    searchTags: searchTags(d),
    sale,
    // 시장 근거 — 초안에 저장된 근거만(읽기 전용 · 외부 조회 0). 판정 문구는 위 sale 과 같은 문장
    marketEvidence: draftMarketEvidence({
      no: d.supplyNo,
      market: d.supplySource === "도매꾹" ? "dome" : "supply",
      evidence: d.evidence,
      decision,
      basisLabel: sale.basisLabel,
      myPrice: d.price.mid,
      supply: null,
      supplyNote: "위탁·사입 두 칸과 묶음 원가표는 도매꾹 조회가 필요해 등록 단계([등록 정보 불러오기])와 SKU 상세에서 봅니다",
    }),
  };
}

/** 등록 화면(옛 /products/new) 주소 — app/sourcing/drafts/DraftRow.tsx registerHref 와 같은 규칙 */
export function registerHref(d: ProductDraft): string {
  const market = d.supplySource === "도매꾹" ? "dome" : "supply";
  return (
    `/products/new?no=${encodeURIComponent(d.supplyNo)}&market=${market}&draftId=${encodeURIComponent(d.id)}` +
    `&keyword=${encodeURIComponent(d.keyword)}&price=${d.price.mid}`
  );
}

/** #29 — 없는 초안이면 null */
export function buildDraftDetail(db: DatabaseSync, id: string) {
  if (!hasTable(db, "product_draft")) return null;
  const draft = readDraft(db, id);
  if (!draft) return null;
  let history: HistoryRow[] = [];
  let handled: Handled | null = null;
  if (hasTable(db, "access_log")) {
    history = (
      db.prepare("SELECT at, name, action, detail FROM access_log WHERE target=? ORDER BY id DESC LIMIT 20").all(id) as unknown as HistoryRow[]
    ).map((h) => ({ ...h, action: actionLabel(h.action) }));
    handled = history[0] ? { name: history[0].name, at: history[0].at, action: history[0].action } : null;
  }
  return {
    draft: detailOf(draft),
    preview: previewOf(draft),
    edit: editStateOf(draft),
    handled,
    history,
    neighbors: draftNeighbors(db, id, draft.status),
    registerHref: registerHref(draft),
  };
}

/** 요청 본문 → DraftEdit. 모양이 틀리면 사유 */
export function parseEdit(body: unknown): { ok: true; edit: DraftEdit } | { ok: false; reason: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "JSON 객체 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  const edit: DraftEdit = {};
  if (b.summary !== undefined) {
    if (typeof b.summary !== "string") return { ok: false, reason: "summary 는 글자여야 합니다" };
    edit.summary = b.summary;
  }
  if (b.highlights !== undefined) {
    if (!Array.isArray(b.highlights) || b.highlights.some((h) => typeof h !== "string")) return { ok: false, reason: "highlights 는 글자 배열이어야 합니다" };
    edit.highlights = b.highlights as string[];
  }
  if (b.spec !== undefined) {
    if (typeof b.spec !== "object" || b.spec === null || Array.isArray(b.spec)) return { ok: false, reason: "spec 은 객체여야 합니다" };
    const spec: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.spec as Record<string, unknown>)) {
      if (typeof v !== "string") return { ok: false, reason: `spec.${k} 는 글자여야 합니다` };
      spec[k] = v;
    }
    edit.spec = spec;
  }
  if (b.images !== undefined) {
    if (!Array.isArray(b.images) || b.images.some((u) => typeof u !== "string")) return { ok: false, reason: "images 는 URL 글자 배열이어야 합니다" };
    edit.images = b.images as string[];
  }
  if (b.hero !== undefined) {
    if (typeof b.hero !== "string") return { ok: false, reason: "hero 는 URL 글자여야 합니다" };
    edit.hero = b.hero;
  }
  return { ok: true, edit };
}

/** 경로 `/api/v2/drafts/{id}/…` 의 초안 id — 한 번만 디코드 */
export function draftIdFromPath(pathname: string): { ok: true; id: string } | { ok: false; reason: string } {
  const parts = pathname.split("/");
  const at = parts.indexOf("drafts");
  const raw = at >= 0 ? parts[at + 1] : undefined;
  if (!raw) return { ok: false, reason: "경로에 초안 id 가 없습니다" };
  try {
    const id = decodeURIComponent(raw).trim();
    if (!id || id.length > 200) return { ok: false, reason: "초안 id 가 비었거나 너무 깁니다" };
    return { ok: true, id };
  } catch {
    return { ok: false, reason: `초안 id 경로 인코딩이 잘못됐습니다 — ${raw}` };
  }
}
