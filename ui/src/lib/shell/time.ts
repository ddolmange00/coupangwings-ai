/**
 * 기준 시각(as-of) 표기 — 모든 화면 머리와 "마지막 접속"이 같은 모양을 쓴다.
 * 오늘 HH:MM · 어제 HH:MM · M월 D일 HH:MM · (다른 해) YYYY년 M월 D일. 브라우저 현지 시각 기준.
 */

const pad = (n: number) => String(n).padStart(2, "0");

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export interface TimeText {
  /** 화면에 쓰는 짧은 말 */
  text: string;
  /** 초까지 쓴 전체 시각(툴팁) */
  full: string;
}

export function formatAsOf(iso: string, now: Date = new Date()): TimeText {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { text: "시각 형식 오류", full: `읽지 못한 시각 값: ${iso}` };
  const hm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const full = `${at.getFullYear()}년 ${at.getMonth() + 1}월 ${at.getDate()}일 ${hm}:${pad(at.getSeconds())}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(at, now)) return { text: `오늘 ${hm}`, full };
  if (sameDay(at, yesterday)) return { text: `어제 ${hm}`, full };
  if (at.getFullYear() === now.getFullYear()) return { text: `${at.getMonth() + 1}월 ${at.getDate()}일 ${hm}`, full };
  return { text: `${at.getFullYear()}년 ${at.getMonth() + 1}월 ${at.getDate()}일`, full };
}
