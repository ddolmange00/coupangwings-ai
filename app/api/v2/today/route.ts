import type { TodayRes, TodaySourcing } from "@/ui/src/lib/api/contract/today";
import { cachedCall, fetchedAtOf } from "@/lib/coupangCache";
import {
  fetchInquiries,
  fetchOrders,
  fetchProducts,
  fetchReturns,
  fetchRevenue,
  fetchViolations,
  unwrap,
  VIOLATION_TYPES,
  type Inquiry,
  type OrderSheet,
  type ReturnRequest,
  type SellerProduct,
} from "@/lib/coupangOps";
import { matchSummary, watchAlerts } from "@/lib/db";
import { storedListingTallies } from "@/lib/listingCheckStore";
import { env } from "@/lib/env";
import { checkFloor } from "@/lib/priceFloor";
import { readSettings } from "@/lib/settings";
import { message, openReadOnly } from "../_lib/http";
import { buildGoal, buildRows, oldest, type Tally } from "../_lib/today";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** 동시 호출은 429 — 한 묶음 안에서는 순차로(app/TodayCards.tsx series 와 같은 간격) */
async function series<T, R>(items: readonly T[], fn: (x: T) => Promise<R>, gapMs = 250): Promise<R[]> {
  const out: R[] = [];
  for (const it of items) {
    if (out.length) await new Promise((r) => setTimeout(r, gapMs));
    out.push(await fn(it));
  }
  return out;
}
const gap = () => new Promise((r) => setTimeout(r, 250));

/**
 * #7 오늘 — 처리 대기 8행 · 이번 달 목표 · 소싱 1줄을 한 번에(S1 완료 조건 ① 첫 진입 요청 1회).
 * 쿠팡은 캐시(scope home) 경유 · 순차. DB 는 읽기 전용. 🔴 부작용 0(캐시 채우기 말고는).
 */
