import { getJson, sendJson, type Fetcher } from "./client";
import type { MeRes, RecentRes, SessionReq, SessionRes } from "./contract/session";

/** S0 이름 게이트 — #1 · #2 · #3 (ui/README.md A-7). */

/** #1 쿠키의 이름. 루트 load 가 부른다(이름 전 데이터 요청 0건의 관문). */
export function fetchMe(fetcher?: Fetcher): Promise<MeRes> {
  return getJson<MeRes>("/api/v2/me", { fetcher });
}

/** #2 최근 들어온 사람(최대 5). 게이트가 보일 때만 부른다. */
export function fetchRecent(): Promise<RecentRes> {
  return getJson<RecentRes>("/api/v2/session/recent");
}

/** #3 이름 저장 — 쓰기(접속 기록 1줄). */
export function saveSession(name: string): Promise<SessionRes> {
  const body: SessionReq = { name };
  return sendJson<SessionRes>("POST", "/api/v2/session", body);
}
