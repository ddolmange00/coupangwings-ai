import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { DraftFromSkuRes } from "@/ui/src/lib/api/contract/drafts";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { readDraft } from "@/lib/productDraft";
import { realRunDeps } from "@/lib/sourcingDeps";
import { draftOne } from "@/lib/sourcingRun";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

/** 같은 SKU 를 두 번 누르면 두 번째는 첫 번째를 기다린다(초안 두 벌 방지) */
const inFlight = new Map<string, Promise<Awaited<ReturnType<typeof draftOne>>>>();

/**
 * #28b SKU 하나로 초안 만들기 — S5 [등록 준비]. 러너와 같은 머리(상세·가격 근거)와 꼬리(사진→판독→조각→검수)를 돈다.
 * 만든 초안은 S8 검수 → 승인 → 등록(#35)으로 간다. 🔴 검수 안 한 것은 나가지 않는다.
 * 🔴 법무 차단(BLOCK)·규칙표 못 읽음·공급사 최소 재판매가 위반은 draftOne 이 초안을 만들지 않는다(422 + 사유) — 살아 있는 초안이 있어도 법무가 먼저다.
 *    SKU 상세도 같은 판정으로 [등록 준비] 주소를 비우지만 화면은 우회할 수 있어 여기서 다시 막고, 최종 관문은 쿠팡 등록(app/api/products/create)이 한 번 더 막는다.
 */
export async function POST(req: NextRequest) {
  let body: { origin?: unknown; no?: unknown; keyword?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const origin = body.origin === "dome" ? "dome" : body.origin === "supply" ? "supply" : null;
  const no = typeof body.no === "string" ? body.no.trim() : "";
  const keyword = typeof body.keyword === "string" ? body.keyword.trim().slice(0, 100) : "";
  if (!origin) return fail("origin 은 supply(위탁) 또는 dome(사입)입니다 — 해외 SKU 는 도매 초안이 없어 여기서 만들지 않습니다", 400);
  if (!/^\d{1,20}$/.test(no)) return fail("상품번호는 숫자여야 합니다", 400);
  if (!keyword) return fail("발견 키워드가 필요합니다 — 초안이 시장 표본을 다시 찾는 기준입니다", 400);

  const worker = await workerName();
  const key = `${origin}:${no}`;
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    let job = inFlight.get(key);
    if (!job) {
      job = draftOne(db, { keyword, origin, no }, realRunDeps()).finally(() => inFlight.delete(key));
      inFlight.set(key, job);
    }
    const r = await job;
    invalidate("sourcing");
    if (r.ok && r.draftId && !r.existing) {
      const draft = readDraft(db, r.draftId);
      if (draft) refreshDraftFile(db, draft);
      logWrite(worker, "draft-create", r.draftId, `SKU ${key} · ${keyword} — ${r.note}`);
    }
    if (!r.ok || !r.draftId) return fail(r.note, r.existing ? 409 : 422);
    return Response.json({ ok: true, asOf: new Date().toISOString(), draftId: r.draftId, existing: r.existing, note: r.note, missing: r.missing, failures: r.failures } satisfies DraftFromSkuRes);
  } catch (error) {
    return fail(`초안을 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
