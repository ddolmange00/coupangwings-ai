import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dataDir, dataPath } from "./paths.ts";
import { ensureSourcingSchema } from "./sourcingSchema.ts";

/**
 * 작업자 이름과 접속·작업 기록.
 *
 * 🔴 로그인도 권한도 아니다 — Tailscale 링크를 둘이 **같은 권한**으로 쓰고, 화면 위에 누구인지
 *    띄우고 "누가 언제 무엇을 눌렀나"만 남긴다. 비밀번호·계정·역할 개념을 여기에 붙이지 않는다.
 * 🔴 쿠팡 쓰기(송장·반품·가격·문의답변)의 전/후 스냅샷 장부는 `data/approvals.log` 가 계속 소유한다.
 *    같은 기록을 두 장부에 쌓지 않는다 — 그쪽은 `ApprovalRecord.worker` 만 더했다(lib/approvalsLog.ts).
 *    여기 `access_log` 가 맡는 것은 장부가 없던 자리다: 이름 설정·변경과 초안 판정.
 */

/** 이름을 담는 쿠키. httpOnly 라 화면 JS 는 못 읽고 서버 컴포넌트·라우트만 읽는다. */
export const WORKER_COOKIE = "kaibra_worker";

/** 5년 — "최초 이름만 넣으면" 다시 안 묻는다는 요구를 만족하는 길이(초 단위). */
export const WORKER_COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 5;

export const WORKER_NAME_MAX = 20;

export type WorkerName = { ok: true; name: string } | { ok: false; reason: string };

/**
 * 이름 검증 — 앞뒤 공백을 제거한 1~{@link WORKER_NAME_MAX}자만 통과시킨다.
 * 거절은 반드시 **사유를 돌려준다**. 조용히 빈 이름으로 넘어가면 기록에 이름 없는 줄이 쌓인다.
 */
export function normalizeWorkerName(raw: unknown): WorkerName {
  if (typeof raw !== "string") return { ok: false, reason: "이름은 글자로 보내야 합니다" };
  const name = raw.trim();
  if (!name) return { ok: false, reason: "이름을 입력하십시오 — 빈 값은 저장하지 않습니다" };
  // 제어·서식 문자(개행·탭·zero width …)는 화면 표시와 기록을 동시에 망가뜨린다.
  if (/\p{C}/u.test(name)) {
    return { ok: false, reason: "이름에 제어문자가 들어 있습니다 — 눈에 보이는 글자만 씁니다" };
  }
  const length = [...name].length;
  if (length > WORKER_NAME_MAX) {
    return { ok: false, reason: `이름은 ${WORKER_NAME_MAX}자 이하여야 합니다 — 지금 ${length}자입니다` };
  }
  return { ok: true, name };
}

/** 쿠키에서 읽은 값을 화면에 쓸 이름으로. 규칙을 못 지키는 값은 이름이 없는 것으로 친다. */
export function workerNameFromCookie(raw: string | undefined | null): string | null {
  const parsed = normalizeWorkerName(raw ?? "");
  return parsed.ok ? parsed.name : null;
}

export interface AccessEntry {
  name: string;
  /** 무엇을 했나 — name-set · name-change · draft-approve · draft-reject · draft-reopen */
  action: string;
  /** 대상 식별자(초안 id 등). 화면이 "이 줄을 누가 처리했나"를 되찾는 열쇠다. */
  target?: string | null;
  detail?: string | null;
}

export interface AccessRow {
  id: number;
  at: string;
  name: string;
  action: string;
  target: string | null;
  detail: string | null;
}

/** 이미 열린 DB 핸들에 한 줄 적는다. 같은 파일을 두 번 여는 것을 피하려고 핸들을 받는다. */
export function appendAccessLog(db: DatabaseSync, entry: AccessEntry, now = new Date()): void {
  db.prepare("INSERT INTO access_log (at, name, action, target, detail) VALUES (?,?,?,?,?)").run(
    now.toISOString(),
    entry.name,
    entry.action,
    entry.target ?? null,
    entry.detail ?? null,
  );
}

/**
 * DB 핸들이 없는 라우트용 — 열고 쓰고 닫는다.
 * 실패하면 **사유 문자열**을 돌려준다. 호출자는 이것을 응답에 실어야 한다(삼키지 않는다).
 */
export function recordAccess(entry: AccessEntry, now = new Date()): string | null {
  let db: DatabaseSync | null = null;
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    db = new DatabaseSync(dataPath("sourcing.db"));
    ensureSourcingSchema(db);
    appendAccessLog(db, entry, now);
    return null;
  } catch (error) {
    return `접속 기록 실패 — ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    db?.close();
  }
}

/** 최근 기록 — 화면 아래에 "누가 언제 무엇을" 몇 줄 보여주는 용도. */
export function recentAccessLog(db: DatabaseSync, limit = 20): AccessRow[] {
  return db
    .prepare("SELECT id, at, name, action, target, detail FROM access_log ORDER BY id DESC LIMIT ?")
    .all(limit) as unknown as AccessRow[];
}

/**
 * 대상별 **마지막** 기록 — 승인 대기함이 초안 한 줄마다 "누가 언제"를 한 번의 조회로 얻는다.
 * 목록 길이만큼 질의를 반복하지 않는다.
 */
export function lastAccessByTarget(db: DatabaseSync, targets: string[]): Map<string, AccessRow> {
  const out = new Map<string, AccessRow>();
  if (targets.length === 0) return out;
  const holes = targets.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id, at, name, action, target, detail FROM access_log
       WHERE id IN (SELECT MAX(id) FROM access_log WHERE target IN (${holes}) GROUP BY target)
       ORDER BY id DESC`,
    )
    .all(...targets) as unknown as AccessRow[];
  for (const row of rows) if (row.target) out.set(row.target, row);
  return out;
}
