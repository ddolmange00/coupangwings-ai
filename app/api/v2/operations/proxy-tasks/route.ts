import type { NextRequest } from "next/server";
import { PROXY_STAGE_LABEL, type ProxyTaskUpdateRes, type ProxyTasksRes } from "@/ui/src/lib/api/contract/operations";
import { buildProxyTasks, readProxyProgress, saveProxyProgress, type ProxyProgress } from "@/lib/operations";
import { fail, logWrite, message, openReadOnly, workerName } from "../../_lib/http";
import { instructInvoiceRows, openOperationsDb } from "../../_lib/operations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 해외 구매대행 할 일 — 송장 대기(상품준비중) 주문 중 구매대행 상품 + 진행 기록(proxy_task).
 * 쿠팡은 주문 화면과 같은 캐시 키로 부른다(이미 받았으면 실호출 없음). 🔴 해외 구매·결제는 사람이 한다.
 */
export async function GET() {
  const now = new Date();
  try {
    const inv = await instructInvoiceRows("orders");
    const db = openReadOnly();
    let progress: Map<string, ProxyProgress> = new Map();
    try {
      if (db) progress = readProxyProgress(db);
    } finally {
      db?.close();
    }
    const built = buildProxyTasks(inv.rows ?? [], progress, now);
    return Response.json({ ok: true, asOf: now.toISOString(), ...built, reason: inv.reason } satisfies ProxyTasksRes);
  } catch (error) {
    return fail(`구매대행 할 일을 만들지 못했습니다 — ${message(error)}`, 500);
  }
}

/** 단계·해외 주문번호·배대지 송장·실결제액 저장 — 쿠팡 쓰기 아님. 처리자는 행(updated_by)과 access_log 에 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  try {
    const worker = await workerName();
    const db = openOperationsDb();
    try {
      const r = saveProxyProgress(db, body, worker);
      if (!r.ok) return fail(r.reason, 400);
      const v = r.value;
      const detail = [
        PROXY_STAGE_LABEL[v.stage],
        v.overseasOrderNo ? `해외 주문 ${v.overseasOrderNo}` : null,
        v.forwarderTracking ? `배대지 ${v.forwarderTracking}` : null,
        v.paidKrw !== null ? `${v.paidKrw}원` : null,
      ].filter(Boolean).join(" · ");
      logWrite(worker, "proxy-stage", v.key, detail);
      return Response.json({
        ok: true,
        asOf: v.updatedAt,
        key: v.key,
        stage: v.stage,
        updatedAt: v.updatedAt,
        updatedBy: v.updatedBy,
        done: `${PROXY_STAGE_LABEL[v.stage]} 단계로 적었습니다`,
      } satisfies ProxyTaskUpdateRes);
    } finally {
      db.close();
    }
  } catch (error) {
    return fail(`진행을 저장하지 못했습니다 — ${message(error)}`, 500);
  }
}
