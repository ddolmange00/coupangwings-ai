/**
 * 쿠팡 등록 상품 삭제 계획 — 순수 함수(시험 대상). 쿠팡 호출·장부 쓰기는 라우트(app/api/v2/products/[id]/route.ts DELETE)가 한다.
 *
 * 쿠팡 상품 삭제 명세(developers.coupang.com/ko/api/products/delete-a-product, 2026-10-14 확인):
 *   DELETE /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId}
 *   "승인대기중 상태가 아니고, 모든 옵션(아이템)이 판매중지된 상품만 삭제 가능"
 *   에러 표는 "'저장중'·'임시저장' 상태에서만 삭제 가능"이라고도 적어 명세가 엇갈린다 —
 *   그래서 승인완료 상품은 옵션을 모두 판매중지한 뒤 삭제를 시도하고, 쿠팡이 거절하면 **판매중지 상태로 남는다**는 사실을 그대로 알린다.
 * 상품 수정(승인불필요) 명세의 상태 규칙: '임시저장중'(생성 진행 중)·'승인대기중' 상품은 바꿀 수 없다 — 삭제도 같은 두 상태에서 막는다.
 */

export interface RemovalTarget {
  statusName?: string | null;
  items?: readonly { vendorItemId?: number | string | null; itemName?: string | null }[] | null;
}

export type RemovalPlan =
  | {
      ok: true;
      /** 삭제 전에 판매중지할 옵션ID — 임시저장 상품은 옵션ID 가 아직 없어(null) 빈 목록이다 */
      stop: string[];
      /** 옵션ID 가 없어 판매중지를 건너뛰는 아이템 이름 */
      noId: string[];
      /** 계획을 사람 말로 */
      summary: string;
    }
  | { ok: false; reason: string };

/** 삭제를 막는 쿠팡 상태 — 상태 이름은 쿠팡 응답 그대로(statusName) */
const BLOCKED: Readonly<Record<string, string>> = {
  승인대기중: "쿠팡이 승인 심사 중인 상품은 삭제할 수 없습니다(쿠팡 규칙) — 승인완료·승인반려가 된 뒤 다시 시도하십시오",
  임시저장중: "쿠팡이 아직 상품을 만드는 중입니다(임시저장중) — 쿠팡 처리가 끝난 뒤 다시 시도하십시오",
};

export function planProductRemoval(target: RemovalTarget): RemovalPlan {
  const status = (target.statusName ?? "").trim();
  if (!status) return { ok: false, reason: "쿠팡 상품 상태를 읽지 못했습니다 — 상태를 모르면 삭제하지 않습니다" };
  const blocked = BLOCKED[status];
  if (blocked) return { ok: false, reason: blocked };
  if (/삭제/.test(status)) return { ok: false, reason: `이미 삭제된 상품입니다(쿠팡 상태 '${status}')` };
  const items = target.items ?? [];
  const stop: string[] = [];
  const noId: string[] = [];
  for (const it of items) {
    const id = it.vendorItemId == null ? "" : String(it.vendorItemId).trim();
    if (/^\d{1,20}$/.test(id)) stop.push(id);
    else noId.push((it.itemName ?? "").trim() || "(이름 없음)");
  }
  const uniq = [...new Set(stop)];
  const summary = uniq.length
    ? `옵션 ${uniq.length}개를 판매중지한 뒤 쿠팡에서 상품을 삭제합니다(쿠팡 상태 '${status}')`
    : `판매 중인 옵션이 없어 바로 삭제합니다(쿠팡 상태 '${status}' · 옵션ID 없음 ${noId.length}개)`;
  return { ok: true, stop: uniq, noId, summary };
}

/**
 * 판매중지 실패 사유가 "이미 판매중지된 옵션"인가 — 그러면 실패가 아니다(삭제 조건은 이미 맞다).
 * 쿠팡 실응답 문구 미확인 — "이미 … 중지" · "판매중지 상태" 류를 받는다. 모르는 문구는 실패로 둔다(삭제하지 않는다).
 */
export function isAlreadyStopped(reason: string | null | undefined): boolean {
  const r = reason ?? "";
  return /이미[^.]{0,20}(판매\s*)?중지/.test(r) || /판매\s*중지\s*(된|상태)/.test(r) || /already\s+(been\s+)?(stopped|suspended)/i.test(r);
}

/** 진행 중으로 보는 주문 상태(쿠팡 발주서 status) — 배송완료(FINAL_DELIVERY) 전 */
export const OPEN_ORDER_STATUSES: readonly string[] = ["ACCEPT", "INSTRUCT", "DEPARTURE", "DELIVERING"];
