import fs from "node:fs";
import type { OverseasLegalBook } from "./overseasLegal.ts";
import { readableDataPath } from "./paths.ts";

/**
 * 해외 매입 법무 규칙표 — legal_gates.json 의 overseas 부(서버 전용, node:fs).
 * 🔴 기존 합법성 규칙표(lib/legalGate.ts)와 같은 파일·같은 경로 함수(readableDataPath — 사용자 data 우선, 없으면 defaults)를 쓴다.
 *    사용자 data 에 옛 legal_gates.json 이 있어 overseas 부가 없으면 null — 호출부가 "규칙표 없음"으로 답한다(빈 목록으로 통과시키지 않는다).
 */
const KEY = Symbol.for("coupangwings.overseasLegalBook");
const g = globalThis as unknown as Record<symbol, OverseasLegalBook | null | undefined>;

export function overseasLegalBook(): OverseasLegalBook | null {
  if (g[KEY] !== undefined) return g[KEY] ?? null;
  try {
    const j = JSON.parse(fs.readFileSync(readableDataPath("legal_gates.json"), "utf-8")) as { overseas?: OverseasLegalBook };
    const o = j?.overseas;
    g[KEY] = o && Array.isArray(o.proxyExempt) && Array.isArray(o.proxyBlockedLiving) && o.proxyNotice ? o : null;
  } catch {
    g[KEY] = null;
  }
  return g[KEY] ?? null;
}
