import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type {
  ActivityRes,
  WorkLogRes,
  AuthMeRes,
  CancelRequestRes,
  LoginRes,
  LogoutRes,
  MyRequestRes,
  PeopleAction,
  PeopleActionRes,
  PeopleRes,
  SecurityRes,
  SignupRes,
} from "./contract/auth";

/** 동업자 접근 — contract/auth.ts. */

/** 모든 화면의 관문 — 루트 load 가 부른다. */
export function fetchAuthMe(fetcher?: Fetcher): Promise<AuthMeRes> {
  return getJson<AuthMeRes>("/api/v2/auth/me", { fetcher });
}

export function login(name: string, password: string): Promise<LoginRes> {
  return sendJson<LoginRes>("POST", "/api/v2/auth/login", { name, password });
}

export function logout(): Promise<LogoutRes> {
  return sendJson<LogoutRes>("POST", "/api/v2/auth/logout", {});
}

export function sendSignup(name: string, password: string, note: string): Promise<SignupRes> {
  return sendJson<SignupRes>("POST", "/api/v2/auth/requests", { name, password, note });
}

export function fetchMyRequest(): Promise<MyRequestRes> {
  return getJson<MyRequestRes>("/api/v2/auth/requests/mine");
}

export function cancelMyRequest(): Promise<CancelRequestRes> {
  return sendJson<CancelRequestRes>("DELETE", "/api/v2/auth/requests/mine", undefined);
}

export function fetchPeople(fetcher?: Fetcher): Promise<PeopleRes> {
  return getJson<PeopleRes>("/api/v2/people", { fetcher });
}

export function actOnPerson(id: number, action: PeopleAction): Promise<PeopleActionRes> {
  return sendJson<PeopleActionRes>("POST", `/api/v2/people/${id}/${action}`, {});
}

export function fetchActivity(filter: { who?: string; kind?: "login" | "account" }, fetcher?: Fetcher): Promise<ActivityRes> {
  const q = new URLSearchParams();
  if (filter.who) q.set("who", filter.who);
  if (filter.kind) q.set("kind", filter.kind);
  const tail = q.size ? `?${q.toString()}` : "";
  return getJson<ActivityRes>(`/api/v2/activity${tail}`, { fetcher });
}

/** 작업 기록(초안 판정·작업·쿠팡 쓰기) — 주인 전용 */
export function fetchWorkLog(filter: { who?: string; kind?: "decision" | "coupang" | "work" }, fetcher?: Fetcher): Promise<WorkLogRes | CallFail> {
  const q = new URLSearchParams();
  if (filter.who) q.set("who", filter.who);
  if (filter.kind) q.set("kind", filter.kind);
  const tail = q.size ? `?${q.toString()}` : "";
  return getJson<WorkLogRes>(`/api/v2/activity/work${tail}`, { fetcher });
}

export function fetchSecurity(fetcher?: Fetcher): Promise<SecurityRes> {
  return getJson<SecurityRes>("/api/v2/security", { fetcher });
}

export function saveSecurity(signupOpen: boolean): Promise<SecurityRes> {
  return sendJson<SecurityRes>("PUT", "/api/v2/security", { signupOpen });
}
