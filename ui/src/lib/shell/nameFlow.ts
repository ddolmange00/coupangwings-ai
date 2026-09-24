import type { SessionRes } from "../api/contract/session";

/**
 * 이름 저장 한 번의 결과 판정 — 게이트와 상단 "이름 바꾸기"가 같은 규칙을 쓴다.
 * 🔴 서버의 거절 사유를 **그대로** 보여준다(자체 문구로 바꾸지 않는다 — WorkerName.tsx 계승).
 * 🔴 이름은 저장됐는데 기록만 실패하면 사유를 세워 두고 사람이 [계속]을 누를 때까지 화면을 넘기지 않는다.
 */

export type NameOutcome =
  | { kind: "rejected"; reason: string }
  | { kind: "saved"; name: string }
  | { kind: "saved-with-notice"; name: string; notice: string };

export async function submitName(name: string, save: (name: string) => Promise<SessionRes>): Promise<NameOutcome> {
  const reply = await save(name);
  if (!reply.ok) return { kind: "rejected", reason: reply.reason };
  if (reply.logReason) {
    return { kind: "saved-with-notice", name: reply.name, notice: `${reply.logReason} · 이름은 저장했습니다` };
  }
  return { kind: "saved", name: reply.name };
}

/** 이름 첫 글자 — 사진 대신 사람을 알아보는 표시. */
export function initialOf(name: string): string {
  return [...name.trim()][0] ?? "?";
}
