import type { DatabaseSync } from "node:sqlite";
import { calcMargin, DEFAULT_CATEGORY_FEE } from "./margin.ts";
import { readDraft, type DraftStatus, type ProductDraft } from "./productDraft.ts";
import { checkDraftForReady } from "./registerCheck.ts";
import { readScan } from "./imageClaims.ts";
import { readSettings } from "./settings.ts";
import { ensurePhase2Tables } from "./sourcingSchema.ts";
import { evidenceRankOf, rankShortlist, type RankCandidate, type RankDecision } from "./shortlist.ts";
import { draftCostParts, readPriceRule } from "./exactOfferStore.ts";
import { trademarkBadges, trademarkTitles } from "./trademarkStore.ts";

/**
 * 승인 대기를 상위 N건으로 자른다.
 * 탈락·보류는 status 와 draft_queue 사유만 바꾼다. 행을 지우지 않는다.
 * prev_status 를 남겨 되돌릴 수 있다. approved·listed 는 건드리지 않는다.
 */

const CANDIDATE_SQL = `
  SELECT id FROM product_draft
  WHERE status IN ('ai_reviewed','ready','held')
     OR id IN (SELECT draft_id FROM draft_queue WHERE disposition='auto_drop')
`;

function queueNote(notes: string | null, line: string): string {
  const rest = (notes ?? "")
    .split("\n")
    .filter((l) => l && !l.startsWith("⛔ 자동 탈락") && !l.startsWith("· 승인 대기"))
    .join("\n");
  return rest ? `${line}\n${rest}` : line;
}

function money(n: number): string {
  return `${Math.round(n).toLocaleString("ko-KR")}원`;
}

export function candidatesOf(db: DatabaseSync): ProductDraft[] {
  ensurePhase2Tables(db);
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_draft'").get();
  if (!has) return [];
  const ids = db.prepare(CANDIDATE_SQL).all() as { id: string }[];
  const out: ProductDraft[] = [];
  for (const { id } of ids) {
    const draft = readDraft(db, id);
    if (draft && draft.status !== "approved" && draft.status !== "listed" && draft.status !== "trashed") out.push(draft);
  }
  return out;
}

export function toRankCandidate(draft: ProductDraft, trademarkBlock: string | null, saleBasis: "exact" | "median" | "minmargin" | null): RankCandidate {
  const settings = readSettings();
  const parts = draftCostParts(draft, settings);
  let profitWon: number | null = null;
  let marginRate: number | null = null;
  if (draft.price.mid > 0 && parts.supplyCost > 0) {
    const margin = calcMargin({
      sellPrice: draft.price.mid,
      costPrice: parts.supplyCost,
      shippingFee: parts.supplierShip + parts.customerShip,
      shippingBearer: parts.supplierShip + parts.customerShip > 0 ? "P" : "S",
      categoryFeeRate: draft.evidence.pricing?.fee.rate ?? DEFAULT_CATEGORY_FEE,
    });
    profitWon = margin.margin;
    marginRate = margin.marginRate;
  }
  const lines = (draft.reviewNotes ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("🔴"));
  const bits = [trademarkBlock, ...lines].filter((x): x is string => Boolean(x));
  let dropReason: string | null = null;
  let below = false;
  if (profitWon != null && profitWon < settings.minProfitWon) {
    below = true;
    dropReason = `기대이익 ${money(profitWon)} < 최소이익 ${money(settings.minProfitWon)}. 낮춰 팔지 않고 탈락합니다.`;
  } else if (marginRate != null && marginRate < settings.minMarginRate) {
    below = true;
    dropReason = `마진율 ${(marginRate * 100).toFixed(1)}% < 최소마진율 ${(settings.minMarginRate * 100).toFixed(1)}%. 낮춰 팔지 않고 탈락합니다.`;
  }
  return {
    id: draft.id,
    title: draft.title,
    profitWon,
    marginRate,
    evidenceRank: evidenceRankOf(saleBasis, draft.priceBasis),
    demand: draft.evidence.band?.soldSamples ?? draft.evidence.marketQuality?.reviewCount ?? null,
    competition: draft.evidence.competition?.sellerCount ?? null,
    complianceBlock: bits.length > 0,
    complianceReason: bits.length ? bits.join(" · ") : null,
    belowMinProfit: below,
    dropReason,
  };
}

export interface ApplyResult {
  limit: number;
  decisions: RankDecision[];
}

