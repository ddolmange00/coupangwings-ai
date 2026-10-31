import type { DatabaseSync } from "node:sqlite";
import { VAT_RATE, calcMargin, DEFAULT_CATEGORY_FEE } from "./margin.ts";
import { readSettings, type Settings } from "./settings.ts";
import { ensurePhase2Tables } from "./sourcingSchema.ts";
import { repriceFromOffers, type ExactOffer, type RepriceResult, type SaleBasis } from "./exactPrice.ts";
import { readDraft, type ProductDraft } from "./productDraft.ts";

/** 초안의 원가 분해. 분해가 없으면 공급가에 배송비가 이미 들어 있다고 보고 배송비를 또 더하지 않는다 */
export function draftCostParts(draft: ProductDraft, settings: Pick<Settings, "outboundShippingFee">): {
  supplyCost: number;
  supplierShip: number;
  customerShip: number;
  feeRate: number;
} {
  const cost = draft.evidence.cost;
  const fee = draft.evidence.pricing?.fee.rate ?? DEFAULT_CATEGORY_FEE;
  return {
    supplyCost: cost?.unit ?? draft.supplyCost,
    supplierShip: cost ? cost.shipBorne : 0,
    customerShip: draft.sourcingMode === "overseas_stock" ? settings.outboundShippingFee : 0,
    feeRate: fee * (1 + VAT_RATE),
  };
}

