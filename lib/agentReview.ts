import type { DatabaseSync } from "node:sqlite";
import { AGENT_VERDICTS, type AgentEvidence, type AgentMarginSummary, type AgentReview, type AgentVerdict } from "../ui/src/lib/api/contract/drafts.ts";
import { normalizeWorkerName } from "./worker.ts";

/**
 * 외부 에이전트 검수 — HTTP 로 받은 조언을 draft_agent_review 에만 남긴다.
 *
 * 🔴 이 모듈은 초안 status·판매가·registration_json·확인 표시(legalAck 등)를 쓰지 않는다.
 *    recordReview 를 부르지 않는다. 승인된 초안에 남겨도 승인이 풀리지 않는다.
 * 🔴 suggestedPrice·margin 은 제안이다. product_draft.price_* 에 반영하지 않는다.
 */

const NOTES_MAX = 4000;
const RATIONALE_MAX = 1000;
const BLOCKER_MAX = 300;
const BLOCKERS_MAX = 30;
const EVIDENCE_MAX = 20;
const URL_MAX = 500;
const NOTE_MAX = 200;
const SUMMARY_MAX = 1000;
const PRICE_MAX = 100_000_000;
const LIST_DEFAULT = 20;

export interface AgentReviewInput {
  reviewer: string;
  verdict: AgentVerdict;
  notes: string;
  suggestedPrice: number | null;
  priceRationale: string | null;
  evidence: AgentEvidence[];
  blockers: string[];
  margin: AgentMarginSummary | null;
}

export type ParseAgentReview = { ok: true; review: AgentReviewInput } | { ok: false; reason: string };

const chars = (s: string) => [...s].length;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const badControl = (s: string) => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s);

function text(raw: unknown, label: string, max: number, emptyOk: boolean): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== "string") return { ok: false, reason: `${label} 는 글자여야 합니다` };
  if (badControl(raw)) return { ok: false, reason: `${label} 에 제어문자가 들어 있습니다` };
  const value = raw.trim();
  if (!value && !emptyOk) return { ok: false, reason: `${label} 이(가) 비어 있습니다` };
  if (chars(value) > max) return { ok: false, reason: `${label} 은(는) ${max}자 이하여야 합니다 — 지금 ${chars(value)}자` };
  return { ok: true, value };
}

function wonInt(raw: unknown, label: string, allowZero: boolean): { ok: true; value: number } | { ok: false; reason: string } {
  if (!isInt(raw)) return { ok: false, reason: `${label} 는 원 단위 정수여야 합니다` };
  if (raw > PRICE_MAX) return { ok: false, reason: `${label} 가 너무 큽니다 — ${PRICE_MAX.toLocaleString("ko-KR")}원 이하` };
  if (raw < 0 || (!allowZero && raw === 0)) return { ok: false, reason: `${label} 는 ${allowZero ? "0" : "1"}원 이상이어야 합니다` };
  return { ok: true, value: raw };
}

function httpUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url || chars(url) > URL_MAX || /\s/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

