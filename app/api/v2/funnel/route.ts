import type { DatabaseSync } from "node:sqlite";
import type { DraftListRow, DraftSaleView, DraftStatus } from "@/ui/src/lib/api/contract/drafts";
import type { FunnelRes } from "@/ui/src/lib/api/contract/funnel";
import { readApprovalLog } from "@/lib/approvalsLog";
import { peekCached } from "@/lib/coupangCache";
import type { SellerProduct } from "@/lib/coupangOps";
import { buildFunnel, type ApprovedDraft, type BatchLog, type CoupangStatusFacts, type DraftFacts, type EconomicsFacts, type FunnelInput, type Got, type ListingFacts, type OrderFacts, type RecommendFacts } from "@/lib/funnel";
import { listingsFileIssue, activeListings } from "@/lib/listings";
import { daysBefore, lastOrdersOkAt, tableExists } from "@/lib/operations";
import { draftCounts, searchDrafts } from "@/lib/productDraft";
import { recommendKeywords } from "@/lib/sourcingRun";
import { draftSaleOf, listRow } from "../_lib/drafts";
import { NO_DB_REASON, fail, message, openReadOnly } from "../_lib/http";
import { summarizeKeywordEconomics } from "../_lib/keywordEconomics";
import { loadSkuList } from "../_lib/skuListLoad";

export const dynamic = "force-dynamic";

/**
 * 판매 퍼널(계약 ui/src/lib/api/contract/funnel.ts) — 키워드 → 후보 → 초안 → 등록 준비 → 쿠팡 등록 → 판매, 단계마다 머문 수·넘어온 비율·막힘.
 * 🔴 저장분만 — 외부 호출 0 · 쓰기 0. 쿠팡 상품 상태는 다른 화면이 채운 조회 캐시를 **들여다보기만** 한다(peekCached — 없으면 "모름").
 * 한 단계가 실패해도 다른 단계는 싣고 그 단계에 사유를 남긴다(숨기지 않는다).
 * 실측(2026-10-11 운영 저장분, 읽기 전용): 한 번 0.6~1.4초 — 대부분 후보 SKU 판정(loadSkuList). 홈은 이 응답을 기다리지 않고 도착하면 그린다.
 */

const tryGot = <T>(what: string, f: () => Got<T>): Got<T> => {
  try {
    return f();
  } catch (error) {
    return { ok: false, reason: `${what}을(를) 읽지 못했습니다 — ${message(error)}` };
  }
};

function recommendOf(db: DatabaseSync): Got<RecommendFacts> {
  const r = recommendKeywords(db, { limit: 1, lane: "screen" });
  if (r.reason || !r.scoredAt || !r.snapshotDate) return { ok: false, reason: r.reason ?? "채점 기록이 없습니다" };
  const pool = new Set(
    (
      db
        .prepare(
          "SELECT keyword FROM keyword_score WHERE snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 0 AND verdict_screen IN ('통과', '확인 대기')",
        )
        .all(r.snapshotDate) as { keyword: string }[]
    ).map((x) => x.keyword),
  );
  return { ok: true, ...r.totals, scoredAt: r.scoredAt, snapshotDate: r.snapshotDate, poolKeywords: pool };
}

/** 후보 상품 있는 키워드 — #17k(app/api/v2/sourcing/keyword-economics)와 같은 원천·같은 조립 */
const LIVE: readonly DraftStatus[] = ["ai_reviewed", "approved", "listed", "draft"];
function economicsOf(db: DatabaseSync): Got<EconomicsFacts> {
  const reasons: string[] = [];
  let skuFailed = false;
  let draftFailed = false;
  let skus: Parameters<typeof summarizeKeywordEconomics>[0] = [];
  try {
    const loaded = loadSkuList(db);
    if (loaded.ok) {
      skus = loaded.rows;
      if (loaded.reason) reasons.push(loaded.reason);
    } else {
      reasons.push(loaded.reason);
      skuFailed = true;
    }
  } catch (error) {
    reasons.push(`후보 SKU 를 읽지 못했습니다 — ${message(error)}`);
    skuFailed = true;
  }
  const drafts: { row: DraftListRow; sale: DraftSaleView }[] = [];
  try {
    for (const status of LIVE) {
      const { drafts: list, total } = searchDrafts(db, { status, limit: 1000 });
      if (total > list.length) reasons.push(`${status} 초안 ${total}건 중 최근 ${list.length}건만 셌습니다`);
      for (const d of list) drafts.push({ row: listRow(d, null), sale: draftSaleOf(d) });
    }
  } catch (error) {
    reasons.push(`초안을 읽지 못했습니다 — ${message(error)}`);
    draftFailed = true;
  }
  if (skuFailed && draftFailed) return { ok: false, reason: reasons.join(" · ") };
  return { ok: true, rows: summarizeKeywordEconomics(skus, drafts), computedAt: new Date().toISOString(), reason: reasons.length ? reasons.join(" · ") : null };
}

function draftsOf(db: DatabaseSync): Got<DraftFacts> {
  if (!tableExists(db, "product_draft")) return { ok: false, reason: "초안 표가 없습니다 — 아직 자동 소싱 전입니다" };
  const c = draftCounts(db);
  const oldest = db.prepare("SELECT MIN(updated_at) o FROM product_draft WHERE status IN ('draft', 'ai_reviewed')").get() as { o: string | null };
  const keywords = new Set(
    (db.prepare("SELECT DISTINCT keyword FROM product_draft WHERE status IN ('draft', 'ai_reviewed', 'approved', 'listed')").all() as { keyword: string }[]).map((r) => r.keyword),
  );
  return { ok: true, counts: { draft: c.draft, ai_reviewed: c.ai_reviewed, approved: c.approved, listed: c.listed, dropped: c.dropped }, oldestReviewAt: oldest.o, keywords };
}

