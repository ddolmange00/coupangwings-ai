import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { cookies } from "next/headers";
import type { Fail } from "@/ui/src/lib/api/contract/common";
import { DB_PATH } from "@/lib/db";
import { WORKER_COOKIE, recordAccess, workerNameFromCookie } from "@/lib/worker";

/** v2 라우트 공통 — 응답 머리(ok·asOf)·실패·처리자 기록·읽기 전용 DB·경로의 키워드 */

export const fail = (reason: string, status = 200) => Response.json({ ok: false, reason } satisfies Fail, { status });

/**
 * 공개 주소(Tailscale Funnel)에서는 막는다. 주인 포트(127.0.0.1:3000 · Tailscale serve)는 헤더가 없다.
 * 포트 3000 자체에는 로그인이 없으므로, 새 쓰기는 이 헤더가 없는 요청만 받는다.
 */
export function funnelBlocked(req: { headers: { get(name: string): string | null } }): Response | null {
  if (req.headers.get("tailscale-funnel-request") != null) {
    return fail("공개 주소에서는 이 작업을 하지 않습니다. 이 PC의 주인 포트에서만 합니다.", 403);
  }
  return null;
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 쿠키의 이름 — 규칙을 못 지키면 null(lib/worker.ts workerNameFromCookie) */
export async function workerName(): Promise<string | null> {
  return workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);
}

/**
 * 쓰기의 처리자 기록 — access_log 1줄(app/api/drafts/review/route.ts:55-65 와 같은 규칙: 이름 없으면 "(이름 없음)").
 * 실패하면 사유 문자열(응답 logReason 에 싣는다), 성공하면 null.
 */
export function logWrite(worker: string | null, action: string, target: string | null, detail: string | null): string | null {
  return recordAccess({ name: worker ?? "(이름 없음)", action, target, detail });
}

/**
 * 읽기 전용 DB — GET 은 스키마를 만들지도(ensureSourcingDb) 고치지도 않는다.
 * 파일이 없으면 null(호출자가 사유로 답한다).
 */
export function openReadOnly(): DatabaseSync | null {
  if (!fs.existsSync(DB_PATH)) return null;
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

export const NO_DB_REASON = `저장소 파일이 없습니다 — ${DB_PATH} (아직 한 번도 수집하지 않았습니다)`;

/**
 * `/api/v2/sourcing/keywords/{kw}/…` 의 키워드. 경로 조각을 직접 한 번만 디코드한다 —
 * URL 의 pathname 은 늘 퍼센트 인코딩돼 있어 한 번 디코드가 정확하다(라우트 params 의 디코드 여부에 기대지 않는다).
 * 잘못된 인코딩(날것의 %)은 원문으로 바꿔 치지 않고 사유를 돌려준다.
 */
export function keywordFromPath(pathname: string): { ok: true; keyword: string } | { ok: false; reason: string } {
  const parts = pathname.split("/");
  const at = parts.indexOf("keywords");
  const raw = at >= 0 ? parts[at + 1] : undefined;
  if (!raw) return { ok: false, reason: "경로에 키워드가 없습니다" };
  let keyword: string;
  try {
    keyword = decodeURIComponent(raw).trim();
  } catch {
    return { ok: false, reason: `키워드 경로 인코딩이 잘못됐습니다 — ${raw}` };
  }
  if (!keyword) return { ok: false, reason: "키워드가 비어 있습니다" };
  if ([...keyword].length > 100) return { ok: false, reason: "키워드는 100자 이하여야 합니다" };
  return { ok: true, keyword };
}
