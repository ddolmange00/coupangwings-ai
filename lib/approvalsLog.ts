import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths.ts";

/**
 * 되돌리기 어려운 쿠팡 쓰기 호출의 **변경 전/후 기록** — `data/approvals.log`(JSON lines, append-only).
 *
 * 주문 승인(/api/orders/approve)이 쓰던 로컬 함수를 꺼내 한 벌로 만들었다(2026-09-05) — 송장·문의 답변·
 * 반품 승인·가격/재고/판매상태 변경이 전부 같은 장부에 남아야 "누가 언제 무엇을 바꿨나"를 한 곳에서 답한다
 * (HANDOFF-detail-review-queue §4: 승인 판정은 append-only 로 남길 것).
 */
const LOG_FILE = () => dataPath("approvals.log");

export interface ApprovalRecord {
  at: string;
  /** 무엇을 했나 — prepare · invoice · inquiry-reply · return-confirm · return-approve · item-price … */
  action: string;
  /**
   * 누가 눌렀나 — 접속할 때 넣은 이름(쿠키 kaibra_worker). 라우트가 읽어 넣는다.
   * 🔴 계정·권한 개념이 아니다. 이름이 없으면 null 로 남긴다 — 빈 문자열로 있는 척하지 않는다.
   * 🔴 이 장부가 쿠팡 쓰기의 SSOT 다. 같은 사건을 access_log 에 또 쌓지 않는다.
   */
  worker?: string | null;
  /** 대상 식별자(shipmentBoxId · inquiryId · receiptId · vendorItemId …) */
  target: string | number | null;
  /** attempt → ok | fail */
  result: "attempt" | "ok" | "fail";
  reason?: string | null;
  /** 변경 전 스냅샷 또는 요청 본문 — 롤백 판단 근거 */
  before?: unknown;
  extra?: Record<string, unknown>;
}

export function appendApprovalLog(record: ApprovalRecord): void {
  const file = LOG_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
}

/**
 * 시도 → 실행 → 결과 기록을 한 번에. 실패해도 기록은 남는다(조용히 삼키지 않는다).
 */
export async function withApprovalLog<T extends { ok: boolean; reason?: string }>(
  base: Omit<ApprovalRecord, "at" | "result" | "reason">,
  run: () => Promise<T>,
): Promise<T> {
  appendApprovalLog({ ...base, at: new Date().toISOString(), result: "attempt" });
  const r = await run();
  appendApprovalLog({
    ...base,
    before: undefined,
    at: new Date().toISOString(),
    result: r.ok ? "ok" : "fail",
    reason: r.ok ? null : (r.reason ?? "실패"),
  });
  return r;
}