export function replaceExactOffers(db: DatabaseSync, draftId: string, offers: readonly ExactOffer[], now = new Date()): void {
  ensurePhase2Tables(db);
  const savedAt = now.toISOString();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM draft_exact_offer WHERE draft_id=?").run(draftId);
    const ins = db.prepare(
      `INSERT INTO draft_exact_offer
        (draft_id, url, seller, price, shipping, source, confidence, matched_json, exclude_reason, checked_at, in_stock, overseas, saved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const o of offers) {
      ins.run(
        draftId,
        o.url,
        o.seller,
        o.price,
        o.shipping,
        o.source,
        o.confidence,
        JSON.stringify(o.matched),
        o.excludeReason ?? null,
        o.checkedAt,
        o.inStock == null ? null : o.inStock ? 1 : 0,
        o.overseas ? 1 : 0,
        savedAt,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) != null;
}

export function readExactOffers(db: DatabaseSync, draftId: string): ExactOffer[] {
  if (!hasTable(db, "draft_exact_offer")) return [];
  const rows = db.prepare(
    `SELECT url, seller, price, shipping, source, confidence, matched_json, exclude_reason, checked_at, in_stock, overseas
     FROM draft_exact_offer WHERE draft_id=? ORDER BY id`,
  ).all(draftId) as {
    url: string; seller: string; price: number; shipping: number; source: string; confidence: ExactOffer["confidence"];
    matched_json: string; exclude_reason: string | null; checked_at: string; in_stock: number | null; overseas: number | null;
  }[];
  return rows.map((r) => ({
    url: r.url,
    seller: r.seller,
    price: r.price,
    shipping: r.shipping,
    source: r.source,
    confidence: r.confidence,
    matched: JSON.parse(r.matched_json) as ExactOffer["matched"],
    excludeReason: r.exclude_reason,
    checkedAt: r.checked_at,
    ...(r.in_stock == null ? {} : { inStock: r.in_stock === 1 }),
    ...(r.overseas ? { overseas: true } : {}),
  }));
}

export interface PriceRuleRow {
  basis: SaleBasis | null;
  salePrice: number | null;
  minMarginPrice: number | null;
  lowestExact: number | null;
  note: string;
  autoDrop: boolean;
  updatedAt: string;
}

export function readPriceRule(db: DatabaseSync, draftId: string): PriceRuleRow | null {
  if (!hasTable(db, "draft_price_rule")) return null;
  const row = db.prepare(
    `SELECT basis, sale_price, min_margin_price, lowest_exact, note, auto_drop, updated_at FROM draft_price_rule WHERE draft_id=?`,
  ).get(draftId) as {
    basis: string | null; sale_price: number | null; min_margin_price: number | null; lowest_exact: number | null;
    note: string; auto_drop: number; updated_at: string;
  } | undefined;
  if (!row) return null;
  const basis = row.basis === "exact" || row.basis === "median" || row.basis === "minmargin" ? row.basis : null;
  return {
    basis,
    salePrice: row.sale_price,
    minMarginPrice: row.min_margin_price,
    lowestExact: row.lowest_exact,
    note: row.note,
    autoDrop: row.auto_drop === 1,
    updatedAt: row.updated_at,
  };
}

function writePriceRule(db: DatabaseSync, draftId: string, result: RepriceResult, now: Date): void {
  db.prepare(
    `INSERT INTO draft_price_rule (draft_id, basis, sale_price, min_margin_price, lowest_exact, note, auto_drop, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET
       basis=excluded.basis, sale_price=excluded.sale_price, min_margin_price=excluded.min_margin_price,
       lowest_exact=excluded.lowest_exact, note=excluded.note, auto_drop=excluded.auto_drop, updated_at=excluded.updated_at`,
  ).run(
    draftId,
    result.basis,
    result.salePrice,
    result.minMarginPrice,
    result.lowestExact,
    result.reason,
    result.autoDrop ? 1 : 0,
    now.toISOString(),
  );
}

const REPRICEABLE = new Set(["draft", "ai_reviewed", "ready", "held"]);

/**
 * 저장한 판매처로 판매가를 다시 계산한다.
 * 판매가 칸은 이 함수만 고친다. 승인(approved)·등록(listed)으로는 바꾸지 않는다.
 * 최소마진 미달이면 판매가를 내리지 않고 탈락 사유를 남긴다.
 */
export function repriceDraft(db: DatabaseSync, id: string, now = new Date()): { ok: true; result: RepriceResult; status: string } | { ok: false; status: number; reason: string } {
  ensurePhase2Tables(db);
  const draft = readDraft(db, id);
  if (!draft) return { ok: false, status: 404, reason: `초안을 찾지 못했습니다 — ${id}` };
  if (draft.status === "trashed") return { ok: false, status: 409, reason: "휴지통의 초안입니다" };
  if (draft.status === "approved" || draft.status === "listed") {
    return { ok: false, status: 409, reason: `상태가 '${draft.status}' 인 초안의 판매가는 여기서 바꾸지 않습니다. 승인·등록은 사람만 합니다` };
  }
  if (!REPRICEABLE.has(draft.status) && draft.status !== "dropped") {
    return { ok: false, status: 409, reason: `상태가 '${draft.status}' 인 초안은 가격을 다시 매기지 않습니다` };
  }
  const settings = readSettings();
  const parts = draftCostParts(draft, settings);
  const samples = (draft.evidence.band?.samples ?? []).map((s) => s.price + (s.shippingFee ?? 0));
  const result = repriceFromOffers({
    ...parts,
    offers: readExactOffers(db, id),
    medianSamples: samples,
    undercutWon: settings.undercutWon,
    freshHours: settings.priceFreshHours,
    minProfitWon: settings.minProfitWon,
    now,
  });
  writePriceRule(db, id, result, now);
  if (result.autoDrop) {
    if (draft.status !== "dropped") {
      const line = `⛔ 자동 탈락 — ${result.reason}`;
      const notes = `${line}${draft.reviewNotes ? `\n${draft.reviewNotes}` : ""}`;
      db.prepare(
        `INSERT INTO draft_queue (draft_id, disposition, reason, prev_status, rank, profit_won, decided_at)
         VALUES (?, 'auto_drop', ?, ?, NULL, NULL, ?)
         ON CONFLICT(draft_id) DO UPDATE SET disposition='auto_drop', reason=excluded.reason, decided_at=excluded.decided_at`,
      ).run(id, result.reason, draft.status, now.toISOString());
      db.prepare("UPDATE product_draft SET status='dropped', review_notes=?, updated_at=? WHERE id=?").run(notes, now.toISOString(), id);
    }
    return { ok: true, result, status: "dropped" };
  }
  if (result.salePrice != null && result.basis) {
    const margin = calcMargin({
      sellPrice: result.salePrice,
      costPrice: parts.supplyCost,
      shippingFee: parts.supplierShip + parts.customerShip,
      shippingBearer: parts.supplierShip + parts.customerShip > 0 ? "P" : "S",
      categoryFeeRate: (draft.evidence.pricing?.fee.rate ?? DEFAULT_CATEGORY_FEE),
    });
    db.prepare("UPDATE product_draft SET price_mid=?, margin_rate=?, updated_at=? WHERE id=?").run(
      result.salePrice,
      margin.marginRate,
      now.toISOString(),
      id,
    );
  }
  const status = readDraft(db, id)?.status ?? draft.status;
  return { ok: true, result, status };
}
