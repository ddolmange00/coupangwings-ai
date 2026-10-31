import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "./db.ts";
import { offerIsFresh } from "./exactPrice.ts";
import { readExactOffers, readPriceRule } from "./exactOfferStore.ts";
import { readDraft, type ProductDraft } from "./productDraft.ts";
import { readSettings } from "./settings.ts";
import { ensurePhase2Tables } from "./sourcingSchema.ts";

/**
 * Ollama 가 없을 때 LLM 단계를 빈 문장으로 채우지 않고 여기에 남긴다.
 * 승인·쿠팡 쓰기는 하지 않는다.
 */

export type AgentTaskKind = "exact_offer" | "vision" | "copy" | "classify" | "adjudicate" | "detail" | "other";

export interface AgentTaskRow {
  id: number;
  draftId: string | null;
  kind: string;
  status: string;
  title: string | null;
  payload: unknown;
  createdAt: string;
  updatedAt: string;
}

export function enqueueAgentTask(
  db: DatabaseSync,
  task: { draftId?: string | null; kind: AgentTaskKind; title?: string | null; payload: unknown },
  now = new Date(),
): number {
  ensurePhase2Tables(db);
  const at = now.toISOString();
  const result = db.prepare(
    `INSERT INTO agent_task (draft_id, kind, status, title, payload_json, created_at, updated_at)
     VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
  ).run(task.draftId ?? null, task.kind, task.title ?? null, JSON.stringify(task.payload ?? {}), at, at);
  return Number(result.lastInsertRowid);
}

/** 저장소가 없어도 파이프라인을 막지 않는다. 실패하면 null */
export function enqueueAgentTaskSafe(task: { draftId?: string | null; kind: AgentTaskKind; title?: string | null; payload: unknown }): number | null {
  try {
    const db = new DatabaseSync(DB_PATH);
    try {
      return enqueueAgentTask(db, task);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) != null;
}

export function listPendingTasks(db: DatabaseSync, limit = 50): AgentTaskRow[] {
  if (!hasTable(db, "agent_task")) return [];
  const rows = db.prepare(
    `SELECT id, draft_id, kind, status, title, payload_json, created_at, updated_at
     FROM agent_task WHERE status='pending' ORDER BY id ASC LIMIT ?`,
  ).all(Math.min(100, Math.max(1, limit))) as {
    id: number; draft_id: string | null; kind: string; status: string; title: string | null; payload_json: string; created_at: string; updated_at: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    draftId: r.draft_id,
    kind: r.kind,
    status: r.status,
    title: r.title,
    payload: safeJson(r.payload_json),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export interface AgentQueueItem {
  taskId: number | null;
  draftId: string | null;
  kind: string;
  title: string | null;
  reason: string;
  model: string | null;
  options: string | null;
  supplier: { source: string; no: string; url: string; cost: number } | null;
  images: string[];
  evidence: {
    priceBasis: string | null;
    priceMid: number | null;
    saleBasis: string | null;
    saleNote: string | null;
    matchedTitle: string | null;
    bandMedian: number | null;
    offers: number;
  } | null;
  createdAt: string;
}

function draftFacts(draft: ProductDraft) {
  const sections = draft.sections ?? [];
  const spec = sections.find((s) => s.kind === "spec");
  const modelLine = spec?.body.split("\n").find((l) => /모델|품번/.test(l)) ?? spec?.data?.["모델"] ?? null;
  const option = sections.find((s) => s.kind === "option")?.body ?? null;
  const images = sections.filter((s) => s.kind === "image").flatMap((s) => s.body.split("\n").map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u)));
  return {
    model: modelLine,
    options: option,
    supplier: { source: draft.supplySource, no: draft.supplyNo, url: draft.supplyUrl, cost: draft.supplyCost },
    images,
    evidence: {
      priceBasis: draft.priceBasis,
      priceMid: draft.price.mid,
      saleBasis: null as string | null,
      saleNote: null as string | null,
      matchedTitle: draft.evidence.matched?.title ?? null,
      bandMedian: draft.evidence.band?.median ?? null,
      offers: 0,
    },
  };
}

function needsExact(db: DatabaseSync, draftId: string, now: Date): boolean {
  const settings = readSettings();
  const offers = readExactOffers(db, draftId);
  const fresh = offers.some((o) => (o.confidence === "confirmed" || o.confidence === "photo_spec") && offerIsFresh(o.checkedAt, now, settings.priceFreshHours) && o.inStock !== false && o.overseas !== true);
  return !fresh;
}

/**
 * 숏리스트 중 동일상품 실판매가가 없는 초안과, 파이프라인이 남겨 둔 LLM 작업.
 * 승인·등록 정보는 없다.
 */
export function buildAgentQueue(db: DatabaseSync, now = new Date()): AgentQueueItem[] {
  const out: AgentQueueItem[] = [];
  const seen = new Set<string>();
  const hasDraft = hasTable(db, "product_draft") && hasTable(db, "draft_queue");
  if (hasDraft) {
    const ids = db.prepare(
      `SELECT q.draft_id id FROM draft_queue q
       JOIN product_draft d ON d.id = q.draft_id
       WHERE q.disposition='shortlist' AND d.status IN ('ai_reviewed','ready','held')
       ORDER BY q.rank ASC`,
    ).all() as { id: string }[];
    for (const { id } of ids) {
      if (!needsExact(db, id, now)) continue;
      const draft = readDraft(db, id);
      if (!draft) continue;
      const facts = draftFacts(draft);
      const rule = readPriceRule(db, id);
      facts.evidence.saleBasis = rule?.basis ?? null;
      facts.evidence.saleNote = rule?.note ?? null;
      facts.evidence.offers = readExactOffers(db, id).length;
      seen.add(`${id}:exact_offer`);
      out.push({
        taskId: null,
        draftId: id,
        kind: "exact_offer",
        title: draft.title,
        reason: "동일상품 실판매가(모델·용량·수량·구성·옵션 일치)가 없거나 유효 시간이 지났습니다",
        model: facts.model,
        options: facts.options,
        supplier: facts.supplier,
        images: facts.images,
        evidence: facts.evidence,
        createdAt: now.toISOString(),
      });
    }
  }
  for (const task of listPendingTasks(db, 50)) {
    const key = `${task.draftId ?? ""}:${task.kind}`;
    if (seen.has(key)) continue;
    const draft = task.draftId ? readDraft(db, task.draftId) : null;
    const facts = draft ? draftFacts(draft) : null;
    out.push({
      taskId: task.id,
      draftId: task.draftId,
      kind: task.kind,
      title: task.title ?? draft?.title ?? null,
      reason: "LLM 을 부르지 못해 대기 중입니다. 빈 값으로 채우지 않았습니다.",
      model: facts?.model ?? null,
      options: facts?.options ?? null,
      supplier: facts?.supplier ?? null,
      images: facts?.images ?? [],
      evidence: facts?.evidence ?? null,
      createdAt: task.createdAt,
    });
  }
  return out;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { raw };
  }
}
