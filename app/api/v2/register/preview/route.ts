import type { NextRequest } from "next/server";
import type { PreviewRes } from "@/ui/src/lib/api/contract/drafts";
import { readDraft } from "@/lib/productDraft";
import { parseEdit, parseRegistrationPreview, previewOf, withEdit } from "../../_lib/drafts";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";

export const dynamic = "force-dynamic";

/**
 * #34 편집 중 미리보기 — 편집을 적용한 **복사본**을 renderDraft 로 그린다(저장 0, 외부 호출 0).
 * 🔴 미리보기 = 전송 HTML(C-6): 저장(#32)·등록(/api/products/create)이 쓰는 것과 같은 적용 함수·같은 렌더 함수.
 */
export async function POST(req: NextRequest) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const draftId = typeof (raw as { draftId?: unknown })?.draftId === "string" ? (raw as { draftId: string }).draftId.trim() : "";
  if (!draftId) return fail("draftId 가 필요합니다", 400);
  const edit = parseEdit(raw);
  if (!edit.ok) return fail(edit.reason, 400);
  const registration = parseRegistrationPreview((raw as { registration?: unknown }).registration);
  if (!registration.ok) return fail(registration.reason, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const draft = readDraft(db, draftId);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${draftId}`, 404);
    const next = withEdit(draft, edit.edit);
    if (!next.ok) return fail(next.reason, 400);
    return Response.json({ ok: true, asOf: new Date().toISOString(), preview: previewOf(next.draft, registration.override) } satisfies PreviewRes);
  } catch (error) {
    return fail(`미리보기를 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
