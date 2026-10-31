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
import { applyDraftEdit, draftImagePool, draftSpecValues, type DraftEdit, type EditProvenance } from "../../../../lib/draftEdit.ts";
import { renderDraft, searchTags, type DraftOverride } from "../../../../lib/draftRender.ts";
import { draftCounts, draftNeighbors, judgeDraftSale, readDraft, searchDrafts, type ProductDraft } from "../../../../lib/productDraft.ts";
import { listAgentReviews } from "../../../../lib/agentReview.ts";
import { SALE_BASIS_LABEL } from "../../../../lib/exactPrice.ts";
import { readExactOffers, readPriceRule } from "../../../../lib/exactOfferStore.ts";
import { reviewExcerpt } from "../../../../ui/src/lib/desk/model.ts";
import { lastAccessByTarget, normalizeWorkerName } from "../../../../lib/worker.ts";
import { calcMargin, MAX_FEE_CHOICE, type SaleDecision } from "../../../../lib/margin.ts";
import { draftMarketEvidence } from "./marketEvidence.ts";
import { parseSaleComposition } from "../../../../ui/src/lib/api/contract/saleComposition.ts";
import { parseRegistration, type DraftRegistration } from "../../../../ui/src/lib/api/contract/registration.ts";
import { isDetailBlock, parseDetailPolicy, type DetailBlock } from "../../../../ui/src/lib/api/contract/detailContent.ts";
import { contentStatus } from "../../../../lib/draftDetailContent.ts";
import { trademarkBadges, trademarkTitles } from "../../../../lib/trademarkStore.ts";
import type { TrademarkBadge } from "../../../../ui/src/lib/api/contract/trademark.ts";

/**
 * S7·S8 어댑터 모양(#28·#29·#34) — 순수 변환 + 읽기 전용 질의. 쓰기는 라우트가 한다.
 * 🔴 미리보기는 renderDraft 한 함수(쿠팡 등록 /api/products/create 와 같은 것) — 편집 중 미리보기도 편집을 적용한 복사본으로 같은 함수를 부른다.
 */

export const DRAFT_STATUSES: readonly DraftStatus[] = ["ai_reviewed", "ready", "held", "approved", "draft", "dropped", "listed", "trashed"];