function approvedOf(db: DatabaseSync): Got<{ rows: ApprovedDraft[] }> {
  if (!tableExists(db, "product_draft")) return { ok: false, reason: "초안 표가 없습니다 — 아직 자동 소싱 전입니다" };
  const { drafts, total } = searchDrafts(db, { status: "approved", limit: 1000 });
  if (total > drafts.length) return { ok: false, reason: `승인 초안 ${total}건 — 1,000건 넘게는 세지 않습니다` };
  const scans = new Map<string, { findings: number; error: boolean }>();
  if (tableExists(db, "draft_image_scan")) {
    for (const r of db
      .prepare(
        "SELECT s.draft_id id, json_array_length(COALESCE(s.findings_json, '[]')) f, s.error e FROM draft_image_scan s JOIN product_draft d ON d.id = s.draft_id WHERE d.status = 'approved'",
      )
      .all() as { id: string; f: number | null; e: string | null }[]) scans.set(r.id, { findings: r.f ?? 0, error: Boolean(r.e) });
  }
  return { ok: true, rows: drafts.map((d) => ({ id: d.id, registration: d.registration ?? null, scan: scans.get(d.id) ?? null })) };
}

function batchOf(db: DatabaseSync): BatchLog | null {
  if (!tableExists(db, "access_log")) return null;
  const r = db
    .prepare("SELECT at, detail FROM access_log WHERE action = 'draft-autofill-batch' AND target = 'approved' ORDER BY id DESC LIMIT 1")
    .get() as { at: string; detail: string | null } | undefined;
  return r ? { at: r.at, detail: r.detail ?? "" } : null;
}

function listingsOf(): Got<ListingFacts> {
  const issue = listingsFileIssue();
  if (issue) return { ok: false, reason: issue };
  const ids = [...new Set(activeListings().map((l) => String(l.coupang_product_id)))];
  const requested = new Map<string, boolean>();
  try {
    for (const r of readApprovalLog().records) {
      if (r.action !== "product-create" || r.result !== "ok") continue;
      const id = r.extra?.sellerProductId;
      const req = (r.before as { requestApproval?: unknown } | undefined)?.requestApproval;
      if ((typeof id === "string" || typeof id === "number") && typeof req === "boolean") requested.set(String(id), req);
    }
  } catch {
    // 요청 방식은 덧붙임 — 못 읽으면 "기록 없음"으로 센다
  }
  return { ok: true, ids, requested };
}

/** 쿠팡 상품 목록 — 홈(오늘)·내 상품이 채운 캐시 중 최신. 없으면 null(부르지 않는다) */
function coupangOf(): CoupangStatusFacts | null {
  type Listed = { ok: true; data: { data: SellerProduct[]; truncated: boolean } } | { ok: false };
  const hits = ["home:products:50", "products:list:50"]
    .map((k) => peekCached<Listed>(k))
    .filter((h): h is NonNullable<typeof h> => h !== null && h.data.ok === true)
    .sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime());
  const hit = hits[0];
  if (!hit || !hit.data.ok) return null;
  const status = new Map<string, string | null>();
  for (const p of hit.data.data.data) if (p.sellerProductId != null) status.set(String(p.sellerProductId), p.statusName ?? null);
  return { fetchedAt: hit.fetchedAt.toISOString(), status, truncated: hit.data.data.truncated };
}

function ordersOf(db: DatabaseSync, now: Date): Got<OrderFacts> {
  if (!tableExists(db, "ops_order_line") || !tableExists(db, "ops_snapshot_run")) {
    return { ok: false, reason: "운영 원장이 없습니다 — 판매 적재가 아직 한 번도 돌지 않았습니다" };
  }
  const lines = (
    db
      .prepare("SELECT order_id, json_extract(raw, '$.sellerProductId') sp, quantity FROM ops_order_line WHERE order_date >= ?")
      .all(daysBefore(now, 30)) as { order_id: string; sp: unknown; quantity: number | null }[]
  ).map((r) => ({
    orderId: r.order_id,
    sellerProductId: typeof r.sp === "number" || (typeof r.sp === "string" && r.sp.trim()) ? String(r.sp) : null,
    qty: r.quantity ?? 1,
  }));
  const first = db.prepare("SELECT MIN(started_at) a FROM ops_snapshot_run WHERE orders_ok = 1").get() as { a: string | null };
  return { ok: true, lines, lastOkAt: lastOrdersOkAt(db), firstRunAt: first.a };
}

export async function GET() {
  const now = new Date();
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    // 캐시하지 않는다 — 매일 자동 소싱(lib/dailySourcing.ts)이 초안·대조를 더해도 소싱 캐시를 비우지 않아 낡은 수가 남는다(약 1초, 홈은 기다리지 않는다)
    const economics = tryGot("후보 키워드", () => economicsOf(db));
    const input: FunnelInput = {
      now,
      recommend: tryGot("오늘 추천", () => recommendOf(db)),
      economics,
      drafts: tryGot("초안", () => draftsOf(db)),
      approved: tryGot("승인 초안", () => approvedOf(db)),
      batch: tryGot("자동 채우기 기록", () => ({ ok: true, log: batchOf(db) })),
      listings: tryGot("등록 상품 장부", listingsOf),
      coupang: coupangOf(),
      orders: tryGot("운영 원장", () => ordersOf(db, now)),
    };
    return Response.json(buildFunnel(input) satisfies FunnelRes);
  } catch (error) {
    return fail(`판매 퍼널을 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
