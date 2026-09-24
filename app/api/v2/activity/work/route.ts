import type { NextRequest } from "next/server";
import type { ActivityKind, WorkLogRes } from "@/ui/src/lib/api/contract/auth";
import { readApprovalLog } from "@/lib/approvalsLog";
import { fail, message, openReadOnly } from "../../_lib/http";
import { accessRows, approvalRows, filterRows } from "../../_lib/workLog";

export const dynamic = "force-dynamic";

const KINDS: readonly ActivityKind[] = ["decision", "coupang", "work"];

/**
 * 작업 기록(초안 판정·작업·쿠팡 쓰기) — 🔴 주인 전용(게이트웨이가 /api/v2/activity 아래를 owner 아니면 403).
 * 읽기만(외부 호출 0). access_log 최근 3,000줄 + approvals.log 전량(append-only JSON lines)에서 최근 500줄.
 */
export async function GET(req: NextRequest) {
  const who = req.nextUrl.searchParams.get("who")?.trim() || null;
  const rawKind = req.nextUrl.searchParams.get("kind");
  const kind = KINDS.find((k) => k === rawKind) ?? null;
  if (rawKind && !kind) return fail(`kind 는 ${KINDS.join(" · ")} 중 하나입니다`, 400);
  const issues: string[] = [];
  try {
    let access: ReturnType<typeof accessRows> = [];
    if (kind !== "coupang") {
      const db = openReadOnly();
      if (db) {
        try {
          access = accessRows(db.prepare("SELECT at, name, action, target, detail FROM access_log ORDER BY id DESC LIMIT 3000").all() as { at: string; name: string; action: string; target: string | null; detail: string | null }[]);
        } catch (error) {
          issues.push(`작업 기록(access_log)을 읽지 못했습니다 — ${message(error)}`);
        } finally {
          db.close();
        }
      }
    }
    let coupang: ReturnType<typeof approvalRows> = [];
    if (!kind || kind === "coupang") {
      try {
        const log = readApprovalLog();
        issues.push(...log.issues);
        coupang = approvalRows(log.records);
      } catch (error) {
        issues.push(`쿠팡 쓰기 장부(approvals.log)를 읽지 못했습니다 — ${message(error)}`);
      }
    }
    return Response.json({ ok: true, asOf: new Date().toISOString(), rows: filterRows([...access, ...coupang], who, kind), issues } satisfies WorkLogRes);
  } catch (error) {
    return fail(`작업 기록을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