/** access_log action → 화면 말. 모르는 값은 그대로(빈칸으로 숨기지 않는다) — app/sourcing/drafts/page.tsx ACTION_LABEL 계승 */
const ACTION_LABEL: Record<string, string> = {
  "draft-approve": "승인",
  "draft-reject": "반려",
  "draft-reopen": "다시 열기",
  "draft-edit": "편집",
  "draft-agent-edit": "에이전트 편집",
  "draft-agent-review": "외부 검수",
  "draft-rebuild": "다시 읽기",
  "draft-create": "초안 만들기",
  "draft-trash": "휴지통 이동",
  "draft-restore": "휴지통 복원",
  "draft-content": "상세 내용 채움",
  "draft-registration": "등록 입력 저장",
  "draft-autofill": "빈 칸 자동 채우기",
  "draft-image-scan": "사진 글자 읽기",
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

export function listRow(d: ProductDraft, handled: Handled | null, trademark: TrademarkBadge | null = null): DraftListRow {
  const lines = reviewLines(d.reviewNotes);
  const decision = draftDecision(d);
  return {
    id: d.id,
    keyword: d.keyword,
    title: d.title,
    supplySource: d.supplySource,
    supplyNo: d.supplyNo,
    supplyCost: draftCostOf(d).realCost,
    price: d.price,
    marginRate: decision.margin?.marginRate ?? null,
    marginRateAtPrice: marginRateAtPrice(d, decision),
    priceBasis: d.priceBasis,
    status: d.status,
    heroImage: heroOf(d),
    blockers: lines.filter((l) => l.level === "block").length,
    warnings: lines.filter((l) => l.level === "warn").length,
    handled,
    reviewExcerpt: reviewExcerpt(d.reviewNotes),
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    trademark,
  };
}

/** #28 — 표가 없으면(초안 0) 빈 목록. 목록 한도 500 */
export function buildDraftList(
  db: DatabaseSync,
  status: DraftStatus,
  q: string | null,
): { counts: Record<DraftStatus, number>; rows: DraftListRow[]; total: number; truncated: boolean; lastRun: LastRun | null } {
  const empty = { draft: 0, ai_reviewed: 0, ready: 0, held: 0, approved: 0, listed: 0, dropped: 0, trashed: 0 };
  if (!hasTable(db, "product_draft")) return { counts: empty, rows: [], total: 0, truncated: false, lastRun: null };
  const LIMIT = 500;
  const { drafts, total } = searchDrafts(db, { status, q, limit: LIMIT });
  const handled = hasTable(db, "access_log") ? lastAccessByTarget(db, drafts.map((d) => d.id)) : new Map();
  // 상표 의심 배지 — 등록 준비·등록과 같은 판정(lib/trademarkStore.ts) · 상품명 + 저장된 사진 글자·로고만(네트워크 없음)
  const tm = trademarkBadges(db, drafts.map((d) => ({ id: d.id, titles: trademarkTitles(d.title, d.registration?.title) })));
  const rows = drafts.map((d) => listRow(d, handledOf(handled, d.id), tm.get(d.id) ?? null));
  let lastRun: LastRun | null = null;
  if (hasTable(db, "collect_run")) {
    const last = db
      .prepare("SELECT snapshot_date, started_at, finished_at, error_text FROM collect_run WHERE tier='sourcing' ORDER BY run_id DESC LIMIT 1")
      .get() as { snapshot_date: string; started_at: string; finished_at: string | null; error_text: string | null } | undefined;
    if (last) lastRun = { snapshotDate: last.snapshot_date, startedAt: last.started_at, finishedAt: last.finished_at, note: last.error_text };
  }
  return { counts: draftCounts(db), rows, total, truncated: total > rows.length, lastRun };
}

export function previewOf(draft: ProductDraft, override?: DraftOverride): DraftPreview {
  const r = renderDraft(draft, override);
  return {
    html: r.html,
    htmlDigest: r.htmlDigest,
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
    searchTags: searchTags(draft),
    registration: draft.registration ?? null,
    content: contentOf(draft),
  };
}

/** 내용 블록(핵심 셀링포인트 + 구성품·사이즈·…)의 지금 줄과 출처 — 화면의 섹션 편집 칸과 "채울 것" 목록 */
export function contentOf(draft: ProductDraft): DraftEditState["content"] {
  const sections = draft.sections ?? [];
  return contentStatus(draft).map((c) => {
    const s = c.block === "points" ? sections.find((x) => x.kind === "highlight") : sections.find((x) => x.kind === "detail" && x.data?.block === c.block);
    return {
      block: c.block,
      label: c.label,
      lines: s ? s.body.split("\n").map((l) => l.trim()).filter(Boolean) : [],
      from: c.from,
      source: s?.data?.source ?? null,
      quotes: s?.data?.quotes ? s.data.quotes.split("\n").filter(Boolean) : [],
    };
  });
}

/** 편집을 적용한 복사본(저장하지 않는다) — #34 미리보기와 #32 저장이 같은 적용 함수를 쓴다 */
export function withEdit(
  draft: ProductDraft,
  edit: DraftEdit,
  provenance?: EditProvenance,
): { ok: true; draft: ProductDraft; changed: string[] } | { ok: false; reason: string } {
  const r = applyDraftEdit(draft, edit, provenance);
  if (!r.ok) return r;
  return { ok: true, draft: { ...draft, sections: r.sections }, changed: r.changed };
}

/** 옛 C배송 기록의 shipBorne=0을 재사용하지 않는다. 원가 분해가 없으면 저장 원가만 알 수 있다. */
function draftCostOf(d: ProductDraft): { unit: number | null; shipBorne: number | null; realCost: number } {
  const cost = d.evidence.cost;
  if (!cost) return { unit: null, shipBorne: null, realCost: d.supplyCost };
  const shipBorne = cost.shipBearer === "S" ? 0 : cost.shipFee;
  return { unit: cost.unit, shipBorne, realCost: cost.unit + shipBorne };
}

/**
 * 초안 판매가(price.mid)에 팔았을 때의 마진율 — 판정이 '판단 보류'(판매 흔적 없는 동일상품·재검증 못 한 시세)여도 숫자는 보인다.
 * 판매가 근거가 아니라 "이 가격이면"이다. floor(최소마진가 임시값)·pool(옛 키워드 표본가)은 가격 자체가 근거 없는 값이라 내지 않는다.
 */
function marginRateAtPrice(d: ProductDraft, decision: SaleDecision): number | null {
  if (decision.margin) return decision.margin.marginRate;
  if (d.priceBasis === "floor" || d.priceBasis === "pool") return null;
  const cost = draftCostOf(d).realCost;
  if (!(cost > 0) || !(d.price.mid > 0)) return null;
  const rate = d.evidence.pricing?.fee?.rate ?? MAX_FEE_CHOICE.rate;
  return calcMargin({ sellPrice: d.price.mid, costPrice: cost, shippingFee: 0, shippingBearer: "C", categoryFeeRate: rate }).marginRate;
}

/** 검수 화면의 판정 — 저장 원가 분해에서 무료배송 판매자가 부담할 배송비를 다시 계산한다. */
function draftDecision(d: ProductDraft): SaleDecision {
  return judgeDraftSale(d, { cost: draftCostOf(d).realCost, costNote: null, shippingFee: 0, shippingBearer: "C" });
}

/**
 * 초안의 원가·판매가·판정 — 초안의 실질원가(supplyCost = 원가 + 셀러 부담 배송비)로 judgeSale(lib/productDraft.ts judgeDraftSale).
 * 원가 분해는 2026-09-24 이후 초안에만 있다(evidence.cost) — 옛 초안은 실질원가만 보인다.
 */
export function draftSaleOf(d: ProductDraft, decision: SaleDecision = draftDecision(d)): DraftSaleView {
  const cost = draftCostOf(d);
  // 초안 가격 자체가 판매가 근거가 아닌 경우(floor 최소마진가 임시 기입 · pool 옛 키워드 표본가)만 그 사실을 말한다.
  // 그 밖의 판매가 미상(예: 옛 confirmed 초안의 리뷰 0 등록가)은 judgeSale 의 근거 문구가 정확한 사유다 — 덮지 않는다.
  const draftPriceWhy =
    d.priceBasis === "pool"
      ? "판매가 미상 — 이 초안 가격은 옛 규칙의 키워드 전체 표본가입니다(같은 종류 판매가 예측 아님)"
      : d.priceBasis === "floor"
        ? "판매가 미상 — 이 초안 가격은 최소마진가를 임시로 적은 값입니다(판매가 근거 아님)"
        : null;
  return {
    costUnit: cost.unit,
    shipBorne: cost.shipBorne,
    realCost: cost.realCost,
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
    supplyCost: sale.realCost,
    priceBasis: d.priceBasis,
    price: d.price,
    marginRate: decision.margin?.marginRate ?? null,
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
      sourceTitle: d.evidence.sourceTitle ?? d.title,
      keyword: d.keyword,
      cost: sale.costUnit ?? sale.realCost,
      market: d.supplySource === "도매꾹" ? "dome" : "supply",
      evidence: d.evidence,
      decision,
      basisLabel: sale.basisLabel,
      myPrice: d.price.mid,
      supply: null,
      supplyNote: "위탁·사입 두 칸과 묶음 원가표는 도매꾹 조회가 필요해 등록 단계([등록 정보 불러오기])와 SKU 상세에서 봅니다",
    }),
    // 매입 방식·해외 매입 원문(CP-28) — 검수 화면이 방식별 칸과 구매대행 고지를 보인다
    sourcingMode: d.sourcingMode ?? "domestic",
    overseas: d.overseas ?? null,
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
    agentReviews: listAgentReviews(db, id, 10),
    saleBasis: saleBasisOf(db, id),
    exactOffers: readExactOffers(db, id),
  };
}

