import type { RequestStatus } from "../api/contract/auth";

/**
 * 로그인·가입 요청 화면의 규칙 — 서버(rust/server/src/auth.rs)와 같은 한도·같은 뜻의 문장.
 * 🔴 화면 검사는 편의일 뿐이다. 서버가 다시 검사하고, 서버 거절 사유는 그대로 보여준다.
 */

export const NAME_MIN = 2;
export const NAME_MAX = 12;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const NOTE_MAX = 40;
const RESERVED = ["대표", "주인", "관리자", "admin", "owner", "root"];

export type SignupField = "name" | "password" | "confirm" | "note";

export interface SignupInput {
  name: string;
  password: string;
  confirm: string;
  note: string;
}

const count = (s: string) => [...s].length;

/** 첫 번째 문제만 돌려준다(칸 하나에 사유 하나). 문제없으면 null. */
export function checkSignup(input: SignupInput): { field: SignupField; reason: string } | null {
  const name = input.name.trim();
  const n = count(name);
  if (n < NAME_MIN || n > NAME_MAX) {
    return { field: "name", reason: `이름은 ${NAME_MIN}~${NAME_MAX}자로 적어 주십시오` };
  }
  if (/\p{C}/u.test(name)) return { field: "name", reason: "이름에 제어문자가 들어 있습니다 — 눈에 보이는 글자만 씁니다" };
  if (RESERVED.some((r) => r.toLowerCase() === name.toLowerCase())) {
    return { field: "name", reason: "쓸 수 없는 이름입니다 — 다른 이름을 적어 주십시오" };
  }
  const p = count(input.password);
  if (p < PASSWORD_MIN) return { field: "password", reason: `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다` };
  if (p > PASSWORD_MAX) return { field: "password", reason: `비밀번호는 ${PASSWORD_MAX}자 이하여야 합니다` };
  if (input.confirm !== input.password) return { field: "confirm", reason: "두 비밀번호가 다릅니다" };
  if (count(input.note.trim()) > NOTE_MAX) return { field: "note", reason: `한마디는 ${NOTE_MAX}자 이하로 적어 주십시오` };
  return null;
}

export function checkLogin(name: string, password: string): string | null {
  if (name.trim() === "") return "이름을 입력해 주십시오";
  if (password === "") return "비밀번호를 입력해 주십시오";
  return null;
}

/** 승인 대기 화면의 문구·색 — 역할 "진행"(대기)·"판정"(승인·거절·차단). */
export interface WaitView {
  tone: "progress" | "ok" | "danger";
  title: string;
  body: string;
  band: string;
}

export function waitView(status: RequestStatus): WaitView {
  switch (status) {
    case "pending":
      return {
        tone: "progress",
        title: "요청을 보냈습니다",
        body: "대표님이 승인하면 이 화면에서 바로 들어갑니다. 창을 닫아도 괜찮습니다 — 승인 뒤에 이름과 비밀번호로 로그인하면 됩니다.",
        band: "승인 기다리는 중",
      };
    case "active":
      return { tone: "ok", title: "승인됐습니다", body: "대표님이 동업자로 승인했습니다. 곧 오늘 화면으로 들어갑니다.", band: "승인됨" };
    case "rejected":
      return {
        tone: "danger",
        title: "요청이 거절됐습니다",
        body: "대표님이 이번 요청을 받지 않았습니다. 필요하면 대표님께 직접 말한 뒤 다시 보내 주십시오.",
        band: "거절됨",
      };
    case "blocked":
      return { tone: "danger", title: "차단된 계정입니다", body: "대표님께 문의하십시오.", band: "차단됨" };
  }
}

/** 대기 화면이 다시 확인하는 간격 — 보이는 탭에서만, 사람이 기다리는 동안만(SSE 는 로그인 뒤에만 열린다). */
export const WAIT_RECHECK_MS = 15_000;
