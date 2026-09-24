/**
 * S0 이름 게이트 — #1 · #2 · #3 (Rust 네이티브).
 * 🔴 로그인이 아니다. 두 사람이 같은 권한으로 쓰고 "누가 무엇을 눌렀나"만 남긴다(lib/worker.ts 머리말).
 * 쿠키 `kaibra_worker`(httpOnly · SameSite=Lax · Path=/ · Max-Age 5년)는 화면 JS 가 못 읽는다 — 그래서 #1 이 있다.
 * 이름 규칙 = lib/worker.ts normalizeWorkerName(앞뒤 공백 제거 · 1~20자 · 제어·서식 문자 거부, 거절 사유 문장 그대로).
 */
import type { Res } from "./common";

/** #1 GET /api/v2/me — 쿠키의 이름. 규칙을 못 지키는 쿠키 값이면 null(= 게이트를 보여준다). */
export type MeRes = Res<{ name: string | null }>;

/** #2 GET /api/v2/session/recent — 최근 들어온 사람(access_log 에서 이름별 마지막 기록, 최대 5). */
export type RecentRes = Res<{
  rows: { name: string; lastSeenAt: string }[];
}>;

/** #3 POST /api/v2/session — 본문 */
export interface SessionReq {
  name: string;
}

/**
 * #3 응답. 성공이면 쿠키를 심고 access_log 에 name-set(첫 접속) 또는 name-change("이전 → 새") 1줄.
 * logReason = 이름은 저장됐지만 기록만 실패했을 때의 사유(null 이면 기록 성공). 이름 거절은 400 + Fail.
 */
export type SessionRes = Res<{ name: string; logReason: string | null }>;