/** 요청 본문 → 저장할 검수. 모르는 칸(decision·legalAck·status·price)은 무시한다 — 그 칸으로 초안을 바꾸지 않기 위해서다. */
export function parseAgentReview(body: unknown): ParseAgentReview {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "JSON 객체 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  const reviewer = normalizeWorkerName(b.reviewer);
  if (!reviewer.ok) return { ok: false, reason: `reviewer — ${reviewer.reason}` };
  if (typeof b.verdict !== "string" || !(AGENT_VERDICTS as readonly string[]).includes(b.verdict)) {
    return { ok: false, reason: `verdict 는 ${AGENT_VERDICTS.join(" · ")} 중 하나여야 합니다 — ${String(b.verdict)}` };
  }
  const notes = text(b.notes, "notes", NOTES_MAX, false);
  if (!notes.ok) return notes;

  let suggestedPrice: number | null = null;
  if (b.suggestedPrice !== undefined && b.suggestedPrice !== null) {
    const price = wonInt(b.suggestedPrice, "suggestedPrice", false);
    if (!price.ok) return price;
    suggestedPrice = price.value;
  }
  let priceRationale: string | null = null;
  if (b.priceRationale !== undefined && b.priceRationale !== null) {
    const why = text(b.priceRationale, "priceRationale", RATIONALE_MAX, true);
    if (!why.ok) return why;
    priceRationale = why.value || null;
  }
  if (suggestedPrice !== null && !priceRationale) return { ok: false, reason: "suggestedPrice 를 내면 priceRationale(왜 그 가격인지)이 필요합니다" };

  const evidence: AgentEvidence[] = [];
  if (b.evidence !== undefined) {
    if (!Array.isArray(b.evidence) || b.evidence.length > EVIDENCE_MAX) return { ok: false, reason: `evidence 는 ${EVIDENCE_MAX}개 이하의 배열이어야 합니다` };
    for (const [i, item] of b.evidence.entries()) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, reason: `evidence[${i}] 는 { url, price?, note? } 객체여야 합니다` };
      const row = item as Record<string, unknown>;
      if (typeof row.url !== "string") return { ok: false, reason: `evidence[${i}].url 은 http(s) 주소여야 합니다` };
      const url = httpUrl(row.url);
      if (!url) return { ok: false, reason: `evidence[${i}].url 은 http(s) 주소여야 합니다 — ${String(row.url).slice(0, 80)}` };
      let price: number | null = null;
      if (row.price !== undefined && row.price !== null) {
        const parsed = wonInt(row.price, `evidence[${i}].price`, false);
        if (!parsed.ok) return parsed;
        price = parsed.value;
      }
      let note: string | null = null;
      if (row.note !== undefined && row.note !== null) {
        const parsed = text(row.note, `evidence[${i}].note`, NOTE_MAX, true);
        if (!parsed.ok) return parsed;
        note = parsed.value || null;
      }
      evidence.push({ url, price, note });
    }
  }

  const blockers: string[] = [];
  if (b.blockers !== undefined) {
    if (!Array.isArray(b.blockers) || b.blockers.length > BLOCKERS_MAX) return { ok: false, reason: `blockers 는 ${BLOCKERS_MAX}개 이하의 글자 배열이어야 합니다` };
    for (const [i, item] of b.blockers.entries()) {
      const parsed = text(item, `blockers[${i}]`, BLOCKER_MAX, true);
      if (!parsed.ok) return parsed;
      if (parsed.value) blockers.push(parsed.value);
    }
  }

  let margin: AgentMarginSummary | null = null;
  if (b.margin !== undefined && b.margin !== null) {
    if (typeof b.margin !== "object" || Array.isArray(b.margin)) return { ok: false, reason: "margin 은 { summary, supplyCost?, salePrice?, marginRate? } 객체여야 합니다" };
    const m = b.margin as Record<string, unknown>;
    const summary = text(m.summary, "margin.summary", SUMMARY_MAX, false);
    if (!summary.ok) return summary;
    const money = (key: "supplyCost" | "salePrice"): { ok: true; value: number | null } | { ok: false; reason: string } => {
      if (m[key] === undefined || m[key] === null) return { ok: true, value: null };
      return wonInt(m[key], `margin.${key}`, true);
    };
    const supplyCost = money("supplyCost");
    if (!supplyCost.ok) return supplyCost;
    const salePrice = money("salePrice");
    if (!salePrice.ok) return salePrice;
    let marginRate: number | null = null;
    if (m.marginRate !== undefined && m.marginRate !== null) {
      if (typeof m.marginRate !== "number" || !Number.isFinite(m.marginRate) || m.marginRate < 0 || m.marginRate >= 1) {
        return { ok: false, reason: "margin.marginRate 는 0 이상 1 미만이어야 합니다 — 15% 는 0.15" };
      }
      marginRate = m.marginRate;
    }
    margin = { summary: summary.value, supplyCost: supplyCost.value, salePrice: salePrice.value, marginRate };
  }

  return {
    ok: true,
    review: { reviewer: reviewer.name, verdict: b.verdict as AgentVerdict, notes: notes.value, suggestedPrice, priceRationale, evidence, blockers, margin },
  };
}