/** 지금 후보를 다시 자르고 상태·사유를 기록한다. 이미 같은 결론이면 메모를 더 쌓지 않는다 */
export function applyShortlist(db: DatabaseSync, now = new Date()): ApplyResult {
  ensurePhase2Tables(db);
  const settings = readSettings();
  const drafts = candidatesOf(db);
  const tm = trademarkBadges(db, drafts.map((d) => ({ id: d.id, titles: trademarkTitles(d.title, d.registration?.title) })));
  const candidates = drafts.map((d) => {
    const badge = tm.get(d.id);
    const block = badge?.level === "BLOCK" ? badge.brands.join(", ") || badge.level : null;
    const basis = readPriceRule(db, d.id)?.basis ?? null;
    return { draft: d, rank: toRankCandidate(d, block, basis) };
  });
  const decisions = rankShortlist(candidates.map((c) => c.rank), settings.shortlistLimit);
  const byId = new Map(candidates.map((c) => [c.draft.id, c.draft]));
  const at = now.toISOString();
  const upsert = db.prepare(
    `INSERT INTO draft_queue (draft_id, disposition, reason, prev_status, rank, profit_won, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET
       disposition=excluded.disposition, reason=excluded.reason, rank=excluded.rank,
       profit_won=excluded.profit_won, decided_at=excluded.decided_at`,
  );
  const update = db.prepare("UPDATE product_draft SET status=?, review_notes=?, updated_at=? WHERE id=?");
  for (const decision of decisions) {
    const draft = byId.get(decision.id);
    if (!draft) continue;
    const existing = db.prepare("SELECT prev_status, disposition, reason FROM draft_queue WHERE draft_id=?").get(decision.id) as
      | { prev_status: string | null; disposition: string; reason: string }
      | undefined;
    const prev = existing?.prev_status ?? (draft.status === "dropped" ? "ai_reviewed" : draft.status);
    let next: DraftStatus = draft.status;
    if (decision.kind === "auto_drop") next = "dropped";
    else if (decision.kind === "held") next = "held";
    else {
      const badge = tm.get(draft.id);
      const block = badge?.level === "BLOCK" ? badge.brands.join(", ") : null;
      next = checkDraftForReady(draft, readScan(db, draft.id), block).ready ? "ready" : "ai_reviewed";
    }
    const line = decision.kind === "auto_drop"
      ? `⛔ 자동 탈락 — ${decision.reason}`
      : decision.kind === "held"
        ? `· 승인 대기 보류 — ${decision.reason}`
        : `· 승인 대기 ${decision.rank}위 — ${decision.reason}`;
    const same = existing?.disposition === decision.kind && existing.reason === decision.reason && draft.status === next;
    if (!same) update.run(next, queueNote(draft.reviewNotes, line), at, draft.id);
    upsert.run(decision.id, decision.kind, decision.reason, prev, decision.rank, decision.profitWon == null ? null : Math.round(decision.profitWon), at);
  }
  return { limit: settings.shortlistLimit, decisions };
}

/** 자동 탈락·보류를 이전 상태로 되돌린다. 승인하지 않는다 */
export function restoreQueueDecision(db: DatabaseSync, id: string, now = new Date()): { ok: true; status: string } | { ok: false; status: number; reason: string } {
  ensurePhase2Tables(db);
  const draft = readDraft(db, id);
  if (!draft) return { ok: false, status: 404, reason: `초안을 찾지 못했습니다 — ${id}` };
  if (draft.status === "approved" || draft.status === "listed") {
    return { ok: false, status: 409, reason: "승인·등록된 초안은 여기서 되돌리지 않습니다" };
  }
  const row = db.prepare("SELECT prev_status, disposition FROM draft_queue WHERE draft_id=?").get(id) as { prev_status: string | null; disposition: string } | undefined;
  if (!row) return { ok: false, status: 409, reason: "큐 판정이 없습니다 — 되돌릴 기록이 없습니다" };
  const back = row.prev_status === "ready" || row.prev_status === "held" || row.prev_status === "ai_reviewed" || row.prev_status === "draft"
    ? row.prev_status
    : "ai_reviewed";
  const notes = queueNote(draft.reviewNotes, `· 큐 판정을 되돌림 — 이전 상태 ${back}`);
  db.prepare("UPDATE product_draft SET status=?, review_notes=?, updated_at=? WHERE id=?").run(back, notes, now.toISOString(), id);
  db.prepare("DELETE FROM draft_queue WHERE draft_id=?").run(id);
  return { ok: true, status: back };
}
