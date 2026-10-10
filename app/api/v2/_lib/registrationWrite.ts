import type { DatabaseSync } from "node:sqlite";
import type { DraftRegistration } from "@/ui/src/lib/api/contract/registration";
import { saveRegistration, saveRegistrationIf, type ProductDraft } from "@/lib/productDraft";
import { registrationChange } from "./drafts";

/**
 * 등록 입력 저장 한 곳 — 편집 저장(PATCH /api/v2/drafts/{id})과 빈 칸 자동 채우기가 같은 규칙으로 쓴다.
 * 추가 이미지는 초안 사진 안에서만(registrationChange) · 바뀐 것이 없으면 쓰지 않는다.
 * @param expected 쓰는 쪽이 읽은 저장값의 updatedAt(없었으면 null) — 주면 지금 저장값이 그것일 때만 쓴다(아니면 conflict). undefined 면 확인 안 함(옛 화면)
 * 🔴 등록 입력은 등록 단계의 입력이라 승인을 풀지 않는다(PATCH 머리말과 같다). 캐시 무효화·md 갱신·처리 기록은 호출자가 한다.
 */
export function writeRegistration(
  db: DatabaseSync,
  draft: ProductDraft,
  next: DraftRegistration,
  expected?: string | null,
): { ok: true; changed: boolean } | { ok: false; reason: string; conflict: boolean } {
  const check = registrationChange(draft, next);
  if (!check.ok) return { ok: false, reason: check.reason, conflict: false };
  if (!check.changed) return { ok: true, changed: false };
  if (expected === undefined) {
    saveRegistration(db, draft.id, next);
    return { ok: true, changed: true };
  }
  if (!saveRegistrationIf(db, draft.id, next, expected)) {
    return { ok: false, conflict: true, reason: "그 사이 다른 곳(자동 채우기·다른 창)에서 등록 입력이 저장됐습니다 — 다시 불러와 합친 뒤 저장하십시오" };
  }
  return { ok: true, changed: true };
}