export async function GET() {
  const now = new Date();
  const vendorSet = Boolean(env().COUPANG_VENDOR_ID);
  const tallies: Parameters<typeof buildRows>[0] = {};

  // ── DB: 검수 대기 · 공급사 경보 · 소싱 줄 ──
  const sourcing: TodaySourcing = { lastScoredAt: null, passed: null, profitableSkus: null, reason: null };
  const db = openReadOnly();
  if (!db) {
    tallies.review = { error: "저장소 파일이 없습니다 — 아직 수집 전입니다" };
    sourcing.reason = "저장소 파일이 없습니다 — 아직 수집 전입니다";
  } else {
    try {
      const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) !== undefined;
      if (has("product_draft")) {
        const queued = has("draft_queue")
          ? (db.prepare(
              `SELECT COUNT(*) n, MIN(d.updated_at) o FROM draft_queue q
               JOIN product_draft d ON d.id = q.draft_id
               WHERE q.disposition='shortlist' AND d.status IN ('ai_reviewed','ready')`,
            ).get() as { n: number; o: string | null })
          : null;
        const r = queued && queued.n > 0
          ? queued
          : (db.prepare("SELECT COUNT(*) n, MIN(updated_at) o FROM product_draft WHERE status='ai_reviewed'").get() as { n: number; o: string | null });
        tallies.review = { count: r.n, oldestAt: oldest([r.o]), ...(queued && queued.n > 0 ? { note: "승인 대기 상위 N건" } : {}) };
      } else tallies.review = { count: 0, oldestAt: null, note: "초안 표 없음(아직 자동 소싱 전)" };
      if (has("keyword_score")) {
        const s = db
          .prepare(
            `SELECT MAX(scored_at) at,
                    SUM(CASE WHEN verdict_screen='통과' AND legal_blocked=0 AND scope_blocked=0 THEN 1 ELSE 0 END) passed
             FROM keyword_score WHERE snapshot_date=(SELECT MAX(snapshot_date) FROM keyword_score)`,
          )
          .get() as { at: string | null; passed: number | null };
        sourcing.lastScoredAt = s.at || null;
        sourcing.passed = s.at ? (s.passed ?? 0) : null;
        if (!s.at) sourcing.reason = "채점 전입니다 — 수집이 끝나면 채워집니다";
      } else sourcing.reason = "채점 표가 없습니다 — 아직 수집 전입니다";
    } catch (error) {
      tallies.review = { error: `초안을 세지 못했습니다 — ${message(error)}` };
      sourcing.reason = `소싱 요약을 읽지 못했습니다 — ${message(error)}`;
    } finally {
      db.close();
    }
  }
  const match = matchSummary();
  if (match.ok) sourcing.profitableSkus = match.data.profitable;
  else if (!sourcing.reason) sourcing.reason = match.reason;
  const alerts = watchAlerts(200);
  tallies.supplier = alerts.ok
    ? (() => {
        const open = alerts.data.filter((a) => !a.resolved);
        return { count: open.length, oldestAt: oldest(open.map((a) => a.created_at)) };
      })()
    : { error: alerts.reason };
  // 반려된 상품 · 가격 조정 제안 — 저장된 마지막 점검(쿠팡 호출 0)
  const listingTallies = storedListingTallies(now);
  tallies.rejected = listingTallies.rejected;
  tallies.priceCheck = listingTallies.price;

  // ── 쿠팡(업체코드가 있을 때만, 순차) ──
  let sales: number | null = null;
  let revenueError: string | null = null;
  if (vendorSet) {
    const orders = async (code: "ACCEPT" | "INSTRUCT"): Promise<Tally> => {
      const r = unwrap<OrderSheet>((await cachedCall(`home:orders:${code}:d7`, () => fetchOrders(code, 7))).data);
      return r.error ? { error: r.error } : { count: r.rows.length, oldestAt: oldest(r.rows.map((o) => o.orderedAt)) };
    };
    tallies.paid = await orders("ACCEPT");
    await gap();
    tallies.invoice = await orders("INSTRUCT");
    await gap();
    const inq = (await cachedCall("home:inquiries:NOANSWER", () => fetchInquiries("NOANSWER"))).data;
    tallies.inquiry = inq.ok
      ? (() => {
          const rows: Inquiry[] = inq.data.data?.content ?? [];
          return { count: rows.length, oldestAt: oldest(rows.map((q) => q.inquiryAt)) };
        })()
      : { error: `${inq.status ?? "-"} ${inq.reason}` };
    await gap();
    const ret = unwrap<ReturnRequest>((await cachedCall("home:returns:7", () => fetchReturns(7))).data);
    tallies.return = ret.error
      ? { error: ret.error }
      : (() => {
          const pending = ret.rows.filter((r) => r.receiptStatus !== "RETURNS_COMPLETED");
          return { count: pending.length, oldestAt: oldest(pending.map((r) => r.createdAt)) };
        })();
    await gap();
    const blocking = VIOLATION_TYPES.filter((v) => v.severity === "노출제한");
    const vio = await series(blocking, async (v) => unwrap<SellerProduct>((await cachedCall(`home:violations:${v.code}`, () => fetchViolations(v.code))).data));
    const vioError = vio.find((v) => v.error)?.error;
    tallies.blocked = vioError ? { error: vioError } : { count: vio.reduce((n, v) => n + v.rows.length, 0), oldestAt: null };
    await gap();
    const products = unwrap<SellerProduct>((await cachedCall("home:products:50", () => fetchProducts(50))).data);
    if (products.error) tallies.floor = { error: products.error };
    else {
      const checks = products.rows.map((p) =>
        checkFloor(p.sellerProductId ? String(p.sellerProductId) : (p.sellerProductName ?? null), (p as { salePrice?: number }).salePrice ?? null),
      );
      const unknown = checks.filter((c) => c.status === "unknown").length;
      tallies.floor = {
        count: checks.filter((c) => c.status === "below").length,
        oldestAt: null,
        note: unknown ? `상품 ${products.rows.length}개 중 ${unknown}개 판정 불가(원가·판매가 미확인)` : `상품 ${products.rows.length}개 확인`,
      };
    }
    await gap();
    const rev = unwrap((await cachedCall("home:revenue:30", () => fetchRevenue(30))).data);
    if (rev.error) revenueError = rev.error;
    else sales = rev.rows.reduce((s, r) => s + (r.saleAmount ?? r.settlementAmount ?? 0), 0);
  } else {
    revenueError = "쿠팡 업체코드(COUPANG_VENDOR_ID)가 비어 정산을 부르지 못했습니다";
  }

  try {
    const settings = readSettings();
    const fetched = vendorSet ? fetchedAtOf("home") : null;
    return Response.json({
      ok: true,
      asOf: now.toISOString(),
      rows: buildRows(tallies, vendorSet),
      vendorMissing: vendorSet ? null : "쿠팡 업체코드가 설정되지 않아 주문·문의·반품·상품 행을 부르지 못했습니다",
      goal: buildGoal(settings.monthlyTarget, settings.updatedAt !== null, sales, revenueError, now),
      sourcing,
      coupangFetchedAt: fetched ? fetched.toISOString() : null,
    } satisfies TodayRes);
  } catch (error) {
    return Response.json({ ok: false, reason: `오늘 화면을 만들지 못했습니다 — ${message(error)}` }, { status: 500 });
  }
}
