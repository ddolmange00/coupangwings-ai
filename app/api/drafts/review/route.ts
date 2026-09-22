import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { reflectDecisionInFile } from "@/lib/approvalQueue";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "@/lib/paths";
import { readDraft, recordReview } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { invalidate } from "@/lib/coupangCache";
import { WORKER_COOKIE, appendAccessLog, workerNameFromCookie } from "@/lib/worker";

export const dynamic = "force-dynamic";

/**
 * 사람 판정 — 화면의 [승인]·[반려] 버튼이 부른다. 폴더의 `승인:` 줄과 **같은 SSOT(product_draft.status)** 에 쓴다.
 * 🔴 승인은 되돌릴 수 있다(다시 반려하면 dropped). 등록(listed)된 것은 여기서 못 바꾼다 — 그건 쿠팡 쪽 사실이다.
 */
export async function POST(req: NextRequest) {
  let body: { id?: string; decision?: string; note?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const id = (body.id ?? "").trim();
  const decision =
    body.decision === "approve" ? "approve" : body.decision === "reject" ? "reject" : body.decision === "reopen" ? "reopen" : null;
  if (!id || !decision) {
    return Response.json({ ok: false, reason: "id 와 decision(approve|reject|reopen) 이 필요합니다" }, { status: 400 });
  }
  const note = String(body.note ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);

  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, id);
    if (!draft) return Response.json({ ok: false, reason: `초안을 찾을 수 없습니다 — ${id}` }, { status: 404 });
    if (draft.status === "listed") {
      return Response.json({ ok: false, reason: "이미 등록된 초안입니다 — 여기서 바꾸지 않습니다" }, { status: 409 });
    }
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    // 판정 문장에도 누가 눌렀는지 남긴다 — 승인대기 폴더의 md 와 화면이 같은 말을 하게 된다.
    const by = worker ? ` · ${worker}` : "";
    const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
    if (decision === "approve") {
      recordReview(db, id, "approved", `${prior}✅ 화면 승인 (${stamp}${by})${note ? ` — ${note}` : ""}`);
    } else if (decision === "reject") {
      recordReview(db, id, "dropped", `${prior}⛔ 화면 반려 (${stamp}${by})${note ? ` — ${note}` : " — 사유 없음"}`);
    } else {
      // 접은 것을 다시 사람 앞에 올린다 — 다음 saveDraft 가 갱신할 수 있게 draft 로 되돌린다.
      recordReview(db, id, "draft", `${prior}↩ 다시 열음 (${stamp}${by})${note ? ` — ${note}` : ""}`);
    }

    // 누가 언제 무엇을 판정했나. 실패해도 삼키지 않고 사유를 응답에 싣는다.
    let logReason: string | null = null;
    try {
      appendAccessLog(db, {
        name: worker ?? "(이름 없음)",
        action: `draft-${decision}`,
        target: id,
        detail: note || null,
      });
    } catch (error) {
      logReason = `작업 기록 실패 — ${error instanceof Error ? error.message : String(error)}`;
    }

    invalidate("sourcing");
    // 폴더 표면도 같은 말을 하게 — 파일이 없으면 만들지 않는다.
    const file = reflectDecisionInFile(id, decision, note);
    return Response.json({
      ok: true,
      id,
      status: readDraft(db, id)?.status ?? null,
      file: file.written ? file.file : null,
      worker,
      logReason,
    });
  } finally {
    db.close();
  }
}
