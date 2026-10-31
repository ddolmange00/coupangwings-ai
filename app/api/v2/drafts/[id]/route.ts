import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { DraftEditRes, DraftRes } from "@/ui/src/lib/api/contract/drafts";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { draftRegistrationPending, readDraft, recordReview, saveSections } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { buildDraftDetail, draftIdFromPath, parseDraftEditor, parseEdit, withEdit } from "../../_lib/drafts";
import { writeRegistration } from "../../_lib/registrationWrite";
import { NO_DB_REASON, fail, logWrite, message, openReadOnly, workerName } from "../../_lib/http";
import { trashResponse } from "../../_lib/draftTrash";

export const dynamic = "force-dynamic";

/** #29 초안 한 건 — 미리보기는 renderDraft(쿠팡 등록과 같은 함수). 읽기 전용 */
export async function GET(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const body = buildDraftDetail(db, parsed.id);
    if (!body) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    return Response.json({ ok: true, asOf: new Date().toISOString(), ...body } satisfies DraftRes);
  } catch (error) {
    return fail(`초안을 읽지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}

/**
 * #32 편집 저장(C-5) — 요약 · 강조 문구 · 사양 · 사진 고르기 · 검색어 · 상세 내용을 초안 조각에 되돌려 쓴다(lib/draftEdit.ts).
 * 작성자를 안 보내면 from human(검수 화면). editor: agent 또는 헤더 X-Draft-Editor: agent 이면 from agent 로 남아 사람 수정과 구분된다.
 * 🔴 등록됨·접음은 고치지 않는다. 승인됨에서 **조각**을 고치면 승인을 풀고 사람이 볼 차례로 돌린다 — 승인한 것과 나갈 것이 달라지지 않게. 외부 에이전트 편집도 같다.
 * 쿠팡 등록 입력(registration — 카테고리·고시·구매옵션·인증·판매가·추가 이미지)은 등록 단계의 입력이라 승인을 풀지 않는다.
 *    그 값이 바꾸는 상세페이지(사양 덮기)는 등록 직전 미리보기 해시(previewDigest)가 사람이 본 것과 같은지 다시 확인한다.
 */
export async function PATCH(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const edit = parseEdit(raw);
  if (!edit.ok) return fail(edit.reason, 400);
  const editor = parseDraftEditor(raw, req.headers.get("x-draft-editor"), req.headers.get("x-draft-editor-name"));
  if (!editor.ok) return fail(editor.reason, 400);
  // 에이전트는 쿠키 대신 본문·헤더 이름(grokbot 등)으로 기록한다. 화면 저장은 지금까지와 같이 쿠키 이름.
  const worker = editor.from === "agent" ? editor.name : await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, parsed.id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${parsed.id}`, 404);
    if (draftRegistrationPending(draft.id)) return fail("쿠팡 등록이 진행 중입니다 — 결과를 기다린 뒤 편집하십시오", 409);
    if (draft.status === "trashed") return fail("휴지통의 초안입니다 — 먼저 복원하십시오", 409);
    if (draft.status === "listed" || draft.status === "dropped") {
      return fail(`${draft.status === "listed" ? "등록된" : "접은"} 초안은 고치지 않습니다${draft.status === "dropped" ? " — 다시 연 뒤 고치십시오" : ""}`, 409);
    }
    const next = withEdit(draft, edit.edit, { from: editor.from, source: editor.source });
    if (!next.ok) return fail(next.reason, 400);
    // 등록 입력 — 추가 이미지는 초안 사진 안에서만. 조각 편집과 같은 요청이면 조각을 먼저 적용한 사진 목록으로 본다
    let registrationChanged = false;
    if (edit.registration) {
      // 낙관적 동시성 — 화면이 읽은 저장값의 updatedAt(registrationBase). 다르면 409(화면이 다시 불러와 합친다)
      const b = raw as { registrationBase?: unknown };
      const base = typeof b.registrationBase === "string" ? b.registrationBase : b.registrationBase === null ? null : undefined;
      const written = writeRegistration(db, next.draft, edit.registration, base);
      if (!written.ok) return fail(written.reason, written.conflict ? 409 : 400);
      if (written.changed) {
        registrationChanged = true;
        next.changed.push("등록 입력");
      }
    }
    let reopened = false;
    const sectionChanges = next.changed.filter((c) => c !== "등록 입력");
    if (sectionChanges.length > 0) {
      const now = new Date();
      saveSections(db, draft.id, next.draft.sections ?? [], now);
      // 검색어만 바꾼 것은 상세페이지가 아니다(쿠팡 검색어 칸) — 승인을 풀지 않는다
      if (draft.status === "approved" && sectionChanges.some((c) => !c.startsWith("검색어"))) {
        const stamp = now.toISOString().slice(0, 16).replace("T", " ");
        const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
        const by = editor.from === "agent" ? ` · 외부 에이전트${worker ? ` ${worker}` : ""}` : worker ? ` · ${worker}` : "";
        recordReview(db, draft.id, "ai_reviewed", `${prior}↩ 승인 뒤 수정 — 다시 승인 필요 (${stamp}${by}) — ${sectionChanges.join(", ")}`, now);
        reopened = true;
      }
    }
    if (sectionChanges.length > 0 || registrationChanged) {
      invalidate("sourcing");
      const saved = readDraft(db, draft.id);
      if (saved) refreshDraftFile(db, saved);
    }
    // 등록 입력 자동 저장만이면 따로 기록한다 — 검수 목록의 '마지막 처리'가 화면을 열었다는 이유로 '편집'으로 바뀌지 않게
    const logReason = next.changed.length
      ? logWrite(worker, sectionChanges.length ? (editor.from === "agent" ? "draft-agent-edit" : "draft-edit") : "draft-registration", draft.id, next.changed.join(", "))
      : null;
    const status = readDraft(db, draft.id)?.status ?? draft.status;
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      id: draft.id,
      status,
      changed: next.changed,
      reopened,
      logReason,
      registrationUpdatedAt: readDraft(db, draft.id)?.registration?.updatedAt ?? null,
    } satisfies DraftEditRes);
  } catch (error) {
    return fail(`편집을 저장하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}

/** 되돌릴 수 있는 삭제 — 본문·근거·처리 기록을 보관한다. */
export async function DELETE(req: NextRequest) {
  return trashResponse(req.nextUrl.pathname, false);
}
