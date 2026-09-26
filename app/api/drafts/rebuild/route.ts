import { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { dataPath } from "@/lib/paths";
import { readDraft } from "@/lib/productDraft";
import { realRunDeps } from "@/lib/sourcingDeps";
import { rebuildDraft } from "@/lib/sourcingRun";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";

export const dynamic = "force-dynamic";

/**
 * 초안 다시 읽기 — 사진·사양 판독·조각·AI 재검증만 새로 만든다(가격·근거는 그대로).
 * 🔴 러너와 같은 꼬리(lib/sourcingRun.ts completeDraft)를 돈다. 승인·등록·반려된 초안은 건드리지 않는다.
 *    수 분 걸린다(비전 판독 + LLM) — 화면은 완료까지 기다린다(한 건씩만 누르는 버튼이다).
 */
export async function POST(req: NextRequest) {
  let body: { id?: string };
  try {
    body = (await req.json()) as { id?: string };
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const id = (body.id ?? "").trim();
  if (!id) return Response.json({ ok: false, reason: "id 가 필요합니다" }, { status: 400 });

  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const r = await rebuildDraft(db, id, realRunDeps());
    invalidate("sourcing");
    // 폴더 표면도 같은 내용이 되게 — 사람이 판정을 적었으면 그 파일은 그대로 둔다.
    const draft = r.ok || r.status === "ai_reviewed" ? readDraft(db, id) : null;
    const file = draft ? refreshDraftFile(db, draft) : { file: null, written: false, reason: null };
    return Response.json({ ...r, file: file.written ? file.file : null, fileReason: file.reason }, { status: r.ok ? 200 : 409 });
  } finally {
    db.close();
  }
}