interface AgentRow {
  id: number;
  draft_id: string;
  reviewer: string;
  verdict: string;
  notes: string;
  suggested_price: number | null;
  price_rationale: string | null;
  evidence_json: string;
  blockers_json: string;
  margin_json: string | null;
  created_at: string;
}

function tableExists(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='draft_agent_review'").get() !== undefined;
}

function rowOf(row: AgentRow): AgentReview {
  const verdict = (AGENT_VERDICTS as readonly string[]).includes(row.verdict) ? (row.verdict as AgentVerdict) : null;
  if (!verdict) throw new Error(`저장된 외부 검수 판정을 읽지 못했습니다 — ${row.verdict}`);
  const evidence = JSON.parse(row.evidence_json) as AgentEvidence[];
  const blockers = JSON.parse(row.blockers_json) as string[];
  const margin = row.margin_json ? (JSON.parse(row.margin_json) as AgentMarginSummary) : null;
  if (!Array.isArray(evidence) || !Array.isArray(blockers)) throw new Error(`저장된 외부 검수 본문을 읽지 못했습니다 — ${row.id}`);
  return {
    id: row.id,
    draftId: row.draft_id,
    reviewer: row.reviewer,
    verdict,
    notes: row.notes,
    suggestedPrice: row.suggested_price,
    priceRationale: row.price_rationale,
    evidence,
    blockers,
    margin,
    createdAt: row.created_at,
  };
}

/** 새것 먼저. 표가 없으면(읽기 전용 옛 DB) 빈 배열 — 초안 화면이 그 때문에 죽지 않게. */
export function listAgentReviews(db: DatabaseSync, draftId: string, limit = LIST_DEFAULT): AgentReview[] {
  if (!tableExists(db)) return [];
  const n = Math.min(50, Math.max(1, limit));
  const rows = db.prepare("SELECT * FROM draft_agent_review WHERE draft_id=? ORDER BY id DESC LIMIT ?").all(draftId, n) as unknown as AgentRow[];
  return rows.map(rowOf);
}

/**
 * 검수 한 줄을 추가한다. 호출부가 ensureSourcingSchema 를 먼저 부른다.
 * 🔴 product_draft 는 갱신하지 않는다(updated_at·status·가격 포함).
 */
export function insertAgentReview(db: DatabaseSync, draftId: string, review: AgentReviewInput, now = new Date()): AgentReview {
  const createdAt = now.toISOString();
  const inserted = db
    .prepare(
      `INSERT INTO draft_agent_review (
         draft_id, reviewer, verdict, notes, suggested_price, price_rationale, evidence_json, blockers_json, margin_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      draftId,
      review.reviewer,
      review.verdict,
      review.notes,
      review.suggestedPrice,
      review.priceRationale,
      JSON.stringify(review.evidence),
      JSON.stringify(review.blockers),
      review.margin ? JSON.stringify(review.margin) : null,
      createdAt,
    );
  const id = Number(inserted.lastInsertRowid);
  const row = db.prepare("SELECT * FROM draft_agent_review WHERE id=?").get(id) as AgentRow | undefined;
  if (!row) throw new Error("외부 검수를 저장한 뒤 다시 읽지 못했습니다");
  return rowOf(row);
}

/** access_log detail — 판정과 메모 앞부분. 판매가를 바꿨다는 말이 되지 않게 '미반영'을 붙인다. */
export function agentReviewLogDetail(review: AgentReviewInput): string {
  const price = review.suggestedPrice !== null ? ` · 제안 ${review.suggestedPrice.toLocaleString("ko-KR")}원(미반영)` : "";
  const blocks = review.blockers.length ? ` · 막힘 ${review.blockers.length}` : "";
  const note = review.notes.replace(/\s+/g, " ").trim();
  return [...`${review.verdict}${price}${blocks} — ${note}`].slice(0, 500).join("");
}