function saleBasisOf(db: DatabaseSync, id: string) {
  const rule = readPriceRule(db, id);
  if (!rule) return null;
  return {
    basis: rule.basis,
    label: rule.basis ? SALE_BASIS_LABEL[rule.basis] : null,
    note: rule.note,
    salePrice: rule.salePrice,
    minMarginPrice: rule.minMarginPrice,
    autoDrop: rule.autoDrop,
  };
}

/** 요청 본문 → DraftEdit. 모양이 틀리면 사유 */
export function parseEdit(body: unknown): { ok: true; edit: DraftEdit; registration?: DraftRegistration } | { ok: false; reason: string } {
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
  if (b.searchTags !== undefined) {
    if (!Array.isArray(b.searchTags) || b.searchTags.length > 100 || b.searchTags.some((t) => typeof t !== "string")) return { ok: false, reason: "searchTags 는 글자 배열이어야 합니다" };
    edit.searchTags = b.searchTags as string[];
  }
  if (b.detail !== undefined) {
    if (!b.detail || typeof b.detail !== "object" || Array.isArray(b.detail)) return { ok: false, reason: "detail 은 { 블록: 줄[] } 객체여야 합니다" };
    const detail: Partial<Record<DetailBlock, string[]>> = {};
    for (const [k, v] of Object.entries(b.detail as Record<string, unknown>)) {
      if (!isDetailBlock(k)) return { ok: false, reason: `detail 의 '${k}' 는 내용 블록 이름이 아닙니다` };
      if (!Array.isArray(v) || v.some((l) => typeof l !== "string")) return { ok: false, reason: `detail.${k} 는 글자 배열이어야 합니다` };
      detail[k] = v as string[];
    }
    edit.detail = detail;
  }
  if (b.registration !== undefined) {
    const r = parseRegistration(b.registration);
    if (!r.ok) return r;
    return { ok: true, edit, registration: r.value };
  }
  return { ok: true, edit };
}

