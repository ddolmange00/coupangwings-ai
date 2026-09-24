import { sendJson } from "./client";
import type { SessionReq, SessionRes } from "./contract/session";

/**
 * 작업자 이름(#3) — 주인이 상단 "이름 바꾸기"로 쓴다. 관문(누구인가)은 auth.ts fetchAuthMe 로 옮겼다(E-2):
 * 이름 게이트(#1 · #2 화면)는 로그인 게이트로 바뀌었다. 동업자는 공개 포트에서 이 경로가 403 이다.
 */

/** #3 이름 저장 — 쓰기(접속 기록 1줄). */
export function saveSession(name: string): Promise<SessionRes> {
  const body: SessionReq = { name };
  return sendJson<SessionRes>("POST", "/api/v2/session", body);
}
