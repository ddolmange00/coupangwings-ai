/** 설정 › 사람 · 작업 기록 표시 규칙(주인 전용 화면). */

/** User-Agent 를 사람 말로 — "Chrome · macOS". 모르면 원문 앞부분. */
export function uaLabel(ua: string | null): string {
  if (!ua) return "—";
  const browser =
    /Edg\//.test(ua) ? "Edge" : /SamsungBrowser\//.test(ua) ? "삼성 인터넷" : /KAKAOTALK/i.test(ua) ? "카카오톡" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : null;
  const os =
    /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  if (browser === null && os === null) return ua.slice(0, 40);
  return [browser, os].filter(Boolean).join(" · ");
}

export type SettingsTab = "people" | "log" | "keys" | "security";
export const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: "people", label: "사람" },
  { id: "log", label: "작업 기록" },
  { id: "keys", label: "연결 · 키" },
  { id: "security", label: "공개 주소 · 보안" },
];

export function settingsTab(raw: string | null): SettingsTab {
  return SETTINGS_TABS.some((t) => t.id === raw) ? (raw as SettingsTab) : "people";
}

/** 작업 기록 종류 필터 */
export type LogKind = "all" | "login" | "account";
export function logKind(raw: string | null): LogKind {
  return raw === "login" || raw === "account" ? raw : "all";
}

/** 로그인 실패·잠김·차단 시도는 빨갛게(판정 "위험") */
export function isWarningAction(action: string): boolean {
  return /실패|잠김|차단된 계정/.test(action);
}
