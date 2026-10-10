import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { parseOverseasDraftReq, type OverseasDraftRes } from "@/ui/src/lib/api/contract/overseas";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { judge as legalJudge } from "@/lib/legalGate";
import { sourceProductSnapshot } from "@/lib/multiSourceCache";
import { buildOverseasDraft, overseasLegalName } from "@/lib/overseasDraft";
import { overseasLegalBook } from "@/lib/overseasLegalBook";
import { readDraft, recordReview, saveDraft, saveSections } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, logWrite, message, workerName } from "../../../../../_lib/http";
import { overseasAssessOptions } from "../../../../../_lib/overseasOptions";
import { overseasFromPath } from "../../../../../_lib/skuCompare";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 같은 상품·방식을 두 번 누르면 두 번째는 첫 번째를 기다린다(초안 두 벌 방지) */
const inFlight = new Map<string, Promise<Response>>();

/**
 * 해외 SKU → 초안(CP-28 2단계) — S5 해외 상세의 [초안 만들기]. 대표님 결정(2026-10-10): 사입·구매대행 둘 다.
 * 입력: 운영자가 붙인 국내 동일상품(주소·판매가·리뷰 수 — 판매가 근거) + 방식 + 원가 재료(배대지·운임·통관·입고 수량 …).
 * 흐름: 저장된 상품 스냅샷(외부 조회 0) · 환율(일 1회 캐시 — 없으면 1회 조회) · 카테고리 수수료 → lib/overseasDraft.ts buildOverseasDraft(법무 경로 → 원가·판정·추천가 → 초안)
 *       → 저장(product_draft · sourcing_mode · overseas_json) → 검수 큐(사람이 볼 차례 ai_reviewed). 🔴 AI 문장·판독·검수는 돌리지 않는다 — 사람이 사양을 채운다.
 * 🔴 법무 막힘·규칙표 못 읽음·원가 계산 불가·구매대행 한도 초과(구매자 세금)는 422 + 사유. 같은 상품·방식의 살아 있는 초안이 있으면:
 *    검수 전·사람 볼 차례면 그 초안을 새 입력으로 다시 만들고(같은 id), 승인됨이면 409(승인한 내용을 조용히 바꾸지 않는다).
 */
export async function POST(req: NextRequest) {
  const p = overseasFromPath(req.nextUrl.pathname);
  if (!p.ok) return fail(p.reason, 400);
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim().slice(0, 100) ?? "";
  if (!keyword) return fail("발견 키워드가 필요합니다 — 상품 스냅샷이 키워드 단위로 저장됩니다", 400);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseOverseasDraftReq(raw);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const key = `${p.platform}:${p.id}:${parsed.req.mode}`;
  const running = inFlight.get(key);
  if (running) return (await running).clone();
  const job = run(p.platform, p.id, keyword, parsed.req).finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return (await job).clone();
}

async function run(platform: string, itemId: string, keyword: string, r: Extract<ReturnType<typeof parseOverseasDraftReq>, { ok: true }>["req"]): Promise<Response> {
  try {
    const snap = sourceProductSnapshot({ keyword, platform, itemId });
    if (!snap) return fail(`상품 스냅샷을 찾지 못했습니다 — "${keyword}" 로 다시 조회하면 새 스냅샷이 저장됩니다`, 404);
    const opts = await overseasAssessOptions(keyword, new URLSearchParams(), true);
    const item = snap.item;
    const verdict = legalJudge({ name: overseasLegalName(item.title, r.same.title), categoryPath: item.category ? [item.category] : [], keyword });
    const built = buildOverseasDraft({
      item,
      keyword,
      mode: r.mode,
      same: r.same,
      inputs: r.inputs,
      fee: opts.fee ?? null,
      usdKrw: opts.usdKrw ?? null,
      fxAsOf: opts.fxAsOf ?? null,
      verdict: { hits: verdict.hits, reason: verdict.reason },
      book: overseasLegalBook(),
    });
    if (!built.ok) return fail(built.reason, built.status);

    const worker = await workerName();
    const db = new DatabaseSync(DB_PATH);
    try {
      ensureSourcingSchema(db);
      const draft = built.draft;
      const live = db
        .prepare(
          "SELECT id, status FROM product_draft WHERE supply_source=? AND supply_no=? AND sourcing_mode=? AND status IN ('draft','ai_reviewed','approved') ORDER BY created_at DESC LIMIT 1",
        )
        .get(draft.supplySource, draft.supplyNo, r.mode) as { id: string; status: string } | undefined;
      if (live?.status === "approved") {
        return fail(`이 상품·방식의 승인된 초안(${live.id})이 있습니다 — 검수 화면에서 [다시 열기] 한 뒤 다시 만드십시오(승인한 내용을 조용히 바꾸지 않습니다)`, 409);
      }
      if (live) {
        // 검수 전·사람 볼 차례 — 같은 초안을 새 입력으로 다시 만든다(saveDraft 는 draft 상태만 덮는다)
        db.prepare("UPDATE product_draft SET status='draft' WHERE id=?").run(live.id);
        draft.id = live.id;
      }
      const saved = saveDraft(db, draft);
      if (!saved.saved) return fail(`저장 안 됨 — ${saved.reason}`, 409);
      saveSections(db, draft.id, draft.sections ?? []);
      recordReview(db, draft.id, "ai_reviewed", built.reviewNote);
      const stored = readDraft(db, draft.id);
      if (stored) refreshDraftFile(db, stored);
      invalidate("sourcing");
      const judged = built.assessment.judge;
      const note = `${live ? "기존 초안을 새 입력으로 다시 만듦" : "초안 만듦"} — 판정 ${judged.judgement} · ${built.draft.priceBasis === "confirmed" ? `추천 판매가 ${built.draft.price.mid.toLocaleString("ko-KR")}원` : "판매가 직접 정해야 함"} · 상품코드 ${built.sku}`;
      logWrite(worker, "draft-create", draft.id, `해외 ${r.mode} ${platform}:${itemId} · ${keyword} — ${note}`);
      return Response.json({ ok: true, asOf: new Date().toISOString(), draftId: draft.id, existing: Boolean(live), note } satisfies OverseasDraftRes);
    } finally {
      db.close();
    }
  } catch (error) {
    return fail(`초안을 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
