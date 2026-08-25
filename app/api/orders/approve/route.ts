import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "@/lib/paths";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

/**
 * 주문 승인 — 결제완료 → 상품준비중 전환.
 *
 * 🔴 **자동 접수는 하지 않는다.** 셀러가 검토 데이터(내 상품 상태·예상 수익)를 보고
 *    [승인]을 눌렀을 때만 실행한다. 이 클릭이 CLAUDE.md §3.1 의 "명시적 플래그"다.
 *
 * 전환 API — 1차 출처 확인(2026-08-03, RESEARCH §2.0.3 '상품준비중 처리'):
 *   PUT /v2/providers/openapi/apis/api/v4/vendors/{vendorId}/ordersheets/acknowledgement
 *   Body {vendorId, shipmentBoxIds[≤50]} · 응답 data.responseList[]에 박스별 succeed.
 *   공식 문서는 PATCH·PUT 병기 — coupangWrite 가 지원하는 PUT 채택(틀리면 상태 변경 없이
 *   405 로 표면화된다). 실주문 0건이라 실호출은 미검증 — 첫 승인 결과를 RESEARCH 에 기록할 것.
 * ⚠️ 문서 경고: 결제완료 단계에서 고객이 배송지를 바꿀 수 있다 — 전환 후 수취인 재확인 필요.
 */
const PREPARE_PATH = (vendorId: string) =>
  `/v2/providers/openapi/apis/api/v4/vendors/${vendorId}/ordersheets/acknowledgement`;
const PREPARE_METHOD: "PUT" | "POST" = "PUT";

interface AckResponse {
  code?: string | number;
  data?: {
    responseCode?: number;
    responseMessage?: string;
    responseList?: {
      shipmentBoxId: number;
      succeed: boolean;
      resultCode?: string;
      resultMessage?: string;
      retryRequired?: boolean;
    }[];
  };
}

/** 되돌리기 위한 변경 전 스냅샷 — JSON lines */
const LOG_FILE = () => dataPath("approvals.log");

function appendLog(record: unknown) {
  const file = LOG_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
}

export async function POST(req: NextRequest) {
  let body: {
    shipmentBoxId?: number;
    orderId?: number;
    /** 변경 전 상태 스냅샷 — 롤백 판단의 근거 */
    snapshot?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  if (!body.shipmentBoxId) {
    return Response.json({ ok: false, reason: "shipmentBoxId 가 필요합니다" }, { status: 400 });
  }

  const { env } = await import("@/lib/env");
  const vendorId = env().COUPANG_VENDOR_ID;
  if (!vendorId) {
    return Response.json({
      ok: false,
      blocked: true,
      reason: "COUPANG_VENDOR_ID 가 .env 에 없습니다 — 전환 호출에 필수입니다.",
    });
  }

  // ── 아래는 경로가 확인된 뒤 실행되는 경로다 ──────────────────────────────
  // 변경 **전에** 스냅샷을 남긴다. 나중에 "무엇을 어떤 상태에서 바꿨나"를 답할 수 있어야 한다.
  const started = new Date().toISOString();
  appendLog({
    at: started,
    action: "prepare",
    shipmentBoxId: body.shipmentBoxId,
    orderId: body.orderId ?? null,
    before: body.snapshot ?? null,
    result: "attempt",
  });

  const { coupangWrite } = await import("@/lib/coupang");
  const res = await coupangWrite<AckResponse>(PREPARE_METHOD, PREPARE_PATH(vendorId), {
    vendorId,
    shipmentBoxIds: [body.shipmentBoxId],
  });

  // HTTP 200 이어도 박스별 실패가 올 수 있다(responseCode 1·99) — 박스 결과로 판정한다
  let boxFail: string | null = null;
  if (res.ok) {
    const box = res.data?.data?.responseList?.find(
      (r) => r.shipmentBoxId === body.shipmentBoxId,
    );
    if (box && !box.succeed) {
      boxFail = `${box.resultCode ?? ""} ${box.resultMessage ?? "박스 처리 실패"}${
        box.retryRequired ? " (재시도 가능)" : ""
      }`.trim();
    }
  }

  const failReason = !res.ok ? res.reason : boxFail;
  appendLog({
    at: new Date().toISOString(),
    action: "prepare",
    shipmentBoxId: body.shipmentBoxId,
    orderId: body.orderId ?? null,
    result: failReason ? "fail" : "ok",
    reason: failReason,
  });

  if (failReason) {
    return Response.json({ ok: false, reason: `전환 실패 — ${failReason}` });
  }

  // 주문 목록이 바뀌었으니 캐시를 비운다 — 안 그러면 화면이 옛 상태를 계속 보여준다
  invalidate("orders");
  invalidate("home");
  return Response.json({ ok: true, reason: "상품준비중으로 전환했습니다" });
}
