import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "@/lib/paths";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

/**
 * 판매 중지 원클릭 — 품절 경보 대응(SOURCING-REPORT §7 P2-5).
 *
 * 🔴 되돌리기 어려운 실계정 변경이므로 **승인 게이트**를 거친다(CLAUDE.md §3.2).
 *    화면에서 확인 다이얼로그를 통과한 요청만 여기 온다.
 *
 * 🔴 엔드포인트 경로가 **아직 확인되지 않았다.**
 *    docs/RESEARCH.md §1.1 상품 API 22종에 "상품 아이템별 판매 중지/재개"라는 **이름은 실재**하지만,
 *    실제 HTTP 메서드·경로는 RESEARCH 어디에도 기록돼 있지 않다(2026-08-04 전수 grep).
 *    추측한 경로로 쓰기를 날리면 되돌릴 수 없는 판매 상태 변경이므로(§3-A 추정 금지)
 *    여기서 막고 사유를 돌려준다. 경로가 실측 기록되는 즉시 아래 상수만 채우면 동작한다.
 */
const STOP_PATH: string | null = null;
const RESUME_PATH: string | null = null;
const METHOD: "PUT" | "POST" = "PUT";

/** 변경 전 스냅샷 — 롤백 판단 근거 (주문 승인과 같은 패턴) */
const LOG_FILE = () => dataPath("approvals.log");

function appendLog(record: unknown) {
  const file = LOG_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
}

export async function POST(req: NextRequest) {
  let body: { vendorItemId?: string | number; action?: "stop" | "resume"; snapshot?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const id = body.vendorItemId;
  const action = body.action === "resume" ? "resume" : "stop";
  if (!id) {
    return Response.json({ ok: false, reason: "vendorItemId 가 필요합니다" }, { status: 400 });
  }

  const target = action === "stop" ? STOP_PATH : RESUME_PATH;
  if (!target) {
    // 조용히 실패하지 않는다 — 왜 못 하는지, 무엇이 있어야 되는지 그대로 말한다
    return Response.json({
      ok: false,
      blocked: true,
      reason:
        `${action === "stop" ? "판매 중지" : "판매 재개"} API 경로 미확인 — ` +
        "docs/RESEARCH.md §1.1 에 '상품 아이템별 판매 중지/재개'라는 이름은 있으나 실제 " +
        "엔드포인트 경로가 기록돼 있지 않습니다. 추측한 경로로 실계정 판매 상태를 바꾸지 않습니다. " +
        "1차 출처로 경로를 확인해 RESEARCH 에 기록하면 즉시 동작합니다.",
    });
  }

  // ── 경로가 확인된 뒤 실행되는 경로 ──────────────────────────────────────
  appendLog({
    at: new Date().toISOString(),
    action: `product:${action}`,
    vendorItemId: id,
    before: body.snapshot ?? null,
    result: "attempt",
  });

  const { coupangWrite } = await import("@/lib/coupang");
  const res = await coupangWrite(METHOD, target.replace("{vendorItemId}", String(id)));

  appendLog({
    at: new Date().toISOString(),
    action: `product:${action}`,
    vendorItemId: id,
    result: res.ok ? "ok" : "fail",
    reason: res.ok ? null : res.reason,
  });

  if (!res.ok) return Response.json({ ok: false, reason: `실행 실패 — ${res.reason}` });

  invalidate("products");
  invalidate("home");
  return Response.json({
    ok: true,
    reason: action === "stop" ? "판매를 중지했습니다" : "판매를 재개했습니다",
  });
}
