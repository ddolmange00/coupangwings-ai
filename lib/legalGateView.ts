/**
 * 합법성 게이트 — **클라이언트에서도 쓰는** 타입·표시 상수.
 *
 * 🔴 `legalGate.ts` 는 규칙표를 `node:fs` 로 읽으므로 클라이언트 번들에 들어갈 수 없다.
 *    배지 컴포넌트가 그걸 import 하는 순간 Turbopack 청크 생성이 깨진다(실측).
 *    판정은 서버(/api/item)에서 하고, 화면은 결과 객체와 이 상수만 쓴다.
 */

export type GateLevel = "BLOCK" | "GATE" | "CERT" | "AGE" | "IP";

export interface GateHit {
  id: string;
  level: GateLevel;
  label: string;
  detail: string;
  action: string;
  /** 무엇 때문에 걸렸는지 — 오탐을 셀러가 즉시 알아볼 수 있게 */
  matchedOn: string;
}

export interface GateVerdict {
  hits: GateHit[];
  worst: GateLevel | null;
  reason: string | null;
}

export const LEVEL_STYLE: Record<GateLevel, string> = {
  BLOCK: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300",
  GATE: "bg-orange-100 text-orange-800 dark:bg-orange-950/50 dark:text-orange-300",
  CERT: "bg-yellow-100 text-yellow-900 dark:bg-yellow-950/50 dark:text-yellow-300",
  AGE: "bg-purple-100 text-purple-800 dark:bg-purple-950/50 dark:text-purple-300",
  IP: "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
};

export const LEVEL_ICON: Record<GateLevel, string> = {
  BLOCK: "⛔",
  GATE: "🟠",
  CERT: "🟡",
  AGE: "🔞",
  IP: "™️",
};

export const LEVEL_NAME: Record<GateLevel, string> = {
  BLOCK: "취급 불가",
  GATE: "인허가 필요",
  CERT: "인증 확인 필수",
  AGE: "연령 제한",
  IP: "상표 확인 권고",
};

/** 등록을 막아야 하는가 — BLOCK 만 차단, 나머지는 확인 후 진행(승인 게이트 패턴) */
export function isBlocked(v: GateVerdict): boolean {
  return v.hits.some((h) => h.level === "BLOCK");
}

/** 확인 체크가 필요한가 */
export function needsAck(v: GateVerdict): boolean {
  return v.hits.some((h) => h.level === "GATE" || h.level === "CERT" || h.level === "AGE");
}