const EDITORS = ["human", "agent"] as const;
type EditorKind = (typeof EDITORS)[number];

/**
 * PATCH 본문·헤더의 작성자. 없으면 human(검수 화면과 같다).
 * 🔴 agent 는 editorName 또는 X-Draft-Editor-Name 이 있어야 한다 — 기록에 사람 이름처럼 빈 줄이 남지 않게.
 *    헤더와 본문이 서로 다르면 거절한다.
 */
export function parseDraftEditor(
  body: unknown,
  headerEditor: string | null,
  headerName: string | null,
): { ok: true; from: "human"; name: null; source: string } | { ok: true; from: "agent"; name: string; source: string } | { ok: false; reason: string } {
  const record = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const pick = (value: unknown, label: string): { ok: true; value: EditorKind | null } | { ok: false; reason: string } => {
    if (value === undefined || value === null || value === "") return { ok: true, value: null };
    if (typeof value !== "string" || !(EDITORS as readonly string[]).includes(value)) {
      return { ok: false, reason: `${label} 는 human · agent 중 하나여야 합니다 — ${String(value)}` };
    }
    return { ok: true, value: value as EditorKind };
  };
  const fromBody = pick(record.editor, "editor");
  if (!fromBody.ok) return fromBody;
  const header = headerEditor?.trim() ?? "";
  const fromHeader = pick(header === "" ? undefined : header, "X-Draft-Editor");
  if (!fromHeader.ok) return fromHeader;
  if (fromBody.value && fromHeader.value && fromBody.value !== fromHeader.value) {
    return { ok: false, reason: "editor 와 X-Draft-Editor 가 다릅니다 — 하나만 쓰거나 같은 값으로 보내십시오" };
  }
  const from = fromBody.value ?? fromHeader.value ?? "human";
  const nameOf = (value: unknown, label: string): { ok: true; name: string | null } | { ok: false; reason: string } => {
    if (value === undefined || value === null || value === "") return { ok: true, name: null };
    const parsed = normalizeWorkerName(value);
    if (!parsed.ok) return { ok: false, reason: `${label} — ${parsed.reason}` };
    return { ok: true, name: parsed.name };
  };
  const bodyName = nameOf(record.editorName, "editorName");
  if (!bodyName.ok) return bodyName;
  const headerNameParsed = nameOf(headerName?.trim() ? headerName : undefined, "X-Draft-Editor-Name");
  if (!headerNameParsed.ok) return headerNameParsed;
  if (bodyName.name && headerNameParsed.name && bodyName.name !== headerNameParsed.name) {
    return { ok: false, reason: "editorName 과 X-Draft-Editor-Name 이 다릅니다 — 하나만 쓰거나 같은 이름으로 보내십시오" };
  }
  const name = bodyName.name ?? headerNameParsed.name;
  if (from === "human") return { ok: true, from, name: null, source: "사람 수정" };
  if (!name) return { ok: false, reason: "외부 에이전트 편집은 editorName(또는 헤더 X-Draft-Editor-Name)이 필요합니다 — 사람 수정과 기록에서 구분합니다" };
  return { ok: true, from, name, source: `에이전트 수정 · ${name}` };
}

