import { AUTO_CRITERIA, SEARCH_CRITERIA, normalizeCriteria, type SourcingCriteria } from "./criteria.ts";
import { readSettings } from "./settings.ts";

/**
 * 조건 저장소 — **서버 전용**이다.
 *
 * 🔴 lib/criteria.ts 와 갈라 둔 이유: 조건 화면이 judge 를 그대로 부르려면 criteria.ts 가
 *    브라우저에서 돌아야 하는데, settings.ts 는 node:fs 를 쓴다.
 *    동적 import(`await import("./settings.ts")`)로 감춰도 Turbopack 은 그걸 추적해
 *    클라이언트 번들에 끌어온다 — 실측(2026-09-02): 조건 화면이
 *    "the chunking context does not support external modules (request: node:fs)" 로 500 이 났다.
 *    파일을 나누는 것만이 확실한 분리다.
 */
export function loadCriteria(which: "auto" | "search"): SourcingCriteria {
  const base = which === "auto" ? AUTO_CRITERIA : SEARCH_CRITERIA;
  try {
    const saved = readSettings();
    return normalizeCriteria(which === "auto" ? saved.autoCriteria : saved.searchCriteria, base);
  } catch {
    // 저장된 조건을 못 읽어도 기본값으로 돈다 — 조건이 없어서 수집이 죽지는 않는다.
    return base;
  }
}
