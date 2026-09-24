/**
 * 동업자 접근(ui/README.md E-2) — Rust 네이티브(rust/server/src/auth.rs).
 * 주인 포트(로컬·테일넷)는 로그인 없이 주인, 공개 포트(Funnel)는 로그인한 동업자만. 쿠키(ddolx_session·ddolx_request)는
 * httpOnly 라 화면 JS 가 못 읽는다 — 그래서 /auth/me 가 "지금 누구인가"를 알려 준다.
 */
import type { Res } from "./common";

export type Role = "owner" | "partner";

/**
 * GET /api/v2/auth/me — role null = 로그인 전(공개 포트).
 * pendingRequests = 대기 중 가입 요청 수(주인에게만 숫자, 나머지는 null) — 상단 "가입 요청 N건" 알림.
 */
export type AuthMeRes = Res<{ role: Role | null; name: string | null; pendingRequests: number | null }>;

/** POST /api/v2/auth/login */
export interface LoginReq {
  name: string;
  password: string;
}
/** 틀리면 401 "남은 시도 N번", 잠김 429, 승인 전·차단 403 — 사유 문장 그대로 보여준다. */
export type LoginRes = Res<{ name: string; role: "partner" }>;

/** POST /api/v2/auth/logout */
export type LogoutRes = Res<Record<string, never>>;

/** POST /api/v2/auth/requests — 가입 요청(이름 2~12자 · 비밀번호 8~128자 · 한마디 ≤40자) */
export interface SignupReq {
  name: string;
  password: string;
  note: string;
}
export type SignupRes = Res<{ status: "pending"; name: string; sentAt: string }>;

export type RequestStatus = "pending" | "active" | "rejected" | "blocked";

/**
 * GET /api/v2/auth/requests/mine — 이 기기가 보낸 요청(없으면 404).
 * active 면 서버가 이 응답에서 **한 번** 세션을 만들어 준다(entered = true) — 그 뒤 /auth/me 가 partner.
 */
export type MyRequestRes = Res<{ status: RequestStatus; name: string; note: string; sentAt: string; entered: boolean }>;

/** DELETE /api/v2/auth/requests/mine — 대기 중 요청 취소 */
export type CancelRequestRes = Res<Record<string, never>>;

// ───── 주인 전용(공개 포트에서는 403) ─────

export interface PendingRequest {
  id: number;
  name: string;
  note: string;
  ip: string;
  userAgent: string;
  requestedAt: string;
  loginFailures24h: number;
}

export interface Account {
  id: number;
  name: string;
  role: "partner";
  status: "active" | "blocked";
  requestedAt: string;
  decidedAt: string | null;
  lastSeenAt: string | null;
  sessions: number;
  lastUserAgent: string | null;
}

/** GET /api/v2/people */
export type PeopleRes = Res<{
  owner: { name: string; role: "owner"; login: "tailscale" };
  requests: PendingRequest[];
  accounts: Account[];
}>;

export type PeopleAction = "approve" | "reject" | "logout-all" | "block" | "unblock";

/** POST /api/v2/people/{id}/{action} — 안 맞는 상태 409 */
export type PeopleActionRes = Res<{ id: number; status: string }>;

/** 기록 종류 — login·account = Rust auth_log · decision(초안 판정)·work(그 밖 작업) = access_log · coupang = approvals.log(쿠팡 쓰기 원장) */
export type ActivityKind = "login" | "account" | "decision" | "coupang" | "work";

export interface ActivityRow {
  at: string;
  who: string;
  /** 계정 기록만 안다. 작업·쿠팡 기록은 이름만 남아 있어 null */
  role: Role | null;
  kind: ActivityKind;
  action: string;
  target: string;
  /** 계정 기록만(작업·쿠팡 기록은 빈 문자열) */
  ip: string;
  /** 쿠팡 쓰기의 결과 — 성공·실패·결과 기록 없음(시도만). 그 밖은 없음 */
  result?: "ok" | "fail" | "attempt";
  /** 실패 사유·작업 내용 한 줄 */
  detail?: string | null;
}

/**
 * GET /api/v2/activity/work?who=&kind=decision|coupang|work — 🔴 주인 전용(게이트웨이 /api/v2/activity 아래).
 * 초안 판정·작업(access_log)과 쿠팡 쓰기(approvals.log — 시도→결과를 한 줄로)를 최근 순 500줄씩. 깨진 줄은 issues 로.
 */
export type WorkLogRes = Res<{ rows: ActivityRow[]; issues: string[] }>;

/** GET /api/v2/activity?who=&kind= — 계정·로그인 기록 최근 500줄 */
export type ActivityRes = Res<{ rows: ActivityRow[] }>;

/** GET·PUT /api/v2/security */
export type SecurityRes = Res<{ signupOpen: boolean }>;