/**
 * 등록 입력을 저장해도 되나 — 추가 이미지는 초안 사진 안에서만(사용권 확인된 공급사 원본). 바뀐 것이 없으면 changed false.
 * 🔴 updatedAt 만 다른 것은 바뀐 것이 아니다(자동 저장이 기록을 흔들지 않게).
 */
export function registrationChange(draft: ProductDraft, next: DraftRegistration): { ok: true; changed: boolean } | { ok: false; reason: string } {
  const pool = draftImagePool(draft).all;
  const outside = (next.extraImages ?? []).filter((u) => !pool.includes(u));
  if (outside.length) return { ok: false, reason: `초안에 없는 사진은 쿠팡 추가 이미지로 넣을 수 없습니다(사용권 미확인) — ${outside.length}장` };
  const strip = (r: DraftRegistration | null | undefined) => (r ? JSON.stringify({ ...r, updatedAt: "" }) : null);
  return { ok: true, changed: strip(draft.registration) !== strip(next) };
}

/** 등록 화면의 입력을 create와 동일한 override로 미리 본다. */
export function parseRegistrationPreview(raw: unknown): { ok: true; override?: DraftOverride } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "registration 은 객체여야 합니다" };
  const b = raw as Record<string, unknown>;
  if (typeof b.title !== "string" || b.title.length > 100) return { ok: false, reason: "registration.title 은 100자 이하 글자여야 합니다" };
  if (b.supplier !== undefined && b.supplier !== null && typeof b.supplier !== "string") return { ok: false, reason: "registration.supplier 는 글자여야 합니다" };
  const parsed = parseEdit({ spec: b.spec, images: b.images });
  if (!parsed.ok) return parsed;
  const composition = parseSaleComposition(b.saleComposition);
  if (!composition.ok) return composition;
  const policy = parseDetailPolicy(b.policy);
  if (!policy.ok) return policy;
  return { ok: true, override: { title: b.title, spec: parsed.edit.spec, detailImages: parsed.edit.images, supplier: b.supplier as string | null | undefined, saleComposition: composition.value, ...(policy.value ? { policy: policy.value } : {}) } };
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
