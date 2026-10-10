import { after, type NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { Decision, DecisionRes } from "@/ui/src/lib/api/contract/drafts";
import { reflectDecisionInFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { draftRegistrationPending, readDraft, recordReview } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, logWrite, message, workerName } from "../../../_lib/http";
import { enqueueAutofill } from "../../../_lib/autofill";

export const dynamic = "force-dynamic";
/** 승인 뒤 빈 칸 자동 채우기(after)가 이 시간 안에 돈다 — 등록 재료 모으기가 수 초~수십 초 */
export const maxDuration = 300;

const DECISIONS: readonly Decision[] = ["approve", "reject", "reopen"];

/**
 * #30 사람 판정 — app/api/drafts/review/route.ts 와 같은 SSOT(product_draft.status)·같은 문장·같은 기록.
 * 🔴 등록됨(listed)은 여기서 못 바꾼다(쿠팡 쪽 사실). 승인은 되돌릴 수 있다(반려 → dropped).
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  let body: { decision?: unknown; note?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("JSON 본문이 필요합니다 — { decision: approve | reject | reopen, note? }", 400);
  }
  const decision = DECISIONS.find((d) => d === body.decision);
  if (!decision) return fail(`decision 은 approve · reject · reopen 중 하나여야 합니다 — ${String(body.decision)}`, 400);
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  const worker = await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, parsed.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    if (draftRegistrationPending(draft.id)) return fail("쿠팡 등록이 진행 중입니다 — 결과를 기다리십시오", 409);
    if (draft.status === "trashed") return fail("휴지통의 초안입니다 — 먼저 복원하십시오", 409);
    if (draft.status === "listed") return fail("이미 등록된 초안입니다 — 여기서 바꾸지 않습니다", 409);
    if (decision === "reopen" && draft.status !== "dropped") return fail("접은 초안만 다시 엽니다", 409);
    if (decision !== "reopen" && draft.status === "dropped") return fail("접은 초안입니다 — 먼저 다시 여십시오", 409);
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    const by = worker ? ` · ${worker}` : "";
    const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
    if (decision === "approve") recordReview(db, draft.id, "approved", `${prior}✅ 화면 승인 (${stamp}${by})${note ? ` — ${note}` : ""}`);
    else if (decision === "reject") recordReview(db, draft.id, "dropped", `${prior}⛔ 화면 반려 (${stamp}${by})${note ? ` — ${note}` : " — 사유 없음"}`);
    else recordReview(db, draft.id, "draft", `${prior}↩ 다시 열음 (${stamp}${by})${note ? ` — ${note}` : ""}`);
    const logReason = logWrite(worker, `draft-${decision}`, draft.id, note || null);
    invalidate("sourcing");
    const file = reflectDecisionInFile(draft.id, decision, note);
    const status = readDraft(db, draft.id)?.status ?? draft.status;
    // 승인하면 등록을 막는 빈 칸을 근거 있는 값으로 채워 둔다(응답 뒤 · 이미지 문구 검사는 안 돌림).
    // 🔴 실패해도 승인은 그대로다 — 결과는 처리 기록(draft-autofill)에만 남는다
    if (decision === "approve" && status === "approved") {
      const origin = req.nextUrl.origin;
      const id = draft.id;
      // 한 번에 하나씩(enqueueAutofill — 승인을 연달아 눌러도 차례로) · 실패는 처리 기록에만
      after(() => enqueueAutofill(id, origin, worker));
    }
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      status,
      fileReason: file.written || file.file === null ? null : "승인대기 폴더 md 에서 판정 줄을 찾지 못해 반영하지 않았습니다",
      logReason,
    } satisfies DecisionRes);
  } catch (error) {
    return fail(`판정을 저장하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
